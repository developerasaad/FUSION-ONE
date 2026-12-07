// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage for the R3 auth fast path against the TEST
// database: one round trip per authenticated request, with revocation,
// expiry, permission, and session-activity semantics preserved exactly.
package authorization

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/config"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// queryCounter counts executed statements (one per database round trip)
// through the pgx tracer on a dedicated connection.
type queryCounter struct{ queries int }

func (c *queryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return ctx
}

func (c *queryCounter) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	c.queries++
}

// connectTraced opens ONE traced connection with the runtime credential
// from server/.env, mirroring the domain integration tests.
func connectTraced(t *testing.T) (*pgx.Conn, *queryCounter) {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	cfg, err := pgx.ParseConfig(env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("parse database url: %v", err)
	}
	counter := &queryCounter{}
	cfg.Tracer = counter
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	return conn, counter
}

func ownerUserID(t *testing.T, conn *pgx.Conn) string {
	t.Helper()
	var id string
	if err := conn.QueryRow(context.Background(),
		`SELECT id::text FROM public.users WHERE status = 'active' AND user_type = 'owner' ORDER BY created_at LIMIT 1`).Scan(&id); err != nil {
		t.Fatalf("active owner fixture: %v", err)
	}
	return id
}

func lastSeenAt(t *testing.T, conn *pgx.Conn, sessionID string) time.Time {
	t.Helper()
	var ts time.Time
	if err := conn.QueryRow(context.Background(),
		`SELECT last_seen_at FROM public.app_sessions WHERE id = $1`, sessionID).Scan(&ts); err != nil {
		t.Fatalf("read last_seen_at: %v", err)
	}
	return ts
}

func ageSession(t *testing.T, conn *pgx.Conn, sessionID string) {
	t.Helper()
	if _, err := conn.Exec(context.Background(),
		`UPDATE public.app_sessions SET last_seen_at = now() - interval '2 minutes' WHERE id = $1`, sessionID); err != nil {
		t.Fatalf("age session: %v", err)
	}
}

// TestResolveIsOneRoundTrip is the R3 acceptance test (audit §18 item 1):
// the folded statement validates the session, resolves the permission, and
// records session activity in exactly ONE database round trip — where the
// previous path took two (validate + touch) or three (+ hasPermission) —
// while every fail-closed semantic keeps holding.
func TestResolveIsOneRoundTrip(t *testing.T) {
	conn, counter := connectTraced(t)
	ctx := context.Background()
	sessions := NewSessionService(conn)

	userID := ownerUserID(t, conn)
	raw, sess, err := sessions.Create(ctx, userID, "127.0.0.1", "r3-fast-path-test", "password_mfa", "email")
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	created := []string{sess.ID}
	t.Cleanup(func() {
		for _, id := range created {
			_, _ = conn.Exec(ctx, `DELETE FROM public.app_sessions WHERE id = $1`, id)
		}
	})

	// A valid session resolves user + role in one round trip. The audit
	// baseline for this path was validate + touch = 2 × ~330 ms.
	counter.queries = 0
	start := time.Now()
	gotSess, gotUser, err := sessions.Validate(ctx, raw)
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("Validate round trips = %d, want exactly 1", counter.queries)
	}
	t.Logf("Validate wall time: %v (single round trip; audit baseline for validate+touch: 2 × ~330 ms)", time.Since(start))
	if gotUser.ID != userID || gotUser.Role != "owner" || gotSess.ID != sess.ID {
		t.Fatalf("resolved identity mismatch: session=%+v user=%+v", gotSess, gotUser)
	}

	// The owner role carries users.read: permission resolution folds into
	// the SAME single round trip (previously a separate third query).
	counter.queries = 0
	start = time.Now()
	if _, _, err := sessions.ValidateWithPermission(ctx, raw, "users.read"); err != nil {
		t.Fatalf("validate with permission: %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("ValidateWithPermission round trips = %d, want exactly 1", counter.queries)
	}
	t.Logf("ValidateWithPermission wall time (warm, session+permission+touch in one statement; audit baseline for a gated request: 3 × ~330 ms): %v", time.Since(start))

	// A permission no role carries is denied — resolved live, one round
	// trip, same uniform 403 as before.
	counter.queries = 0
	if _, _, err := sessions.ValidateWithPermission(ctx, raw, "no.such.permission"); !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("unknown permission must be denied with API_PERMISSION_DENIED, got %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("denied-permission round trips = %d, want exactly 1", counter.queries)
	}

	// The activity write is folded in: an aged session is touched by the
	// same statement that validates it (still one round trip).
	ageSession(t, conn, sess.ID)
	counter.queries = 0
	if _, _, err := sessions.Validate(ctx, raw); err != nil {
		t.Fatalf("validate after aging: %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("validate-with-touch round trips = %d, want exactly 1", counter.queries)
	}
	if seen := lastSeenAt(t, conn, sess.ID); seen.Before(time.Now().Add(-time.Minute)) {
		t.Fatalf("last_seen_at was not advanced by the folded activity write: %v", seen)
	}

	// Revocation fails closed on the very next request — and the activity
	// write must NOT fire for a revoked session.
	ageSession(t, conn, sess.ID)
	if _, err := conn.Exec(ctx,
		`UPDATE public.app_sessions SET revoked_at = now(), revoked_reason = 'r3_test' WHERE id = $1`, sess.ID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	counter.queries = 0
	if _, _, err := sessions.Validate(ctx, raw); !apperrors.Is(err, "API_AUTH_REQUIRED") {
		t.Fatalf("revoked session must fail closed with API_AUTH_REQUIRED, got %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("revoked-session round trips = %d, want exactly 1", counter.queries)
	}
	if seen := lastSeenAt(t, conn, sess.ID); seen.After(time.Now().Add(-90 * time.Second)) {
		t.Fatalf("activity write must not fire for a revoked session: %v", seen)
	}

	// An expired session fails closed the same way (created before it
	// expired to satisfy the table's CHECK constraint).
	expiredRaw, _, err := generateSessionToken()
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	var expiredID string
	if err := conn.QueryRow(ctx, `
                INSERT INTO public.app_sessions (user_id, token_digest, created_at, expires_at)
                VALUES ($1, $2, now() - interval '2 hours', now() - interval '1 hour')
                RETURNING id`, userID, digest(expiredRaw)).Scan(&expiredID); err != nil {
		t.Fatalf("insert expired session: %v", err)
	}
	created = append(created, expiredID)
	counter.queries = 0
	if _, _, err := sessions.Validate(ctx, expiredRaw); !apperrors.Is(err, "API_AUTH_REQUIRED") {
		t.Fatalf("expired session must fail closed with API_AUTH_REQUIRED, got %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("expired-session round trips = %d, want exactly 1", counter.queries)
	}

	// A session WITHOUT MFA provenance (a historical pre-cutover row) never
	// validates — provenance is an unconditional part of session validity —
	// and the activity write must not fire for it either.
	provenanceLessRaw, _, err := generateSessionToken()
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	var provenanceLessID string
	if err := conn.QueryRow(ctx, `
                INSERT INTO public.app_sessions (user_id, token_digest, created_at, expires_at)
                VALUES ($1, $2, now(), now() + interval '1 day')
                RETURNING id`, userID, digest(provenanceLessRaw)).Scan(&provenanceLessID); err != nil {
		t.Fatalf("insert provenance-less session: %v", err)
	}
	created = append(created, provenanceLessID)
	ageSession(t, conn, provenanceLessID)
	counter.queries = 0
	if _, _, err := sessions.Validate(ctx, provenanceLessRaw); !apperrors.Is(err, "API_AUTH_REQUIRED") {
		t.Fatalf("provenance-less session must fail closed with API_AUTH_REQUIRED, got %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("provenance-less round trips = %d, want exactly 1", counter.queries)
	}
	if seen := lastSeenAt(t, conn, provenanceLessID); seen.After(time.Now().Add(-90 * time.Second)) {
		t.Fatalf("activity write must not fire for a provenance-less session: %v", seen)
	}

	// An unknown token is the same uniform 401, one round trip.
	counter.queries = 0
	if _, _, err := sessions.Validate(ctx, "not-a-real-token"); !apperrors.Is(err, "API_AUTH_REQUIRED") {
		t.Fatalf("unknown token must fail closed, got %v", err)
	}
	if counter.queries != 1 {
		t.Fatalf("unknown-token round trips = %d, want exactly 1", counter.queries)
	}

	// An absent token never touches the database.
	counter.queries = 0
	if _, _, err := sessions.Validate(ctx, ""); !apperrors.Is(err, "API_AUTH_REQUIRED") {
		t.Fatalf("empty token must fail closed, got %v", err)
	}
	if counter.queries != 0 {
		t.Fatalf("empty-token round trips = %d, want 0", counter.queries)
	}
}
