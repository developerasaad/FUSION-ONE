// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration tests for the manual-send job observation stream
// (GET /api/message/jobs/{jobId}/stream) — the SSE reliability coverage:
// authentication, authorization, initial/terminal state emission, committed
// change delivery, reconnect repair from durable state, disconnect resource
// release, shutdown, and capacity bounds. No Meta sends occur: the job rows
// are driven directly through the admin pool (exactly what another worker
// instance committing to shared PostgreSQL looks like to this instance).
package messages

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"fusionone.com/server/internal/platform/authorization"
	"fusionone.com/server/internal/platform/database"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/sse"
)

// streamTestTiming keeps the observation loop fast enough for tests.
func streamTestTiming() jobStreamTiming {
	return jobStreamTiming{
		Tick:          120 * time.Millisecond,
		Keepalive:     700 * time.Millisecond,
		ReadBudget:    3 * time.Second,
		MaxReadErrors: 2,
	}
}

// jobStreamServer wires the REAL authorization middleware (session +
// messages.read permission) around the stream handler — the same wiring
// main.go mounts — so the security boundary is exercised end-to-end.
type jobStreamServer struct {
	server   *httptest.Server
	sessions *authorization.SessionService
	pool     *pgxpool.Pool
	registry *sse.Registry
}

func newJobStreamServer(t *testing.T, svc *Service, pool *database.Pool, registry *sse.Registry) *jobStreamServer {
	t.Helper()
	sessions := authorization.NewSessionService(pool.Pool)
	gate := authorization.RequirePermission(sessions, "messages.read")
	handler := NewHandler(nil, svc, nil, registry)
	handler.streamTiming = streamTestTiming()

	router := httpapi.NewRouter()
	router.Handle(http.MethodGet, "/api/message/jobs/{jobId}/stream", gate(handler.streamJob))
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	return &jobStreamServer{server: server, sessions: sessions, pool: pool.Pool, registry: registry}
}

// activeUserID picks a stable active user for session tests (the seeded
// baseline owner).
func activeUserID(t *testing.T, admin *database.Pool) string {
	t.Helper()
	var id string
	if err := admin.QueryRow(context.Background(),
		`SELECT id::text FROM public.users WHERE status = 'active' ORDER BY email LIMIT 1`).Scan(&id); err != nil {
		t.Fatalf("active user: %v", err)
	}
	return id
}

// sessionCookie provisions a real session for the user and returns the
// cookie the browser would hold (dev cookie name — the middleware accepts
// it) plus a cleanup that removes the session row.
func sessionCookie(t *testing.T, jss *jobStreamServer, userID string) *http.Cookie {
	t.Helper()
	token, sess, err := jss.sessions.Create(context.Background(), userID, "127.0.0.1", "job-stream-test", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session create: %v", err)
	}
	t.Cleanup(func() {
		_, _ = jss.pool.Exec(context.Background(), `DELETE FROM public.app_sessions WHERE id = $1`, sess.ID)
	})
	return &http.Cookie{Name: "fusion_session", Value: token}
}

func streamURL(server *httptest.Server, jobID string) string {
	return server.URL + "/api/message/jobs/" + jobID + "/stream"
}

func openStream(t *testing.T, server *httptest.Server, cookie *http.Cookie, jobID string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, streamURL(server, jobID), nil)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatalf("open stream: %v", err)
	}
	return resp
}

// sseFrame is one parsed event frame (comments are skipped).
type sseFrame struct {
	event string
	data  string
}

func readSSEFrame(reader *bufio.Reader) (sseFrame, error) {
	frame := sseFrame{}
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return frame, err
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			if frame.event != "" || frame.data != "" {
				return frame, nil
			}
			continue
		}
		switch {
		case strings.HasPrefix(line, ":"):
			// comment / keepalive — not a frame
		case strings.HasPrefix(line, "event: "):
			frame.event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			frame.data = strings.TrimPrefix(line, "data: ")
		}
	}
}

// readFrameWithTimeout bounds one frame read; a timeout closes the body so
// a stalled stream fails the test instead of hanging it.
func readFrameWithTimeout(t *testing.T, resp *http.Response, reader *bufio.Reader, timeout time.Duration) (sseFrame, error) {
	t.Helper()
	type result struct {
		frame sseFrame
		err   error
	}
	ch := make(chan result, 1)
	go func() {
		frame, err := readSSEFrame(reader)
		ch <- result{frame, err}
	}()
	select {
	case res := <-ch:
		return res.frame, res.err
	case <-time.After(timeout):
		resp.Body.Close()
		return sseFrame{}, fmt.Errorf("timed out after %s waiting for an SSE frame", timeout)
	}
}

// expectStreamEnd reads until the server closes the connection.
func expectStreamEnd(t *testing.T, resp *http.Response, reader *bufio.Reader, timeout time.Duration) {
	t.Helper()
	done := make(chan error, 1)
	go func() {
		for {
			_, err := readSSEFrame(reader)
			if err != nil {
				done <- err
				return
			}
		}
	}()
	select {
	case <-done:
	case <-time.After(timeout):
		resp.Body.Close()
		t.Fatalf("stream did not end within %s", timeout)
	}
}

// setJobStatus drives the durable row exactly like another worker instance
// committing to the shared database.
func setJobStatus(t *testing.T, admin *database.Pool, jobID string, status string, errorCode, errorMessage *string) {
	t.Helper()
	_, err := admin.Exec(context.Background(), `
                UPDATE public.message_jobs
                   SET status = $2,
                       last_error_code = $3,
                       last_error_message = $4,
                       completed_at = CASE WHEN $2 IN ('succeeded','failed','cancelled','ambiguous') THEN now() ELSE NULL END
                 WHERE id = $1`, jobID, status, errorCode, errorMessage)
	if err != nil {
		t.Fatalf("set status %s: %v", status, err)
	}
}

// ─── Security boundary ───────────────────────────────────────────────────────

func TestJobStreamRequiresAuthentication(t *testing.T) {
	pool := connectPool(t)
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)

	resp := openStream(t, jss.server, nil, "00000000-0000-0000-0000-000000000001")
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated stream = %d, want 401", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("rejection must be the JSON envelope, got %q", ct)
	}
}

func TestJobStreamUnknownJobIs404(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	resp := openStream(t, jss.server, cookie, "00000000-0000-0000-0000-000000000002")
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown job stream = %d, want 404", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("rejection must be the JSON envelope, got %q", ct)
	}
}

func TestJobStreamRequiresReadPermission(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)

	// The genuine negative-authorization case: a VALID session whose role
	// lacks messages.read. The users.user_type CHECK constraint only allows
	// the seeded roles, so the isolation is created data-only — the grant is
	// removed from the 'user' role for the duration of the request and
	// restored by the cleanup (permission lookups resolve live per request,
	// which is exactly what this test verifies).
	ctx := context.Background()
	if _, err := admin.Exec(ctx, `DELETE FROM public.role_permissions WHERE role_key = 'user' AND permission_key = 'messages.read'`); err != nil {
		t.Fatalf("grant removal: %v", err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, `INSERT INTO public.role_permissions (role_key, permission_key) VALUES ('user', 'messages.read') ON CONFLICT DO NOTHING`)
	})
	var restrictedID string
	if err := admin.QueryRow(ctx, `
                INSERT INTO public.users (id, email, user_type, status, display_name)
                VALUES (gen_random_uuid(), 'jobstream-noperm@test.local', 'user', 'active', 'NoPerm')
                RETURNING id::text`).Scan(&restrictedID); err != nil {
		t.Fatalf("restricted user insert: %v", err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, `DELETE FROM public.users WHERE id = $1`, restrictedID)
	})
	cookie := sessionCookie(t, jss, restrictedID)

	resp := openStream(t, jss.server, cookie, "00000000-0000-0000-0000-000000000003")
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("no-permission stream = %d, want 403", resp.StatusCode)
	}
}

// ─── Observation lifecycle ───────────────────────────────────────────────────

func TestJobStreamEmitsInitialStateAndTerminalOutcomeThenCloses(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert job: %v created=%v", err, result.Created)
	}
	jobID := result.Job.ID

	resp := openStream(t, jss.server, cookie, jobID)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("stream = %d, want 200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("content type = %q", ct)
	}
	reader := bufio.NewReader(resp.Body)

	// The current durable state is emitted first.
	frame, err := readFrameWithTimeout(t, resp, reader, 5*time.Second)
	if err != nil {
		t.Fatalf("initial frame: %v", err)
	}
	if frame.event != "status" || !strings.Contains(frame.data, `"status":"pending"`) {
		t.Fatalf("initial frame = %+v, want pending status", frame)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(frame.data), &payload); err != nil {
		t.Fatalf("payload json: %v", err)
	}
	if got := len(payload); got != 2 { // jobId + status only — minimal semantic payload
		t.Fatalf("transient payload has %d fields (%v), want exactly jobId+status", got, payload)
	}

	// A committed state change (by any instance) reaches the subscriber.
	setJobStatus(t, admin, jobID, StatusSucceeded, nil, nil)
	frame, err = readFrameWithTimeout(t, resp, reader, 5*time.Second)
	if err != nil {
		t.Fatalf("terminal frame: %v", err)
	}
	if frame.event != "status" || !strings.Contains(frame.data, `"status":"succeeded"`) {
		t.Fatalf("terminal frame = %+v, want succeeded", frame)
	}

	// The stream finishes cleanly at the terminal state.
	expectStreamEnd(t, resp, reader, 5*time.Second)
	if registry.Active() != 0 {
		t.Fatalf("active streams after terminal close = %d, want 0", registry.Active())
	}
}

func TestJobStreamTerminalFailureCarriesActionableDetail(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert job: %v created=%v", err, result.Created)
	}
	jobID := result.Job.ID
	code, message := "META_REJECTED", "The template was rejected by WhatsApp."
	setJobStatus(t, admin, jobID, StatusFailed, &code, &message)

	// Connecting to an ALREADY-terminal job emits the terminal state
	// immediately and finishes — the reconnect contract.
	resp := openStream(t, jss.server, cookie, jobID)
	defer resp.Body.Close()
	reader := bufio.NewReader(resp.Body)
	frame, err := readFrameWithTimeout(t, resp, reader, 5*time.Second)
	if err != nil {
		t.Fatalf("terminal frame: %v", err)
	}
	var payload struct {
		JobID            string  `json:"jobId"`
		Status           string  `json:"status"`
		LastErrorCode    *string `json:"lastErrorCode"`
		LastErrorMessage *string `json:"lastErrorMessage"`
	}
	if err := json.Unmarshal([]byte(frame.data), &payload); err != nil {
		t.Fatalf("payload json: %v", err)
	}
	if payload.Status != StatusFailed || payload.LastErrorCode == nil || *payload.LastErrorCode != code ||
		payload.LastErrorMessage == nil || *payload.LastErrorMessage != message {
		t.Fatalf("failure payload = %+v, want failed with error detail", payload)
	}
	expectStreamEnd(t, resp, reader, 5*time.Second)
}

func TestJobStreamReconnectReadsCurrentDurableState(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert job: %v created=%v", err, result.Created)
	}
	jobID := result.Job.ID

	// First connection observes pending, then the client goes away.
	resp := openStream(t, jss.server, cookie, jobID)
	reader := bufio.NewReader(resp.Body)
	frame, err := readFrameWithTimeout(t, resp, reader, 5*time.Second)
	if err != nil || !strings.Contains(frame.data, `"pending"`) {
		t.Fatalf("initial frame = %+v err=%v", frame, err)
	}
	resp.Body.Close() // client disconnects

	// While disconnected, the job advances (a missed-event window).
	setJobStatus(t, admin, jobID, StatusAwaitingDelivery, nil, nil)

	// The reconnect is repaired from CURRENT PostgreSQL state — it sees
	// awaiting_delivery immediately, never a replay of stale history.
	resp2 := openStream(t, jss.server, cookie, jobID)
	defer resp2.Body.Close()
	reader2 := bufio.NewReader(resp2.Body)
	frame2, err := readFrameWithTimeout(t, resp2, reader2, 5*time.Second)
	if err != nil || !strings.Contains(frame2.data, `"awaiting_delivery"`) {
		t.Fatalf("reconnect frame = %+v err=%v, want current awaiting_delivery", frame2, err)
	}

	// Terminal afterwards still completes the observation.
	setJobStatus(t, admin, jobID, StatusSucceeded, nil, nil)
	frame3, err := readFrameWithTimeout(t, resp2, reader2, 5*time.Second)
	if err != nil || !strings.Contains(frame3.data, `"succeeded"`) {
		t.Fatalf("terminal frame = %+v err=%v", frame3, err)
	}
	expectStreamEnd(t, resp2, reader2, 5*time.Second)
}

func TestJobStreamClientDisconnectFreesResources(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert job: %v created=%v", err, result.Created)
	}

	resp := openStream(t, jss.server, cookie, result.Job.ID)
	reader := bufio.NewReader(resp.Body)
	if _, err := readFrameWithTimeout(t, resp, reader, 5*time.Second); err != nil {
		t.Fatalf("initial frame: %v", err)
	}
	if registry.Active() != 1 {
		t.Fatalf("active streams = %d, want 1", registry.Active())
	}

	// The browser disappears: the next observation tick's write fails and
	// the handler returns, releasing the slot.
	resp.Body.Close()
	deadline := time.Now().Add(10 * time.Second)
	for registry.Active() != 0 && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if registry.Active() != 0 {
		t.Fatalf("stream slot not released after client disconnect (active=%d)", registry.Active())
	}
}

func TestJobStreamShutdownClosesStreamsCleanly(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert job: %v created=%v", err, result.Created)
	}

	resp := openStream(t, jss.server, cookie, result.Job.ID)
	defer resp.Body.Close()
	reader := bufio.NewReader(resp.Body)
	if _, err := readFrameWithTimeout(t, resp, reader, 5*time.Second); err != nil {
		t.Fatalf("initial frame: %v", err)
	}

	// Graceful shutdown: the registry close ends the stream's event loop.
	registry.Close()
	expectStreamEnd(t, resp, reader, 5*time.Second)
	if registry.Active() != 0 {
		t.Fatalf("active streams after shutdown = %d, want 0", registry.Active())
	}
}

func TestJobStreamCapacityIsBoundedAndIsolated(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(1) // one-slot registry for the bound test
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert job: %v created=%v", err, result.Created)
	}
	jobID := result.Job.ID

	// First subscriber holds the single slot.
	first := openStream(t, jss.server, cookie, jobID)
	defer first.Body.Close()
	firstReader := bufio.NewReader(first.Body)
	if _, err := readFrameWithTimeout(t, first, firstReader, 5*time.Second); err != nil {
		t.Fatalf("first stream initial frame: %v", err)
	}

	// The second is rejected with the semantic capacity error.
	second := openStream(t, jss.server, cookie, jobID)
	defer second.Body.Close()
	if second.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("second stream = %d, want 503", second.StatusCode)
	}
	body, _ := readAllBounded(second.Body)
	if !strings.Contains(body, "SSE_CAPACITY_REACHED") {
		t.Fatalf("capacity rejection body = %q", body)
	}

	// The first subscriber is unaffected: its observation keeps working.
	setJobStatus(t, admin, jobID, StatusSucceeded, nil, nil)
	frame, err := readFrameWithTimeout(t, first, firstReader, 5*time.Second)
	if err != nil || !strings.Contains(frame.data, `"succeeded"`) {
		t.Fatalf("first stream terminal frame = %+v err=%v (a rejected peer must not block it)", frame, err)
	}
	expectStreamEnd(t, first, firstReader, 5*time.Second)
}

func TestJobStreamConcurrentSubscribersAllObserve(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	registry := sse.NewRegistry(sse.DefaultMaxStreams)
	jss := newJobStreamServer(t, svc, pool, registry)
	cookie := sessionCookie(t, jss, activeUserID(t, admin))

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert job: %v created=%v", err, result.Created)
	}
	jobID := result.Job.ID

	// Every subscriber signals after its initial frame; only when ALL are
	// observing does the test commit the change (auth round trips cost
	// seconds on this link — a fixed sleep would race the slowest reader).
	const subscribers = 3
	initialReceived := make(chan struct{}, subscribers)
	var wg sync.WaitGroup
	errs := make(chan error, subscribers)
	for i := 0; i < subscribers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp := openStream(t, jss.server, cookie, jobID)
			defer resp.Body.Close()
			reader := bufio.NewReader(resp.Body)
			// Initial state…
			if _, err := readFrameWithTimeout(t, resp, reader, 10*time.Second); err != nil {
				errs <- fmt.Errorf("initial frame: %w", err)
				return
			}
			initialReceived <- struct{}{}
			// …then the committed change reaches EVERY subscriber.
			frame, err := readFrameWithTimeout(t, resp, reader, 10*time.Second)
			if err != nil {
				errs <- fmt.Errorf("change frame: %w", err)
				return
			}
			if !strings.Contains(frame.data, `"succeeded"`) {
				errs <- fmt.Errorf("change frame = %v, want succeeded", frame.data)
				return
			}
		}()
	}

	// Wait until every subscriber observes the initial state, then commit
	// the terminal change exactly once.
	for i := 0; i < subscribers; i++ {
		select {
		case <-initialReceived:
		case <-time.After(15 * time.Second):
			t.Fatal("a subscriber never received its initial frame")
		}
	}
	setJobStatus(t, admin, jobID, StatusSucceeded, nil, nil)

	wg.Wait()
	select {
	case err := <-errs:
		t.Fatal(err)
	default:
	}
}

// readAllBounded reads a small rejection body without unbounded buffering.
func readAllBounded(body interface{ Read([]byte) (int, error) }) (string, error) {
	buf := make([]byte, 4096)
	total := ""
	for len(total) < 8192 {
		n, err := body.Read(buf)
		total += string(buf[:n])
		if err != nil {
			return total, nil
		}
	}
	return total, nil
}
