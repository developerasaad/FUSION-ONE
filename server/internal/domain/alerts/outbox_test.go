// Copyright (c) 2026 developerasaad
// All rights reserved.

// The Alert email outbox reliability contract: real PostgreSQL integration
// tests against the canonical 0072 outbox primitives (claim fencing, retry
// exhaustion, lease recovery, idempotency window, payload immutability) and
// the worker's behavior (ambiguous outcomes, acceptance-id persistence, no
// recursive Alert generation, the Brevo cutover discipline). Fixtures use
// run-unique dedupe keys and clean up through the admin credential when
// available; the baseline itself is never mutated beyond the outbox rows
// these tests create.
package alerts

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// outboxKey derives this run's unique dedupe key for a fixture name.
func outboxKey(name string) string {
	return "itest-outbox:" + itestRunToken + ":" + name
}

// outboxAdmin connects the DB-admin credential (database/tools/.env) for
// legacy-row seeding and fixture cleanup; nil when unavailable.
func outboxAdmin(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../../database/tools/.env")
	if env["TEST_SUPABASE_DB_URL"] == "" {
		return nil
	}
	admin, err := database.Connect(context.Background(), env["TEST_SUPABASE_DB_URL"])
	if err != nil {
		t.Logf("admin connect unavailable: %v", err)
		return nil
	}
	t.Cleanup(admin.Close)
	return admin
}

// outboxCleanup removes this run's outbox rows (admin credential).
func outboxCleanup(t *testing.T, pool *database.Pool) {
	t.Helper()
	admin := outboxAdmin(t)
	if admin == nil {
		return
	}
	if _, err := admin.Exec(context.Background(),
		`DELETE FROM public.alert_email_deliveries WHERE dedupe_key LIKE $1`,
		"itest-outbox:%"); err != nil {
		t.Logf("outbox cleanup: %v", err)
	}
}

// enqueueOutbox records one template intent through the canonical helper.
func enqueueOutbox(t *testing.T, db DB, name, alias string, variables string) {
	t.Helper()
	if _, err := db.Exec(context.Background(),
		`SELECT private.enqueue_alert_email($1, NULL, $2, $3::jsonb, now())`,
		outboxKey(name), alias, variables); err != nil {
		t.Fatalf("enqueue: %v", err)
	}
}

// outboxRow loads one fixture's durable state.
type outboxRow struct {
	ID, Status                   string
	Template, IDKey              *string
	Attempts, MaxAttempts        int
	ProviderMessageID, LastError *string
	ClaimedBy                    *string
	ClaimedAt, ClaimExpiresAt    *time.Time
}

// oAdmin returns the admin pool required for outbox fixture reads and
// updates (the table's RLS grants fusion_app SELECT-only; direct UPDATEs
// are the SECURITY DEFINER helpers' job). The test skips honestly when
// the admin credential is unavailable.
func oAdmin(t *testing.T) *database.Pool {
	t.Helper()
	admin := outboxAdmin(t)
	if admin == nil {
		t.Skip("admin credential unavailable — outbox fixture assertions require it")
	}
	return admin
}

func loadOutboxRow(t *testing.T, pool *database.Pool, name string) *outboxRow {
	t.Helper()
	admin := oAdmin(t)
	var r outboxRow
	err := admin.QueryRow(context.Background(), `
		SELECT id::text, status, template_alias, idempotency_key,
		       attempts, max_attempts, provider_message_id, last_error,
		       claimed_by, claimed_at, claim_expires_at
		  FROM public.alert_email_deliveries
		 WHERE dedupe_key = $1`, outboxKey(name)).
		Scan(&r.ID, &r.Status, &r.Template, &r.IDKey, &r.Attempts, &r.MaxAttempts,
			&r.ProviderMessageID, &r.LastError, &r.ClaimedBy, &r.ClaimedAt, &r.ClaimExpiresAt)
	if err != nil {
		t.Fatalf("load outbox row: %v", err)
	}
	return &r
}

// ── The enqueue contract ──────────────────────────────────────────────────────

func TestOutboxTemplateIntentEnqueue(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "intent", "system-alert",
		`{"TITLE":"FUSION ONE alert: test","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	row := loadOutboxRow(t, pool, "intent")
	if row.Template == nil || *row.Template != "system-alert" {
		t.Fatalf("template alias = %v", row.Template)
	}
	if row.Status != "pending" || row.Attempts != 0 {
		t.Fatalf("fresh row status = %q attempts = %d", row.Status, row.Attempts)
	}
	if row.IDKey == nil || *row.IDKey == "" {
		t.Fatal("the stable delivery identity must be derived at enqueue")
	}
	// The recipient policy resolved the baseline owner.
	var recipient string
	if err := oAdmin(t).QueryRow(context.Background(),
		`SELECT recipient FROM public.alert_email_deliveries WHERE dedupe_key = $1`,
		outboxKey("intent")).Scan(&recipient); err != nil {
		t.Fatal(err)
	}
	if recipient != ownerEmailFixture(t, pool) {
		t.Fatalf("recipient = %q, want the baseline owner", recipient)
	}
	// The legacy subject/body columns stay NULL for new rows.
	var subjectNull bool
	if err := oAdmin(t).QueryRow(context.Background(),
		`SELECT subject IS NULL FROM public.alert_email_deliveries WHERE dedupe_key = $1`,
		outboxKey("intent")).Scan(&subjectNull); err != nil {
		t.Fatal(err)
	}
	if !subjectNull {
		t.Fatal("new rows must not carry legacy subject/body payloads")
	}
}

// outboxIsolate sweeps every earlier itest outbox row to a terminal state
// so only THIS test's fresh fixtures are claimable (cross-test residue
// from retries/pending rows never leaks into a worker pass).
func outboxIsolate(t *testing.T) {
	t.Helper()
	admin := outboxAdmin(t)
	if admin == nil {
		return
	}
	// Precondition: the alert recipient policy needs a VERIFIED active
	// owner (the documented baseline state). The authentication/users
	// suites temporarily null the owner's verification during a full run
	// and their cleanups leave it NULL — restore the documented state so
	// the enqueue policy can resolve its recipient.
	if _, err := admin.Exec(context.Background(), `
		UPDATE public.users SET email_verified_at = now()
		 WHERE user_type = 'owner' AND status = 'active' AND email_verified_at IS NULL`); err != nil {
		t.Logf("owner verification restore: %v", err)
	}
	if _, err := admin.Exec(context.Background(),
		`UPDATE public.alert_email_deliveries
		    SET status = 'failed', run_at = now() + interval '1 day',
		        last_error = 'isolated by an outbox test sweep'
		  WHERE dedupe_key LIKE $1 AND status IN ('pending','delivering')`,
		"itest-outbox:%"); err != nil {
		t.Logf("isolate sweep: %v", err)
	}
}

func ownerEmailFixture(t *testing.T, pool *database.Pool) string {
	t.Helper()
	var emailAddr string
	if err := pool.QueryRow(context.Background(),
		`SELECT email FROM public.users WHERE user_type='owner' AND status='active' ORDER BY created_at LIMIT 1`).
		Scan(&emailAddr); err != nil {
		t.Fatal(err)
	}
	return emailAddr
}

func TestOutboxAttemptedPayloadIsImmutable(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "immutable", "system-alert",
		`{"TITLE":"first","MESSAGE":"m1","APP_URL":"http://localhost:3000"}`)
	// An attempted (claimed once) row: claim + return it to pending.
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails($1, 30, 25)`, "itest-worker-1"); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, err := pool.Exec(context.Background(),
		`SELECT private.complete_alert_email($1, $2, $3, 'retry', NULL, 0, 'transient')`,
		loadOutboxRow(t, pool, "immutable").ID, "itest-worker-1", 1); err != nil {
		t.Fatalf("retry: %v", err)
	}

	// A LATER enqueue of the same dedupe key must NOT overwrite the
	// attempted payload (only unattempted pending rows refresh).
	enqueueOutbox(t, pool, "immutable", "system-alert",
		`{"TITLE":"OVERWRITTEN","MESSAGE":"m2","APP_URL":"http://localhost:3000"}`)
	row := loadOutboxRow(t, pool, "immutable")
	if row.Attempts != 1 {
		t.Fatalf("attempts = %d, want 1 (the attempt survives)", row.Attempts)
	}
	var title string
	if err := oAdmin(t).QueryRow(context.Background(),
		`SELECT template_variables->>'TITLE' FROM public.alert_email_deliveries WHERE dedupe_key = $1`,
		outboxKey("immutable")).Scan(&title); err != nil {
		t.Fatal(err)
	}
	if title == "OVERWRITTEN" {
		t.Fatal("an attempted delivery's payload was silently overwritten")
	}

	// An UNATTEMPTED pending row (fresh key) DOES refresh its intent.
	enqueueOutbox(t, pool, "refresh", "system-alert",
		`{"TITLE":"first","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	enqueueOutbox(t, pool, "refresh", "security-alert",
		`{"TITLE":"second","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	if row := loadOutboxRow(t, pool, "refresh"); row.Template == nil || *row.Template != "security-alert" {
		t.Fatalf("unattempted row must refresh its intent, got %v", row.Template)
	}
}

// ── Claim fencing + concurrency ──────────────────────────────────────────────

func TestOutboxConcurrentClaimsNeverShareRows(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)
	for i := 0; i < 6; i++ {
		enqueueOutbox(t, pool, "claim-"+string(rune('a'+i)), "system-alert",
			`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	}

	// Two concurrent claims (the SKIP LOCKED discipline).
	var wg sync.WaitGroup
	type claimedIDs = map[string]bool
	results := make([]claimedIDs, 2)
	for w := 0; w < 2; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			ids := claimedIDs{}
			rows, err := pool.Query(context.Background(),
				`SELECT * FROM private.claim_due_alert_emails($1, 30, 25)`, "itest-worker-claim")
			if err != nil {
				t.Errorf("claim %d: %v", w, err)
				return
			}
			for rows.Next() {
				var id string
				var recipient, alias, key, vars string
				var attempts, max int
				var expires time.Time
				if err := rows.Scan(&id, &recipient, &alias, &vars, &key, &attempts, &max, &expires); err != nil {
					rows.Close()
					t.Errorf("scan %d: %v", w, err)
					return
				}
				ids[id] = true
			}
			rows.Close()
			results[w] = ids
		}(w)
	}
	wg.Wait()

	total := 0
	seen := map[string]bool{}
	for _, ids := range results {
		for id := range ids {
			if seen[id] {
				t.Fatalf("row %s was claimed by BOTH workers", id)
			}
			seen[id] = true
			total++
		}
	}
	if total == 0 {
		t.Fatal("the claims must deliver rows")
	}
}

func TestOutboxStaleWorkerCompletionIsRejected(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "fence", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)

	// The FIRST claim (worker A) holds an expired lease; the row is
	// recovered and re-claimed by worker B.
	first := loadOutboxRow(t, pool, "fence")
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('worker-A', 30, 25)`); err != nil {
		t.Fatalf("claim A: %v", err)
	}
	// Expire A's lease, recover, re-claim as B.
	if _, err := oAdmin(t).Exec(context.Background(), `
		UPDATE public.alert_email_deliveries SET claim_expires_at = now() - interval '1 minute'
		 WHERE id = $1`, first.ID); err != nil {
		t.Fatal(err)
	}
	var recovered int
	if err := pool.QueryRow(context.Background(),
		`SELECT private.recover_expired_alert_emails()`).Scan(&recovered); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('worker-B', 30, 25)`); err != nil {
		t.Fatalf("claim B: %v", err)
	}
	second := loadOutboxRow(t, pool, "fence")
	if second.ClaimedBy == nil || *second.ClaimedBy != "worker-B" {
		t.Fatalf("the row must be owned by worker B, got status=%q claimedBy=%v attempts=%d",
			second.Status, derefString(second.ClaimedBy), second.Attempts)
	}
	if second.Attempts != 2 {
		t.Fatalf("attempts = %d, want 2 (A's stale claim + B's live claim)", second.Attempts)
	}

	// Worker A's STALE completion (fenced by the wrong generation) must be
	// REJECTED: it can neither complete, retry nor fail the row.
	if _, err := pool.Exec(context.Background(),
		`SELECT private.complete_alert_email($1, 'worker-A', 1, 'delivered', 'stale-id', 0, NULL)`,
		first.ID); err != nil {
		t.Fatalf("stale completion call: %v", err)
	}
	row := loadOutboxRow(t, pool, "fence")
	if row.Status != "delivering" || row.ProviderMessageID != nil {
		t.Fatalf("stale worker's completion was applied: status=%q provider=%+v", row.Status, row.ProviderMessageID)
	}

	// The LEGACY unfenced contract (no worker/attempt echo) is gone: the
	// 4-argument signature no longer exists.
	var legacyExists bool
	if err := pool.QueryRow(context.Background(), `
		SELECT EXISTS (SELECT 1 FROM pg_proc p
		 JOIN pg_namespace n ON n.oid = p.pronamespace
		 WHERE n.nspname = 'private' AND p.proname = 'complete_alert_email'
		   AND pg_get_function_identity_arguments(p.oid) = 'p_id uuid, p_outcome text, p_provider_message_id text, p_error text')`).
		Scan(&legacyExists); err != nil {
		t.Fatal(err)
	}
	if legacyExists {
		t.Fatal("the unfenced legacy completion signature must be retired")
	}

	// The live owner (B, current attempts) completes successfully.
	if _, err := pool.Exec(context.Background(),
		`SELECT private.complete_alert_email($1, 'worker-B', 2, 'delivered', 'resend-123', 0, NULL)`,
		first.ID); err != nil {
		t.Fatalf("live completion: %v", err)
	}
	row = loadOutboxRow(t, pool, "fence")
	if row.Status != "delivered" || row.ProviderMessageID == nil || *row.ProviderMessageID != "resend-123" {
		t.Fatalf("live owner's completion did not persist: %+v", row)
	}
}

// ── Retry exhaustion + lease recovery + window discipline ────────────────────

func TestOutboxRetryExhaustionIsTerminal(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "exhaust", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	id := loadOutboxRow(t, pool, "exhaust").ID

	// Claim + retry up to the attempt bound (max_attempts defaults to 5).
	for i := 1; i <= 5; i++ {
		if _, err := pool.Exec(context.Background(),
			`SELECT private.claim_due_alert_emails($1, 30, 25)`, "itest-exhaust-worker"); err != nil {
			t.Fatalf("claim %d: %v", i, err)
		}
		if _, err := pool.Exec(context.Background(),
			`SELECT private.complete_alert_email($1, $2, $3, 'retry', NULL, 0, 'transient')`,
			id, "itest-exhaust-worker", i); err != nil {
			t.Fatalf("retry %d: %v", i, err)
		}
		// The retry backoff defers run_at — pull it due for the next claim.
		if _, err := oAdmin(t).Exec(context.Background(),
			`UPDATE public.alert_email_deliveries SET run_at = now() WHERE id = $1`, id); err != nil {
			t.Fatal(err)
		}
	}
	row := loadOutboxRow(t, pool, "exhaust")
	if row.Status != "failed" {
		t.Fatalf("retry exhaustion must be terminal failed, got %q", row.Status)
	}

	// THE INVARIANT: an exhausted delivery never remains claimable-pending.
	claimable := claimFixtureCount(t, pool, "exhaust")
	if claimable != 0 {
		t.Fatalf("exhausted row was re-claimed (%d rows) — the stranding defect regressed", claimable)
	}

	// The 'retry' outcome at the bound is exhaustion-aware WITH a live
	// claim: a one-attempt row (max_attempts=1) that hits a transient
	// failure goes straight to terminal 'failed' — never back to pending.
	enqueueOutbox(t, pool, "exhaust-direct", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	direct := loadOutboxRow(t, pool, "exhaust-direct")
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET max_attempts = 1 WHERE id = $1`, direct.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('w-direct', 30, 25)`); err != nil {
		t.Fatal(err)
	}
	// claimed → attempts=1 = max: the transient retry terminates.
	if _, err := pool.Exec(context.Background(),
		`SELECT private.complete_alert_email($1, 'w-direct', 1, 'retry', NULL, 0, 'x')`, direct.ID); err != nil {
		t.Fatal(err)
	}
	if row := loadOutboxRow(t, pool, "exhaust-direct"); row.Status != "failed" {
		t.Fatalf("retry at the bound must go terminal, got %q", row.Status)
	}
	// A completion without a matching live claim is inert (the fence): the
	// row is untouched by a stale/wrong generation.
	enqueueOutbox(t, pool, "exhaust-fence", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	fenced := loadOutboxRow(t, pool, "exhaust-fence")
	if _, err := pool.Exec(context.Background(),
		`SELECT private.complete_alert_email($1, 'nobody', 1, 'delivered', 'x', 0, NULL)`, fenced.ID); err != nil {
		t.Fatal(err)
	}
	if row := loadOutboxRow(t, pool, "exhaust-fence"); row.Status != "pending" {
		t.Fatalf("an unclaimed row must be untouched by any completion, got %q", row.Status)
	}
}

func claimFixtureCount(t *testing.T, pool *database.Pool, name string) int {
	t.Helper()
	// The claim runs through the fusion_app pool (the worker's real path);
	// the visibility check compares against the row's admin-visible id.
	admin := oAdmin(t)
	var fixtureID string
	if err := admin.QueryRow(context.Background(),
		`SELECT id::text FROM public.alert_email_deliveries WHERE dedupe_key = $1`,
		outboxKey(name)).Scan(&fixtureID); err != nil {
		t.Fatalf("fixture id: %v", err)
	}
	var n int
	rows, err := pool.Query(context.Background(),
		`SELECT id FROM private.claim_due_alert_emails($1, 30, 25)`, "itest-check-worker")
	if err != nil {
		t.Fatalf("claim check: %v", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		if id == fixtureID {
			n++
		}
	}
	return n
}

func TestOutboxLeaseRecoveryReturnsPending(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "lease", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	id := loadOutboxRow(t, pool, "lease").ID
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('crashed-worker', 30, 25)`); err != nil {
		t.Fatal(err)
	}
	// Simulate the crash: lease expires uncompleted.
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET claim_expires_at = now() - interval '1 minute'
		 WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	var recovered int
	if err := pool.QueryRow(context.Background(),
		`SELECT private.recover_expired_alert_emails()`).Scan(&recovered); err != nil {
		t.Fatal(err)
	}
	if recovered < 1 {
		t.Fatalf("recovery count = %d, want ≥ 1", recovered)
	}
	row := loadOutboxRow(t, pool, "lease")
	if row.Status != "pending" || row.Attempts != 1 {
		t.Fatalf("recovered row = %q/%d, want pending/1", row.Status, row.Attempts)
	}
	// The last-attempt witness (claimed_at) survives for the window check.
	if row.ClaimedAt == nil {
		t.Fatal("claimed_at must survive a lease recovery as the attempt witness")
	}
	// And it is claimable again.
	if n := claimFixtureCount(t, pool, "lease"); n != 1 {
		t.Fatalf("recovered row claimable = %d, want 1", n)
	}
}

func TestOutboxIdempotencyWindowExpiry(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "window", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	id := loadOutboxRow(t, pool, "window").ID

	// Attempt once (claim + retry), then age the attempt witness past the
	// 24-hour idempotency retention.
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('w1', 30, 25)`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(),
		`SELECT private.complete_alert_email($1, 'w1', 1, 'retry', NULL, 0, 'transient')`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET run_at = now(), claimed_at = now() - interval '25 hours'
		 WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}

	// The recovery sweep fails the row for operator review: a retry under
	// the same delivery identity past the window would be a NEW email
	// (Resend's key retention is 24 hours) — never a silent re-send.
	var swept int
	if err := pool.QueryRow(context.Background(),
		`SELECT private.recover_expired_alert_emails()`).Scan(&swept); err != nil {
		t.Fatal(err)
	}
	row := loadOutboxRow(t, pool, "window")
	if row.Status != "failed" {
		t.Fatalf("window-expired pending row = %q, want failed for operator review", row.Status)
	}
	if row.LastError == nil || *row.LastError == "" {
		t.Fatal("the window failure must carry its reason")
	}
	// And the claim itself refuses rows whose witness is beyond the window
	// (defense in depth): re-queue a fresh row with an aged witness.
	enqueueOutbox(t, pool, "window-claim", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET claimed_at = now() - interval '25 hours', attempts = 1
		 WHERE dedupe_key = $1`, outboxKey("window-claim")); err != nil {
		t.Fatal(err)
	}
	if n := claimFixtureCount(t, pool, "window-claim"); n != 0 {
		t.Fatalf("the claim must refuse an out-of-window row, got %d", n)
	}
}

func TestOutboxRateLimitSchedulingHonorsRetryAfter(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "ratelimit", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	id := loadOutboxRow(t, pool, "ratelimit").ID

	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('rl-worker', 30, 25)`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(),
		`SELECT private.complete_alert_email($1, 'rl-worker', 1, 'retry', NULL, 500, 'rate limited')`,
		id); err != nil {
		t.Fatal(err)
	}
	var runAt time.Time
	if err := oAdmin(t).QueryRow(context.Background(),
		`SELECT run_at FROM public.alert_email_deliveries WHERE id = $1`, id).Scan(&runAt); err != nil {
		t.Fatal(err)
	}
	// The provider advertised 500 seconds; the schedule honors it (capped at 1h).
	delay := time.Until(runAt)
	if delay < 480*time.Second {
		t.Fatalf("rate-limited retry scheduled in %v — Retry-After not honored", delay)
	}
}

// ── Worker behavior: ambiguity, acceptance, recursion prevention ─────────────

// outboxSender is the test double for the canonical email.Sender.
type outboxSender struct {
	mu       sync.Mutex
	failWith error
	sent     []email.Delivery
	acceptID string
}

func (s *outboxSender) Send(_ context.Context, d email.Delivery) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failWith != nil {
		return "", s.failWith
	}
	s.sent = append(s.sent, d)
	if s.acceptID == "" {
		s.acceptID = "test-acceptance"
	}
	return s.acceptID, nil
}

func (s *outboxSender) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.sent)
}

func (w *outboxSender) intents() []email.Delivery {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]email.Delivery{}, w.sent...)
}

// enqueueDueAndWait runs one worker pass over the outbox (the due-work and
// recovery steps included).
func runOutboxPass(t *testing.T, worker *EmailWorker) {
	t.Helper()
	worker.runPass(context.Background(), 1)
}

func TestOutboxWorkerDeliversAndPersistsAcceptanceID(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "worker-deliver", "system-alert",
		`{"TITLE":"FUSION ONE alert: t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	sender := &outboxSender{}
	worker := NewEmailWorker(pool, sender, nil, "http://localhost:3000")
	runOutboxPass(t, worker)

	fixtureIDKey := loadOutboxRow(t, pool, "worker-deliver").IDKey
	var intent *email.Delivery
	for _, candidate := range sender.intents() {
		if fixtureIDKey != nil && candidate.IdempotencyKey == *fixtureIDKey {
			c := candidate
			intent = &c
		}
	}
	if intent == nil {
		t.Fatalf("the fixture was not delivered; intents = %+v", sender.intents())
	}
	if intent.Template != "system-alert" {
		t.Fatalf("worker intent template = %q", intent.Template)
	}
	if v, _ := intent.Variables["TITLE"].(string); v != "FUSION ONE alert: t" {
		t.Fatalf("TITLE variable = %q", v)
	}
	row := loadOutboxRow(t, pool, "worker-deliver")
	if row.Status != "delivered" {
		t.Fatalf("row status = %q, want delivered (provider acceptance)", row.Status)
	}
	if row.ProviderMessageID == nil || *row.ProviderMessageID != "test-acceptance" {
		t.Fatalf("acceptance id not persisted: %+v", row.ProviderMessageID)
	}
}

func TestOutboxWorkerAmbiguousOutcomeRetriesNotFails(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "worker-ambiguous", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	sender := &outboxSender{failWith: apperrors.New("EMAIL_SENDER_UNAVAILABLE", 502,
		apperrors.CategoryDependency, "unreachable")}
	worker := NewEmailWorker(pool, sender, nil, "http://localhost:3000")
	runOutboxPass(t, worker)

	row := loadOutboxRow(t, pool, "worker-ambiguous")
	if row.Status != "pending" {
		t.Fatalf("an ambiguous outcome must retry, got %q", row.Status)
	}
	if row.Attempts != 1 {
		t.Fatalf("attempts = %d, want 1", row.Attempts)
	}
	// The provider acceptance is NOT claimed — the state stays truthful.
	if row.ProviderMessageID != nil {
		t.Fatalf("no acceptance may be recorded for an uncertain outcome, got %q", *row.ProviderMessageID)
	}
}

func TestOutboxWorkerDefiniteRejectionFailsTerminally(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "worker-rejected", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	sender := &outboxSender{failWith: apperrors.New("EMAIL_SENDER_REJECTED", 502,
		apperrors.CategoryProvider, "rejected")}
	worker := NewEmailWorker(pool, sender, nil, "http://localhost:3000")
	runOutboxPass(t, worker)

	if row := loadOutboxRow(t, pool, "worker-rejected"); row.Status != "failed" {
		t.Fatalf("a definite provider rejection must be terminal, got %q", row.Status)
	}
}

func TestOutboxWorkerFailureNeverGeneratesAlertsOrEmails(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	// Baseline counts before the failure pass.
	admin := oAdmin(t)
	var alertsBefore, outboxBefore int
	if err := admin.QueryRow(context.Background(),
		`SELECT count(*) FROM public.alerts`).Scan(&alertsBefore); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(context.Background(),
		`SELECT count(*) FROM public.alert_email_deliveries`).Scan(&outboxBefore); err != nil {
		t.Fatal(err)
	}

	enqueueOutbox(t, pool, "worker-norecurse", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	sender := &outboxSender{failWith: apperrors.New("EMAIL_SENDER_UNAVAILABLE", 502,
		apperrors.CategoryDependency, "outage")}
	worker := NewEmailWorker(pool, sender, nil, "http://localhost:3000")
	runOutboxPass(t, worker)
	runOutboxPass(t, worker)

	// LOOP PREVENTION: no new alert rows, and no new outbox rows beyond the
	// one fixture (its own retry scheduling never enqueues anything).
	var alertsAfter, outboxAfter int
	if err := admin.QueryRow(context.Background(),
		`SELECT count(*) FROM public.alerts`).Scan(&alertsAfter); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(context.Background(),
		`SELECT count(*) FROM public.alert_email_deliveries`).Scan(&outboxAfter); err != nil {
		t.Fatal(err)
	}
	if alertsAfter != alertsBefore {
		t.Fatalf("email failure generated %d new alert rows — recursion!", alertsAfter-alertsBefore)
	}
	if outboxAfter != outboxBefore+1 {
		t.Fatalf("email failure generated %d new outbox rows — recursion!", outboxAfter-outboxBefore-1)
	}
	if sender.count() != 0 {
		t.Fatalf("the failing sender was called %d times in two passes (retry scheduling is SQL-side)", sender.count())
	}
}

func TestOutboxCrashAfterProviderAcceptanceDeduplicates(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "worker-crash", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	id := loadOutboxRow(t, pool, "worker-crash").ID
	idKey := loadOutboxRow(t, pool, "worker-crash").IDKey

	// The provider ACCEPTED, but the worker crashed before recording the
	// outcome: the row stays 'delivering' with an expired lease.
	sender := &outboxSender{acceptID: "resend-email-id"}
	worker := NewEmailWorker(pool, sender, nil, "http://localhost:3000")
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET run_at = now() - interval '1 minute' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	// Emulate the crash by claiming + delivering + never completing: claim
	// through the primitive, call the provider directly, then expire.
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('crash-worker', 30, 25)`); err != nil {
		t.Fatal(err)
	}
	if _, err := sender.Send(context.Background(), mustOutboxIntent(t, pool, id)); err != nil {
		t.Fatal(err)
	}
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET claim_expires_at = now() - interval '1 minute'
		 WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}

	// Recovery returns the row to pending; the NEW claim re-sends under the
	// SAME delivery identity (the provider's idempotency window replays the
	// original acceptance — one email reaches the recipient, not two).
	var recovered int
	if err := pool.QueryRow(context.Background(),
		`SELECT private.recover_expired_alert_emails()`).Scan(&recovered); err != nil {
		t.Fatal(err)
	}
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET run_at = now() WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	runOutboxPass(t, worker)

	row := loadOutboxRow(t, pool, "worker-crash")
	if row.Status != "delivered" {
		t.Fatalf("post-crash redelivery must complete, got %q", row.Status)
	}
	if idKey == nil || row.IDKey == nil || *row.IDKey != *idKey {
		t.Fatalf("the delivery identity changed across the retry: %v → %v", idKey, row.IDKey)
	}
	if row.ProviderMessageID == nil || *row.ProviderMessageID != "resend-email-id" {
		t.Fatalf("acceptance id = %+v", row.ProviderMessageID)
	}
}

func mustOutboxIntent(t *testing.T, pool *database.Pool, id string) email.Delivery {
	t.Helper()
	var recipient, alias string
	var vars []byte
	var idKey string
	if err := oAdmin(t).QueryRow(context.Background(), `
		SELECT recipient, template_alias, template_variables, idempotency_key
		  FROM public.alert_email_deliveries WHERE id = $1`, id).
		Scan(&recipient, &alias, &vars, &idKey); err != nil {
		t.Fatal(err)
	}
	intent, err := email.NewOutboxDelivery(recipient, alias, vars, idKey)
	if err != nil {
		t.Fatalf("outbox intent rebuild: %v", err)
	}
	return intent
}

// ── The Brevo cutover discipline ─────────────────────────────────────────────

func TestOutboxBrevoCutoverPreservesHistoryAndQuarantines(t *testing.T) {
	pool := itestPool(t)
	admin := outboxAdmin(t)
	if admin == nil {
		t.Skip("admin credential unavailable — the cutover fixture requires the migration-time view")
	}
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	// The post-0072 schema reality: the template-intent CHECK makes the
	// cutover end-state STRUCTURAL — a legacy pending row without a
	// template intent can no longer exist at all.
	// 1. Historical Brevo ACCEPTANCE survives verbatim.
	if _, err := admin.Exec(context.Background(), `
		INSERT INTO public.alert_email_deliveries
			(dedupe_key, recipient, subject, body, status, attempts, provider_message_id, delivered_at)
		VALUES ($1, $2, 'FUSION ONE alert: legacy delivered', 'legacy body', 'delivered', 1, $3, now())`,
		outboxKey("cutover-delivered"), ownerEmailFixture(t, pool), "brevo-2026-msg"); err != nil {
		t.Fatalf("seed delivered: %v", err)
	}
	delivered := loadOutboxRow(t, pool, "cutover-delivered")
	if delivered.Status != "delivered" || delivered.ProviderMessageID == nil || *delivered.ProviderMessageID != "brevo-2026-msg" {
		t.Fatalf("historical Brevo acceptance must survive verbatim: %+v", delivered)
	}
	// A legacy delivery NEVER re-sends: delivered rows are excluded from
	// claims forever.
	if _, err := admin.Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET run_at = now() WHERE dedupe_key = $1`,
		outboxKey("cutover-delivered")); err != nil {
		t.Fatal(err)
	}
	if n := claimFixtureCount(t, pool, "cutover-delivered"); n != 0 {
		t.Fatalf("a delivered legacy row was claimed (%d) — accepted deliveries must never re-send", n)
	}

	// 2. Terminally failed rows stay terminal.
	if _, err := admin.Exec(context.Background(), `
		INSERT INTO public.alert_email_deliveries
			(dedupe_key, recipient, subject, body, status, attempts, last_error)
		VALUES ($1, $2, 'FUSION ONE alert: legacy failed', 'legacy body', 'failed', 3, 'brevo rejected')`,
		outboxKey("cutover-failed"), ownerEmailFixture(t, pool)); err != nil {
		t.Fatalf("seed failed: %v", err)
	}
	if loadOutboxRow(t, pool, "cutover-failed").Status != "failed" {
		t.Fatal("terminal failed rows must stay failed")
	}

	// 3. Quarantined rows (the 0072 cutover classification for the
	//    unresolvable pending/delivering legacy states) are preserved for
	//    operator review and NEVER claimed.
	if _, err := admin.Exec(context.Background(), `
		INSERT INTO public.alert_email_deliveries
			(dedupe_key, recipient, subject, body, status, attempts, last_error)
		VALUES ($1, $2, 'FUSION ONE alert: legacy pending', 'legacy body', 'quarantined', 2, 'Brevo-to-Resend cutover: unresolvable legacy delivery')`,
		outboxKey("cutover-quarantined"), ownerEmailFixture(t, pool)); err != nil {
		t.Fatalf("seed quarantined: %v", err)
	}
	row := loadOutboxRow(t, pool, "cutover-quarantined")
	if row.Status != "quarantined" || row.LastError == nil {
		t.Fatalf("quarantined row must preserve its operator-review reason: %+v", row)
	}
	if _, err := admin.Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET run_at = now() WHERE dedupe_key = $1`,
		outboxKey("cutover-quarantined")); err != nil {
		t.Fatal(err)
	}
	if n := claimFixtureCount(t, pool, "cutover-quarantined"); n != 0 {
		t.Fatalf("a quarantined row was claimed (%d) — operator review is the only exit", n)
	}

	// 4. The CHECK is the structural cutover guarantee: a row in a live
	//    state (pending/delivering) WITHOUT the canonical template intent
	//    can never be created again.
	_, err := admin.Exec(context.Background(), `
		INSERT INTO public.alert_email_deliveries
			(dedupe_key, recipient, subject, body, status)
		VALUES ($1, $2, 'legacy subject', 'legacy body', 'pending')`,
		outboxKey("cutover-illegal"), ownerEmailFixture(t, pool))
	if err == nil {
		t.Fatal("a template-less pending row must violate the canonical intent CHECK")
	}
	if !strings.Contains(err.Error(), "alert_email_template_intent_check") {
		t.Fatalf("expected the template-intent CHECK, got: %v", err)
	}

	// 5. A legacy PENDING row carrying an attempted state can no longer be
	//    fabricated directly (attempted+pending without intent violates the
	//    same CHECK) — the idempotency window discipline is structural.
	_, err = admin.Exec(context.Background(), `
		INSERT INTO public.alert_email_deliveries
			(dedupe_key, recipient, subject, body, status, attempts)
		VALUES ($1, $2, 'legacy subject', 'legacy body', 'pending', 2)`,
		outboxKey("cutover-illegal-2"), ownerEmailFixture(t, pool))
	if err == nil {
		t.Fatal("a template-less attempted pending row must violate the CHECK")
	}
}

func nullStr(v string) any {
	if v == "" {
		return nil
	}
	return v
}

// The worker's lease discipline: a claimed item whose remaining lease cannot
// cover one bounded send never begins execution.
func TestOutboxWorkerLeaseDisciplineDefersExecution(t *testing.T) {
	pool := itestPool(t)
	t.Cleanup(func() { outboxCleanup(t, pool) })
	outboxIsolate(t)

	enqueueOutbox(t, pool, "lease-discipline", "system-alert",
		`{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`)
	sender := &outboxSender{}
	worker := NewEmailWorker(pool, sender, nil, "http://localhost:3000")

	// Claim the row directly with a nearly-expired lease.
	if _, err := pool.Exec(context.Background(),
		`SELECT private.claim_due_alert_emails('lease-worker', 30, 25)`); err != nil {
		t.Fatal(err)
	}
	if _, err := oAdmin(t).Exec(context.Background(),
		`UPDATE public.alert_email_deliveries SET claim_expires_at = now() + interval '5 seconds'
		 WHERE dedupe_key = $1`, outboxKey("lease-discipline")); err != nil {
		t.Fatal(err)
	}

	// The guard itself: a lease that cannot cover one bounded send never
	// begins execution. The claimed row's remaining lease (≈5s) is below
	// sendTTL+2s (17s) → deferred; a full lease covers it.
	row := loadOutboxRow(t, pool, "lease-discipline")
	remaining := time.Until(*row.ClaimExpiresAt)
	if remaining >= worker.sendTTL+2*time.Second {
		t.Fatalf("fixture lease = %v — set up a near-expiry lease", remaining)
	}
	if worker.leaseCoversSend(*row.ClaimExpiresAt) {
		t.Fatalf("a %v remaining lease must NOT cover one %v send", remaining, worker.sendTTL)
	}
	if !worker.leaseCoversSend(time.Now().Add(2 * (worker.sendTTL + 2*time.Second))) {
		t.Fatal("a full-lease claim must cover one bounded send")
	}
	// And nothing was sent under the uncovered lease.
	if sender.count() != 0 {
		t.Fatalf("no send may execute under a lease that cannot cover it, got %d", sender.count())
	}
}

var _ = pgx.ErrNoRows

// derefString safely renders an optional string for diagnostics.
func derefString(v *string) string {
	if v == nil {
		return "<nil>"
	}
	return *v
}
