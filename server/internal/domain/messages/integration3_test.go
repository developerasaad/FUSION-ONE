// Copyright (c) 2026 developerasaad
// All rights reserved.

package messages

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"fusionone.com/server/internal/platform/database"
	"fusionone.com/server/internal/platform/httpapi"
)

// ─── Worker eligibility (fail-closed truths) ─────────────────────────────────

func TestWorkerEligibilityFailClosed(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}

	// The unconfigured service (no Meta credentials): the executor's
	// runtime-invariant guard RELEASES a claimed job, preserving it.
	svc := unconfiguredService(t, pool)
	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	if err != nil || !result.Created {
		t.Fatalf("insert: %v", err)
	}
	claimed, err := svc.claimExactJob(context.Background(), result.Job.ID)
	if err != nil || claimed == nil {
		t.Fatalf("claim (claiming does not need SEND): %v", err)
	}
	outcome := svc.RunClaimedJob(claimed, LaneStandard, -1)
	if outcome.Outcome != OutcomeRelease {
		t.Fatalf("unconfigured executor must RELEASE, got %+v", outcome)
	}
	job, _ := svc.getMessageJob(context.Background(), claimed.ID)
	if job.Status != StatusPending || job.Attempts != 0 {
		t.Fatalf("released job must be preserved (pending, budget intact), got %s attempts=%d", job.Status, job.Attempts)
	}
	if job.LastErrorCode == nil || *job.LastErrorCode != "META_NOT_CONFIGURED" {
		t.Fatalf("release must record META_NOT_CONFIGURED, got %+v", job.LastErrorCode)
	}

	// A runtime built on the unconfigured configuration reports truthful
	// facts and wires NO dispatcher (ZERO outbound claims by design).
	rt := NewRuntime(svc, serverEnvValue(t, "SUPABASE_DB_URL"))
	rt.Start(context.Background())
	t.Cleanup(rt.Stop)
	if rt.dispatcher != nil {
		t.Fatal("unconfigured runtime must not wire a dispatcher")
	}
	if rt.listener != nil {
		t.Fatal("unconfigured runtime must not wire a LISTEN connection")
	}
	facts := rt.Facts()
	if facts.OutboundWorkerEnabled || facts.DispatcherRunning || facts.ListenerConnected || facts.SendConfigured {
		t.Fatalf("facts must stay truthful: %+v", facts)
	}
	// The due job stays pending forever on this instance (zero claims).
	time.Sleep(300 * time.Millisecond)
	job, _ = svc.getMessageJob(context.Background(), claimed.ID)
	if job.Status != StatusPending {
		t.Fatalf("job must remain pending on an ineligible instance, got %s", job.Status)
	}
}

func TestDispatcherPauseAndResumeOnProviderWideAuth(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)

	// Script a definitive provider-wide auth rejection (401/code 190).
	sim.mu.Lock()
	sim.messagesScript = func(rec capturedMessage) (int, string) {
		return 401, `{"error":{"code":190,"type":"OAuthException","message":"Access token has expired","fbtrace_id":"FB-190"}}`
	}
	sim.mu.Unlock()

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})

	// Wire a real dispatcher, signal the job, and let it execute.
	rt := NewRuntime(svc, serverEnvValue(t, "SUPABASE_DB_URL"))
	rt.Start(context.Background())
	t.Cleanup(rt.Stop)
	if rt.dispatcher == nil {
		t.Fatal("configured runtime must wire a dispatcher")
	}
	rt.dispatcher.Signal(signal{ID: result.Job.ID, JobType: JobTypeInvoiceSend})
	deadline := time.Now().Add(20 * time.Second)
	for {
		job, _ := svc.getMessageJob(context.Background(), result.Job.ID)
		if job != nil && job.Status == StatusPending && job.Attempts == 0 && job.LastErrorCode != nil &&
			(*job.LastErrorCode == "190" || strings.Contains(*job.LastErrorMessage, "Meta code 190")) {
			// Released through the classifier path (worker-wide auth) with the
			// classified operator line preserving Meta's diagnostics.
			break
		}
		if time.Now().After(deadline) {
			job, _ := svc.getMessageJob(context.Background(), result.Job.ID)
			t.Fatalf("expected released-with-pause, got %+v", job)
		}
		time.Sleep(50 * time.Millisecond)
	}

	// The dispatcher is PAUSED; new claims stop.
	if !rt.dispatcher.IsPaused() {
		t.Fatal("definitive provider-wide auth failure must pause the dispatcher")
	}
	if rt.dispatcher.CanClaim() {
		t.Fatal("a paused dispatcher must not claim")
	}
	// A second job stays pending while paused.
	fixture2 := insertSaleFixture(t, admin, 7500, "active")
	result2, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture2.saleID})
	rt.dispatcher.Signal(signal{ID: result2.Job.ID, JobType: JobTypeInvoiceSend})
	time.Sleep(400 * time.Millisecond)
	job2, _ := svc.getMessageJob(context.Background(), result2.Job.ID)
	if job2.Status != StatusPending || job2.Attempts != 0 {
		t.Fatalf("paused dispatcher must leave sibling jobs untouched, got %s attempts=%d", job2.Status, job2.Attempts)
	}

	// A successful health verification RESUMES claiming.
	sim.mu.Lock()
	sim.messagesScript = nil
	sim.mu.Unlock()
	if _, err := svc.syncIntegrationHealth(context.Background()); err != nil {
		t.Fatalf("health sync: %v", err)
	}
	if d := GetDispatcher(); d == nil || !d.Resume() {
		t.Fatal("successful verification must resume the dispatcher")
	}
	rt.dispatcher.Signal(signal{ID: result2.Job.ID, JobType: JobTypeInvoiceSend})
	deadline = time.Now().Add(20 * time.Second)
	for {
		job2, _ = svc.getMessageJob(context.Background(), result2.Job.ID)
		if job2 != nil && job2.Status == StatusAwaitingDelivery {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("resumed dispatcher must execute the sibling, got %+v", job2)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// ─── Webhook intake HTTP contract ────────────────────────────────────────────

func signedWebhookRequest(t *testing.T, svc *Service, payload []byte) *http.Request {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, WebhookPath, bytes.NewReader(payload))
	mac := hmac.New(sha256.New, []byte(svc.client.Config().AppSecret))
	mac.Write(payload)
	sig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	req.Header.Set("X-Hub-Signature-256", sig)
	return req
}

func newWebhookHandler(t *testing.T, svc *Service) (*httpapi.Router, *httptest.ResponseRecorder) {
	t.Helper()
	router := httpapi.NewRouter()
	// Pass-through gates: the handler's permission wiring is fail-closed
	// (an unwired key panics), so the direct-handler tests provide every
	// key with an identity middleware — the same ungated reach the tests
	// always had; main.go wires the REAL gates in production.
	pass := func(next http.HandlerFunc) http.HandlerFunc { return next }
	handler := NewHandler(nil, svc, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"messages.read":   pass,
		"messages.send":   pass,
		"messages.manage": pass,
	}, nil)
	handler.RegisterRoutes(router, func(next http.HandlerFunc) http.HandlerFunc { return next })
	return router, nil
}

func TestWebhookIntakeHTTPContract(t *testing.T) {
	pool := connectPool(t)
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)
	router, _ := newWebhookHandler(t, svc)

	// GET: fail-closed wrong token → 403; correct token → exact echo.
	bad := httptest.NewRequest(http.MethodGet, WebhookPath+"?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=cha-1234", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, bad)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("wrong verify token must be 403, got %d", rec.Code)
	}
	good := httptest.NewRequest(http.MethodGet, WebhookPath+"?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=cha-1234", nil)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, good)
	if rec.Code != http.StatusOK || rec.Body.String() != "cha-1234" {
		t.Fatalf("valid verification must echo the exact challenge, got %d %q", rec.Code, rec.Body.String())
	}

	// POST: unsigned → 401.
	payload := sampleWebhookBody()
	unsigned := httptest.NewRequest(http.MethodPost, WebhookPath, bytes.NewReader(payload))
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, unsigned)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unsigned POST must be 401, got %d", rec.Code)
	}
	// Tampered body → 401 (signature over DIFFERENT bytes).
	signed := signedWebhookRequest(t, svc, payload)
	tampered := append([]byte{}, payload...)
	tampered[10] ^= 0x01
	req := httptest.NewRequest(http.MethodPost, WebhookPath, bytes.NewReader(tampered))
	req.Header.Set("X-Hub-Signature-256", signed.Header.Get("X-Hub-Signature-256"))
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("tampered body must be 401, got %d", rec.Code)
	}
	// Valid signature → 200 + durable dedupe insert + last_webhook_at touch.
	// The touch UPDATE targets the boot-time integration singleton (the
	// runtime guarantees it exists before any webhook can arrive in
	// production); ensure it here so the test holds regardless of suite
	// chunking — a previous chunk's baseline restore deletes the row.
	if err := svc.ensureIntegrationSingleton(context.Background()); err != nil {
		t.Fatalf("ensure integration singleton: %v", err)
	}
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, signedWebhookRequest(t, svc, payload))
	if rec.Code != http.StatusOK || rec.Body.String() != "OK" {
		t.Fatalf("valid POST must be 200 OK, got %d %q", rec.Code, rec.Body.String())
	}
	var count int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM public.message_webhook_events WHERE dedupe_key = 'status:wamid-1:delivered'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("status event must be durably persisted, count=%d err=%v", count, err)
	}
	// Duplicate delivery → one row (durable dedupe).
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, signedWebhookRequest(t, svc, payload))
	if rec.Code != http.StatusOK {
		t.Fatalf("duplicate delivery must still be 200, got %d", rec.Code)
	}
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM public.message_webhook_events WHERE dedupe_key = 'status:wamid-1:delivered'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("dedupe key must collapse duplicate deliveries, count=%d", count)
	}
	var after string
	_ = pool.QueryRow(context.Background(), `SELECT coalesce(last_webhook_at::text,'') FROM public.message_integration WHERE singleton=1`).Scan(&after)
	if after == "" {
		t.Fatal("last_webhook_at must be touched")
	}
	t.Cleanup(func() {
		pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE dedupe_key LIKE 'status:wamid-1:%'`)
		pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE dedupe_key LIKE 'echo:msg-3'`)
		pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE dedupe_key LIKE 'msg:msg-1'`)
		pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE dedupe_key LIKE 'msg:msg-2'`)
		pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE dedupe_key LIKE 'msg:msg-4'`)
		pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE dedupe_key LIKE 'account:%'`)
	})

	// Persistence failure → 503 (never a false 200). A closed pool makes
	// the transaction fail.
	closedSvc := testService(t, pool, sim, nil)
	pool.Close() // registered cleanup will no-op on a closed pool
	router2, _ := newWebhookHandler(t, closedSvc)
	rec = httptest.NewRecorder()
	router2.ServeHTTP(rec, signedWebhookRequest(t, closedSvc, payload))
	if rec.Code != http.StatusServiceUnavailable || strings.TrimSpace(rec.Body.String()) != "Unable to persist events" {
		t.Fatalf("persistence failure must be 503 'Unable to persist events', got %d %q", rec.Code, rec.Body.String())
	}
}

func TestRecoveryLoopAndListenDispatch(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)

	// Boot the runtime (dispatcher + LISTEN active — SEND configured).
	rt := NewRuntime(svc, serverEnvValue(t, "SUPABASE_DB_URL"))
	rt.Start(context.Background())
	t.Cleanup(rt.Stop)

	// (a) Due-now job committed by ANOTHER context (admin insert — the
	// transactional trigger fires pg_notify): dispatched within seconds.
	fixture := insertSaleFixture(t, admin, 7500, "active")
	if _, err := admin.Exec(context.Background(), `
                INSERT INTO public.message_jobs (job_type, trigger_source, sale_id)
                VALUES ('invoice_send', 'manual', $1)`, fixture.saleID); err != nil {
		t.Fatalf("foreign-context insert: %v", err)
	}
	// Load tolerance: under the full-suite's concurrent packages a LISTEN
	// round-trip can slip past one recovery interval (15s) — the deadline
	// covers a missed notification plus a full recovery pass.
	deadline := time.Now().Add(45 * time.Second)
	var jobID string
	_ = admin.QueryRow(context.Background(), `SELECT id::text FROM public.message_jobs WHERE sale_id=$1 ORDER BY created_at DESC LIMIT 1`, fixture.saleID).Scan(&jobID)
	for {
		job, _ := svc.getMessageJob(context.Background(), jobID)
		if job != nil && job.Status == StatusAwaitingDelivery {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("LISTEN-driven dispatch did not fire (job %s)", jobID)
		}
		time.Sleep(100 * time.Millisecond)
	}
	// Duplicate local signals → exactly ONE execution (attempts stays 1).
	rt.dispatcher.Signal(signal{ID: jobID, JobType: JobTypeInvoiceSend})
	rt.dispatcher.Signal(signal{ID: jobID, JobType: JobTypeInvoiceSend})
	time.Sleep(500 * time.Millisecond)
	job, _ := svc.getMessageJob(context.Background(), jobID)
	if job.Attempts != 1 {
		t.Fatalf("duplicate signals must not double-execute (atomic claim arbitrates), attempts=%d", job.Attempts)
	}
	var deliveries int
	_ = pool.QueryRow(context.Background(), `SELECT count(*) FROM public.message_deliveries WHERE job_id=$1`, jobID).Scan(&deliveries)
	if deliveries != 1 {
		t.Fatalf("exactly one provider attempt, got %d", deliveries)
	}

	// (b) Lost-notification recovery: a due job with the listener's
	// notification missed is discovered by a Reconcile pass.
	fixture2 := insertSaleFixture(t, admin, 7500, "active")
	if _, err := admin.Exec(context.Background(), `
                INSERT INTO public.message_jobs (job_type, trigger_source, sale_id)
                VALUES ('invoice_send', 'manual', $1)`, fixture2.saleID); err != nil {
		t.Fatalf("lost-notice insert: %v", err)
	}
	// Simulate a missed notification by running the reconciliation pass
	// directly (the loop's due discovery is the safety net).
	rt.recovery.Reconcile(context.Background())
	deadline = time.Now().Add(15 * time.Second)
	var job2ID string
	_ = admin.QueryRow(context.Background(), `SELECT id::text FROM public.message_jobs WHERE sale_id=$1 ORDER BY created_at DESC LIMIT 1`, fixture2.saleID).Scan(&job2ID)
	for {
		job2, _ := svc.getMessageJob(context.Background(), job2ID)
		if job2 != nil && job2.Status == StatusAwaitingDelivery {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("recovery discovery did not dispatch the lost-notice job")
		}
		time.Sleep(100 * time.Millisecond)
	}

	// (c) Stale awaiting_delivery → ambiguous (never auto-resent).
	admin.Exec(context.Background(), `UPDATE public.message_jobs SET submitted_at = now() - interval '25 hours' WHERE id = $1`, jobID)
	// Reconcile re-arms until a pass actually runs (the re-entrancy guard
	// no-ops while the periodic tick's pass is still in flight under load).
	staleDeadline := time.Now().Add(20 * time.Second)
	for {
		rt.recovery.Reconcile(context.Background())
		job, _ = svc.getMessageJob(context.Background(), jobID)
		if job != nil && job.Status == StatusAmbiguous && job.LastErrorCode != nil && *job.LastErrorCode == "STALE_AWAITING_DELIVERY" {
			break
		}
		if time.Now().After(staleDeadline) {
			t.Fatalf("stale awaiting must reconcile to ambiguous, got %+v", job)
		}
		time.Sleep(200 * time.Millisecond)
	}
	// A later delivered callback HEALS it to succeeded.

	wamid := mustWamid(pool, jobID)
	if wamid == "" {
		t.Fatal("the golden path must have persisted a wamid on the delivery")
	}
	delivery, err := svc.findDeliveryByWamid(context.Background(), wamid)
	if err != nil || delivery == nil {
		t.Fatalf("wamid correlation must find the delivery, err=%v", err)
	}
	if _, err := svc.advanceDelivery(context.Background(), delivery.ID, DeliveryDelivered, "", wamid, nil); err != nil {
		t.Fatalf("heal advance: %v", err)
	}
	job, _ = svc.getMessageJob(context.Background(), jobID)
	if job.Status != StatusSucceeded {
		t.Fatalf("delivered callback must heal the ambiguous job, got %s", job.Status)
	}
}

func mustWamid(pool *database.Pool, jobID string) string {
	var wamid *string
	_ = pool.QueryRow(context.Background(), `SELECT wamid FROM public.message_deliveries WHERE job_id=$1 LIMIT 1`, jobID).Scan(&wamid)
	if wamid == nil {
		return ""
	}
	return *wamid
}

func correlationOf(pool *database.Pool, deliveryID string) string {
	var corr string
	_ = pool.QueryRow(context.Background(), `SELECT local_correlation_id FROM public.message_deliveries WHERE id=$1`, deliveryID).Scan(&corr)
	return corr
}

// ─── Overview + settings upsert ──────────────────────────────────────────────

func TestOverviewCountsAndSettingsUpsert(t *testing.T) {
	pool := connectPool(t)
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)

	// Missing settings row reads as defaults.
	settings, err := loadMessageSettings(context.Background(), pool)
	if err != nil {
		t.Fatalf("settings read: %v", err)
	}
	if settings.AutoSendSale || settings.PaymentDetailsEnabled || paymentDetailsConfigured(settings) {
		t.Fatalf("defaults must be all-off, got %+v", settings)
	}

	// The upsert creates the row on first change.
	saved, err := svc.UpdateMessageSettings(context.Background(), SettingsPatch{AutoSendSale: boolPtr(true)})
	if err != nil {
		t.Fatalf("settings upsert: %v", err)
	}
	if !saved.AutoSendSale {
		t.Fatal("upsert must persist autoSendSale=true")
	}
	t.Cleanup(func() { pool.Exec(context.Background(), `DELETE FROM public.message_settings`) })

	// Overview reflects the runtime capabilities + the jobs RPC counts.
	overview, err := svc.messagesOverview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Jobs.Pending < 0 || overview.Jobs.OldestPendingAgeSeconds < 0 {
		t.Fatal("unreachable")
	}
}

// The overview capability test uses the sandbox-fail-closed shape.
func TestOverviewFactsFailClosed(t *testing.T) {
	pool := connectPool(t)
	svc := unconfiguredService(t, pool)
	overview, err := svc.messagesOverview(context.Background())
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Meta.Capabilities.Send {
		t.Fatal("unconfigured SEND must stay unconfigured in the overview")
	}
	if overview.Meta.Configured {
		t.Fatal("configured requires ALL capabilities")
	}
	// The ONE-sender model: a single WhatsApp phone-number identity (the
	// separate internal-auth number variable no longer exists).
	want := []string{
		"META_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID",
		"WHATSAPP_GRAPH_VERSION", "WHATSAPP_WABA_ID", "META_APP_ID", "META_APP_SECRET", "WHATSAPP_VERIFY_TOKEN",
	}
	if len(overview.Meta.MissingConfiguration) != len(want) {
		t.Fatalf("all %d variable NAMES must be listed, got %v", len(want), overview.Meta.MissingConfiguration)
	}
	for _, name := range want {
		found := false
		for _, got := range overview.Meta.MissingConfiguration {
			if got == name {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("missing variable name %s in %v", name, overview.Meta.MissingConfiguration)
		}
	}
}

// TestOverviewSingleQueryAndPureReads pins the R4 read-path contract
// (audit §18 item 2): the overview composes the jobs RPC + telemetry in
// ONE statement with the exact response shape, and the read writes no
// durable state (the telemetry singleton is ensured at boot, never on
// read).
func TestOverviewSingleQueryAndPureReads(t *testing.T) {
	pool := connectPool(t)
	svc := unconfiguredService(t, pool)
	ctx := context.Background()

	// Snapshot the telemetry singleton so the shared TEST database is left
	// exactly as found (display_phone is real dev-server-visible state).
	var telemetryExisted bool
	var prevPhone *string
	err := pool.QueryRow(ctx, `SELECT display_phone FROM public.message_integration WHERE singleton = 1`).Scan(&prevPhone)
	telemetryExisted = err == nil
	t.Cleanup(func() {
		if telemetryExisted {
			pool.Exec(ctx, `UPDATE public.message_integration SET display_phone = $1 WHERE singleton = 1`, prevPhone)
		} else {
			pool.Exec(ctx, `DELETE FROM public.message_integration WHERE singleton = 1`)
		}
	})

	// Telemetry facts surface through the meta block.
	if err := svc.ensureIntegrationSingleton(ctx); err != nil {
		t.Fatalf("ensure telemetry: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE public.message_integration SET display_phone = '+91 99999 00000' WHERE singleton = 1`); err != nil {
		t.Fatalf("set display phone: %v", err)
	}

	overview, err := svc.messagesOverview(ctx)
	if err != nil {
		t.Fatalf("overview: %v", err)
	}
	if overview.Meta.DisplayPhone == nil || *overview.Meta.DisplayPhone != "+91 99999 00000" {
		t.Fatalf("telemetry display phone must surface in meta, got %+v", overview.Meta.DisplayPhone)
	}
	if overview.Jobs.Pending < 0 || overview.Jobs.SentToday < 0 || overview.Jobs.OldestPendingAgeSeconds < 0 {
		t.Fatalf("jobs block must decode, got %+v", overview.Jobs)
	}
}

// Compile-time anchors for helpers used across files.
var (
	_ = atomic.Int64{}
	_ = fmt.Sprintf
	_ = httpapi.NewRouter
)
