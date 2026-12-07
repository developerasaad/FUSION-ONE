// Copyright (c) 2026 developerasaad
// All rights reserved.

package messages

import (
	"context"
	"fmt"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"fusionone.com/server/internal/domain/documents"
	"fusionone.com/server/internal/integrations/meta"
	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
)

// ─── Harness ─────────────────────────────────────────────────────────────────

func connectPool(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	pool, err := database.Connect(ctx, env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func fixtureAdmin(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../../database/tools/.env")
	if env["TEST_SUPABASE_DB_URL"] == "" {
		t.Log("no admin credential — fixture setup/cleanup degraded")
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	admin, err := database.Connect(ctx, env["TEST_SUPABASE_DB_URL"])
	if err != nil {
		t.Logf("admin connect — fixture cleanup degraded (admin credential unavailable; fixtures accumulate): %v", err)
		return nil
	}
	t.Cleanup(admin.Close)
	return admin
}

func serverEnvValue(t *testing.T, key string) string {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	return env[key]
}

// testService builds a messaging service on the shared pool with the
// simulator-backed Meta client (SEND configured) — the contract-test
// configuration.
func testService(t *testing.T, pool *database.Pool, sim *metaSimulator, storage objectstorage.Storage) *Service {
	t.Helper()
	client := testMetaClient(sim.baseURL())
	sender := meta.NewSender(client, "phone-1")
	docService := documents.NewService(pool, nil, nil)
	return NewService(pool, docService, client, sender, storage, paymentQRTestLocation(t), fastTuning(), nil)
}

// unconfiguredService builds the fail-closed configuration (no Meta
// credentials — SEND unconfigured, like the sandbox dev server).
func unconfiguredService(t *testing.T, pool *database.Pool) *Service {
	t.Helper()
	client := meta.NewClient(meta.Config{RequestTimeout: 5 * time.Second})
	sender := meta.NewSender(client, "")
	docService := documents.NewService(pool, nil, nil)
	return NewService(pool, docService, client, sender, nil, paymentQRTestLocation(t), fastTuning(), nil)
}

func fastTuning() RuntimeTuning {
	return RuntimeTuning{
		PollInterval:            5 * time.Second,
		JobLease:                300 * time.Second,
		StandardConcurrency:     2,
		WebhookEventLease:       30 * time.Second,
		WebhookEventConcurrency: 4,
		StaleAwaitingDelivery:   24 * time.Hour,
		WebhookMaxBodyBytes:     1 << 20,
	}
}

// uniquePhone returns a fresh valid Indian mobile per call.
var phoneSeq int64

func uniquePhone() string {
	n := time.Now().UnixNano()%90000 + 10000
	return fmt.Sprintf("9198%08d", n)
}

// ─── Business fixtures (direct admin inserts; deleted per-test) ─────────────

type saleFixture struct {
	partyID    string
	saleID     string
	itemID     string
	billNumber string
	phone      string
}

// fixtureImeiSeq seeds unique 15-digit IMEIs for the sale fixtures.
var fixtureImeiSeq int64

func nextFixtureImei() string {
	n := atomic.AddInt64(&fixtureImeiSeq, 1)
	return fmt.Sprintf("99%07d%06d", time.Now().UnixNano()%10000000, n%1000000)
}

func insertSaleFixture(t *testing.T, admin *database.Pool, due float64, status string) saleFixture {
	t.Helper()
	if admin == nil {
		t.Skip("sale fixtures require the DB-admin maintenance path (admin credential unavailable in this environment)")
	}
	ctx := context.Background()
	f := saleFixture{phone: uniquePhone(), billNumber: "SAL-T" + fmt.Sprintf("%d", time.Now().UnixNano()%100000)}
	if err := admin.QueryRow(ctx, `
                INSERT INTO public.parties (name, number) VALUES ($1, $2) RETURNING id::text`,
		"Messaging Test Party", f.phone).Scan(&f.partyID); err != nil {
		t.Fatalf("party insert: %v", err)
	}
	var fyID, bankID string
	if err := admin.QueryRow(ctx, `SELECT id::text FROM public.financial_years WHERE status='open' LIMIT 1`).Scan(&fyID); err != nil {
		t.Fatalf("open fy: %v", err)
	}
	if err := admin.QueryRow(ctx, `SELECT id::text FROM public.bank_accounts LIMIT 1`).Scan(&bankID); err != nil {
		t.Fatalf("bank account: %v", err)
	}
	// A DEDICATED device per fixture. Borrowing an existing in-stock row
	// raced concurrent packages (their fixture devices are created and
	// deleted mid-test — the borrowed id could vanish between this
	// fixture's SELECT and INSERT, an FK violation).
	if err := admin.QueryRow(ctx, `
                INSERT INTO public.inventory_items (brand, model, imei, ram_rom, color,
                        purchase_price, base_selling_price, status, source, financial_year_id)
                VALUES ('MsgFixture', 'Device', $1, '8/128', 'Black', 9000, 18500, 'in_stock', 'purchase', $2)
                RETURNING id::text`,
		nextFixtureImei(), fyID).Scan(&f.itemID); err != nil {
		t.Fatalf("fixture device insert: %v", err)
	}
	paid := 0.0
	total := 18500.0
	if due < 0 {
		due = 0
	}
	if due > total {
		total = due
	}
	if err := admin.QueryRow(ctx, `
                INSERT INTO public.sales (bill_number, party_id, total, final_total, paid, due,
                        bank_account_id, date, financial_year_id, status)
                VALUES ($1, $2, $3, $3, $4, $5, $6, now(), $7, $8)
                RETURNING id::text`,
		f.billNumber, f.partyID, total, paid, due, bankID, fyID, status).Scan(&f.saleID); err != nil {
		t.Fatalf("sale insert: %v", err)
	}
	if _, err := admin.Exec(ctx, `
                INSERT INTO public.sale_items (sale_id, inventory_item_id, sold_price)
                VALUES ($1, $2, 18500)`, f.saleID, f.itemID); err != nil {
		t.Fatalf("sale item insert: %v", err)
	}
	t.Cleanup(func() { deleteSaleFixture(t, admin, f) })
	return f
}

func deleteSaleFixture(t *testing.T, admin *database.Pool, f saleFixture) {
	t.Helper()
	if admin == nil {
		return
	}
	if admin == nil {
		return
	}
	ctx := context.Background()
	// Deliveries FIRST (the job rows they reference are deleted below).
	_, _ = admin.Exec(ctx, `DELETE FROM public.message_deliveries WHERE job_id IN (SELECT id FROM public.message_jobs WHERE sale_id = $1)`, f.saleID)
	_, _ = admin.Exec(ctx, `DELETE FROM public.message_jobs WHERE sale_id = $1`, f.saleID)
	_, _ = admin.Exec(ctx, `DELETE FROM public.reminder_settings WHERE sale_id = $1`, f.saleID)
	_, _ = admin.Exec(ctx, `DELETE FROM public.sale_items WHERE sale_id = $1`, f.saleID)
	_, _ = admin.Exec(ctx, `DELETE FROM public.sales WHERE id = $1`, f.saleID)
	_, _ = admin.Exec(ctx, `DELETE FROM public.inventory_items WHERE id = $1`, f.itemID)
	_, _ = admin.Exec(ctx, `DELETE FROM public.parties WHERE id = $1`, f.partyID)
}

// ─── Baseline discipline: snapshot/restore the messaging singletons ─────────

type singletonSnapshot struct {
	settings    string // full row tuple values, "" = absent
	integration string
}

func snapshotSingletons(tb testing.TB, pool *database.Pool) singletonSnapshot {
	ctx := context.Background()
	snap := singletonSnapshot{}
	_ = pool.QueryRow(ctx, `
                SELECT coalesce(payment_details_enabled::text,'') || '|' || coalesce(payment_upi_id,'') || '|' ||
                       coalesce(payment_qr_storage_path,'') || '|' || coalesce(auto_send_sale::text,'') FROM public.message_settings WHERE singleton=1`).
		Scan(&snap.settings)
	_ = pool.QueryRow(ctx, `
                SELECT coalesce(display_phone,'') || '|' || coalesce(account_status,'') || '|' ||
                       coalesce(platform_type,'') || '|' || coalesce(last_webhook_at::text,'') FROM public.message_integration WHERE singleton=1`).
		Scan(&snap.integration)
	return snap
}

func restoreSingletons(tb testing.TB, admin *database.Pool, snap singletonSnapshot) {
	if admin == nil {
		return
	}
	ctx := context.Background()
	// The suite's baseline was empty singletons; the runtime ensured rows
	// exist. Restore = empty (the next boot re-ensures idempotently; the
	// reference discipline truncates the messaging tables on reset).
	_, _ = admin.Exec(ctx, `DELETE FROM public.message_settings`)
	_, _ = admin.Exec(ctx, `DELETE FROM public.message_integration`)
	// Sweep payment_details jobs: their recipients are per-run generated
	// values, so the per-test recipient-keyed cleanups can miss them — the
	// baseline carries none, every remaining one is test dirt. Webhook
	// inbox rows from the intake tests are baseline-empty too (retention
	// would age them out; the suite restores the exact baseline instead).
	_, _ = admin.Exec(ctx, `DELETE FROM public.message_deliveries WHERE job_id IN (SELECT id FROM public.message_jobs WHERE job_type = 'payment_details')`)
	_, _ = admin.Exec(ctx, `DELETE FROM public.message_jobs WHERE job_type = 'payment_details'`)
	_, _ = admin.Exec(ctx, `DELETE FROM public.message_webhook_events`)
	if snap.settings != "" || snap.integration != "" {
		if tb != nil {
			tb.Logf("pre-suite singletons existed and were reset to the empty baseline (settings=%q integration=%q)", snap.settings, snap.integration)
		}
	}
}

func TestMain(m *testing.M) {
	// Baseline discipline: snapshot the messaging singletons before the
	// suite, restore the (empty) baseline after — the reference test
	// discipline (settings/template-registry/integration snapshotted and
	// restored; the runtime re-ensures idempotently on the next boot).
	env := config.ReadEnvFile("../../../.env")
	adminEnv := config.ReadEnvFile("../../../../database/tools/.env")
	snap := singletonSnapshot{}
	var admin *database.Pool
	if env["SUPABASE_DB_URL"] != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		pool, err := database.Connect(ctx, env["SUPABASE_DB_URL"])
		if err == nil {
			snap = snapshotSingletons(nil, pool)
			pool.Close()
		}
		cancel()
	}
	if adminEnv["TEST_SUPABASE_DB_URL"] != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		connected, err := database.Connect(ctx, adminEnv["TEST_SUPABASE_DB_URL"])
		if err == nil {
			admin = connected
			// Purge orphaned delivery rows from earlier suite runs (their jobs
			// are gone; the wamid unique index would collide), any leftover
			// payment_details jobs (recipients are per-run generated values;
			// the baseline carries none), and webhook inbox leftovers.
			_, _ = connected.Exec(ctx, `DELETE FROM public.message_deliveries WHERE wamid LIKE 'wamid-sim-%'`)
			_, _ = connected.Exec(ctx, `DELETE FROM public.message_deliveries WHERE job_id IN (SELECT id FROM public.message_jobs WHERE job_type = 'payment_details')`)
			_, _ = connected.Exec(ctx, `DELETE FROM public.message_jobs WHERE job_type = 'payment_details'`)
			_, _ = connected.Exec(ctx, `DELETE FROM public.message_webhook_events`)
		}
		cancel()
	}

	code := m.Run()

	// Ensure no process-wide runtime state leaks between packages.
	SetDispatcher(nil)
	SetWebhookProcessor(nil)
	if admin != nil {
		restoreSingletons(nil, admin, snap)
		admin.Close()
	}
	if code != 0 {
		fmt.Printf("messages test suite failed: %d\n", code)
	}
	os.Exit(code)
}

// ─── Claim protocol ─────────────────────────────────────────────────────────

func TestClaimConcurrencyOneWinner(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)
	fixture := insertSaleFixture(t, admin, 7500, "active")

	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID,
	})
	if err != nil || !result.Created {
		t.Fatalf("insert: %v created=%v", err, result.Created)
	}
	jobID := result.Job.ID

	// Two simultaneous claimers: exactly one wins (FOR UPDATE SKIP LOCKED).
	var wg sync.WaitGroup
	var winner atomicBool
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			claimed, err := svc.claimExactJob(context.Background(), jobID)
			if err != nil {
				t.Errorf("claim error: %v", err)
				return
			}
			if claimed != nil {
				if !winner.CompareAndSwap(false, true) {
					t.Error("BOTH claimers won — SKIP LOCKED violated")
				}
			}
		}()
	}
	wg.Wait()
	if !winner.Load() {
		t.Fatal("neither claimer won")
	}
	job, err := svc.getMessageJob(context.Background(), jobID)
	if err != nil || job == nil {
		t.Fatalf("reload: %v", err)
	}
	if job.Status != StatusProcessing {
		t.Fatalf("claimed job must be processing, got %s", job.Status)
	}
	if job.Attempts != 1 {
		t.Fatalf("claim consumes exactly one attempt, got %d", job.Attempts)
	}
	if job.ClaimedBy == nil || *job.ClaimedBy != WorkerID() {
		t.Fatalf("claim attribution must be this worker, got %v", job.ClaimedBy)
	}
}

type atomicBool struct {
	mu sync.Mutex
	v  bool
}

func (b *atomicBool) CompareAndSwap(old, new bool) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.v == old {
		b.v = new
		return true
	}
	return false
}
func (b *atomicBool) Load() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.v
}

// ─── Job outcome state machine ──────────────────────────────────────────────

func TestCompleteMessageJobOutcomeStateMachine(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)

	// release: preserves the attempt budget.
	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	claimed, err := svc.claimExactJob(context.Background(), result.Job.ID)
	if err != nil || claimed == nil {
		t.Fatalf("claim: %v", err)
	}
	cat, code := "runtime_invariant", "META_NOT_CONFIGURED"
	msg := "worker-wide condition"
	updated, status, err := svc.completeMessageJob(context.Background(), claimed.ID, "release", &cat, &code, &msg)
	if err != nil || !updated {
		t.Fatalf("release: %v updated=%v", err, updated)
	}
	if status != "pending" {
		t.Fatalf("release must return to pending, got %s", status)
	}
	job, _ := svc.getMessageJob(context.Background(), claimed.ID)
	if job.Attempts != 0 {
		t.Fatalf("release must roll back the claim's attempt increment, got %d", job.Attempts)
	}
	if job.LastErrorCode == nil || *job.LastErrorCode != "META_NOT_CONFIGURED" {
		t.Fatalf("release must record the durable error facts, got %+v", job.LastErrorCode)
	}

	// retry at the budget bound → terminal RETRY_EXHAUSTED.
	fixture2 := insertSaleFixture(t, admin, 7500, "active")
	result2, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture2.saleID})
	// Exhaust the budget by claiming+retrying up to max_attempts. The retry
	// backoff moves run_at into the future — pull it due before each claim.
	for i := 0; i < 5; i++ {
		_, _ = admin.Exec(context.Background(),
			`UPDATE public.message_jobs SET run_at = now() WHERE id = $1`, result2.Job.ID)
		claimed2, err := svc.claimExactJob(context.Background(), result2.Job.ID)
		if err != nil {
			t.Fatalf("claim %d: %v", i, err)
		}
		if claimed2 == nil {
			job2, _ := svc.getMessageJob(context.Background(), result2.Job.ID)
			if i == 4 {
				// The claim may refuse once attempts == max; force the final
				// retry to prove the exhausted bound.
				updated, status, _ := svc.completeMessageJob(context.Background(), result2.Job.ID, "retry", &cat, &code, &msg)
				if !updated {
					t.Fatal("final retry must persist")
				}
				if status != "failed" {
					t.Fatalf("retry at the bound must terminate failed, got %s", status)
				}
				break
			}
			t.Fatalf("claim %d unexpectedly refused (attempts=%d max=%d)", i, job2.Attempts, job2.MaxAttempts)
		}
		updated, _, _ := svc.completeMessageJob(context.Background(), claimed2.ID, "retry", &cat, &code, &msg)
		if !updated {
			t.Fatal("retry must persist")
		}
	}
	job2, _ := svc.getMessageJob(context.Background(), result2.Job.ID)
	if job2.Status != StatusFailed {
		t.Fatalf("expected failed/RETRY_EXHAUSTED, got %s", job2.Status)
	}
	if job2.LastErrorCode == nil || *job2.LastErrorCode != "RETRY_EXHAUSTED" {
		t.Fatalf("expected RETRY_EXHAUSTED code, got %+v", job2.LastErrorCode)
	}
}

// ─── Crash recovery ─────────────────────────────────────────────────────────

func TestCrashRecoveryExpiredLeases(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)

	// (a) Expired claim WITHOUT an in-flight attempt → pending (retry).
	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	claimed, _ := svc.claimExactJob(context.Background(), result.Job.ID)
	if claimed == nil {
		t.Fatal("claim failed")
	}
	// Expire the lease directly.
	_, _ = pool.Exec(context.Background(),
		`UPDATE public.message_jobs SET claim_expires_at = now() - interval '1 minute' WHERE id = $1`, claimed.ID)
	recovered, err := svc.recoverExpiredMessageJobs(context.Background())
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	found := false
	for _, r := range recovered {
		if r.ID == claimed.ID {
			found = true
		}
	}
	if !found {
		// The live dev server's always-on recovery loop (15s cadence) may
		// have recovered the expired claim between the UPDATE above and
		// this call — verify the recovery EFFECT instead of this call's
		// list (an unrecovered claim stays processing).
		concurrent, _ := svc.getMessageJob(context.Background(), claimed.ID)
		if concurrent == nil || concurrent.Status != StatusPending {
			t.Fatal("expired claim not recovered")
		}
	}
	job, _ := svc.getMessageJob(context.Background(), claimed.ID)
	if job.Status != StatusPending {
		t.Fatalf("expired claim without attempt must return to pending, got %s", job.Status)
	}

	// (b) Expired claim WITH a surviving in-flight attempt → ambiguous.
	fixture2 := insertSaleFixture(t, admin, 7500, "active")
	result2, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture2.saleID})
	claimed2, _ := svc.claimExactJob(context.Background(), result2.Job.ID)
	if claimed2 == nil {
		t.Fatal("claim2 failed")
	}
	// Simulate the crash-after-attempt-commit state.
	if _, err := pool.Exec(context.Background(), `
                INSERT INTO public.message_deliveries (job_id, attempt_number, local_correlation_id, recipient, status)
                VALUES ($1, 1, $2, '919800000000', 'submitting')`, claimed2.ID, "corr-crash-1"); err != nil {
		t.Fatalf("in-flight attempt insert: %v", err)
	}
	_, _ = pool.Exec(context.Background(),
		`UPDATE public.message_jobs SET claim_expires_at = now() - interval '1 minute' WHERE id = $1`, claimed2.ID)
	recovered, _ = svc.recoverExpiredMessageJobs(context.Background())
	job2, _ := svc.getMessageJob(context.Background(), claimed2.ID)
	if job2.Status != StatusAmbiguous {
		t.Fatalf("expired claim with in-flight attempt must be ambiguous, got %s", job2.Status)
	}
}

// ─── Monotonic reducer ──────────────────────────────────────────────────────

func TestMonotonicReducerAndReminderCounting(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)
	fixture := insertSaleFixture(t, admin, 7500, "active")

	// Configure a reminder chain (the reducer increments reminders_sent).
	if _, err := svc.upsertReminderConfig(context.Background(), fixture.saleID, true, 7, 5); err != nil {
		t.Fatalf("reminder config: %v", err)
	}
	result, insErr := svc.insertJob(context.Background(), map[string]any{
		"job_type": "reminder", "trigger_source": "manual", "sale_id": fixture.saleID})
	if insErr != nil {
		t.Fatalf("reminder insert: %v", insErr)
	}
	if result.Job == nil {
		t.Fatal("reminder insert produced no job")
	}
	// The conflict loader returned the CHAIN job (first reminder one
	// frequency period out); pull it due for this test's claim.
	_, _ = admin.Exec(context.Background(), `UPDATE public.message_jobs SET run_at = now() WHERE id = $1`, result.Job.ID)
	claimed, claimErr := svc.claimExactJob(context.Background(), result.Job.ID)
	if claimErr != nil {
		t.Fatalf("claim: %v", claimErr)
	}
	if claimed == nil {
		t.Fatal("claim failed")
	}

	// Create the delivery attempt in accepted state (as after wamid).
	if _, err := pool.Exec(context.Background(), `
                INSERT INTO public.message_deliveries (job_id, attempt_number, local_correlation_id, recipient, wamid, status, submitted_at)
                VALUES ($1, 1, $2, $3, $4, 'accepted', now())`,
		claimed.ID, "corr-red-1", "919800000000", "wamid-red-1"); err != nil {
		t.Fatalf("attempt insert: %v", err)
	}
	var deliveryID string
	if err := pool.QueryRow(context.Background(),
		`SELECT id::text FROM public.message_deliveries WHERE job_id = $1`, claimed.ID).Scan(&deliveryID); err != nil {
		t.Fatalf("delivery id: %v", err)
	}

	// accepted → submitted outcome first (as the executor would).
	if _, _, err := svc.completeMessageJob(context.Background(), claimed.ID, "submitted", nil, nil, nil); err != nil {
		t.Fatalf("submitted: %v", err)
	}

	// sent → delivered → read.
	for _, target := range []string{DeliverySent, DeliveryDelivered, DeliveryRead} {
		res, err := svc.advanceDelivery(context.Background(), deliveryID, target, "", "wamid-red-1", nil)
		if err != nil {
			t.Fatalf("advance %s: %v", target, err)
		}
		if !res.Updated {
			t.Fatalf("advance %s must update", target)
		}
	}
	// Duplicates rejected.
	res, _ := svc.advanceDelivery(context.Background(), deliveryID, DeliveryDelivered, "", "wamid-red-1", nil)
	if res.Updated {
		t.Error("duplicate delivered must be rejected by the monotonic reducer")
	}
	// Regression rejected.
	res, _ = svc.advanceDelivery(context.Background(), deliveryID, DeliverySent, "", "wamid-red-1", nil)
	if res.Updated {
		t.Error("read→sent regression must be rejected")
	}
	// failed never overwrites delivered/read.
	res, _ = svc.advanceDelivery(context.Background(), deliveryID, DeliveryFailed, "", "wamid-red-1", nil)
	if res.Updated {
		t.Error("failed must never overwrite delivered/read")
	}

	// Reminder counting: exactly-once on delivered.
	cfg, err := svc.getReminderConfig(context.Background(), fixture.saleID)
	if err != nil || cfg == nil {
		t.Fatalf("reminder config read: %v", err)
	}
	if cfg.RemindersSent != 1 {
		t.Fatalf("delivered must increment reminders_sent exactly once, got %d", cfg.RemindersSent)
	}
	// Job coupling: the reducer moved the job to succeeded.
	job, _ := svc.getMessageJob(context.Background(), claimed.ID)
	if job == nil || job.Status != StatusSucceeded {
		t.Fatalf("delivered must complete the job, got %+v", job)
	}

	// Untracked wamids harmless.
	delivery, err := svc.findDeliveryByWamid(context.Background(), "wamid-nobody-1")
	if err != nil || delivery != nil {
		t.Errorf("untracked wamid must find nothing, got %+v err=%v", delivery, err)
	}
}

// ─── Manual send dedup (create-or-reuse) ────────────────────────────────────

func TestManualSendCreateOrReuse(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil)
	fixture := insertSaleFixture(t, admin, 7500, "active")

	// First request → created (202-equivalent).
	first, reused, err := svc.createOrReuseInvoiceJob(context.Background(), InvoiceRef{Kind: "sale", ID: fixture.saleID}, TriggerManual)
	if err != nil || !first.Created || reused {
		t.Fatalf("first: %v created=%v reused=%v", err, first.Created, reused)
	}
	// Double-click while pending → conflict + poke pull-forward.
	second, reused2, err := svc.createOrReuseInvoiceJob(context.Background(), InvoiceRef{Kind: "sale", ID: fixture.saleID}, TriggerManual)
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if second.Created || second.Job == nil || second.Job.ID != first.Job.ID {
		t.Fatalf("second must reuse the pending job, got %+v", second.Job)
	}
	if !reused2 {
		t.Error("second must be a reuse")
	}
	job, _ := svc.getMessageJob(context.Background(), first.Job.ID)
	if job.Status != StatusPending {
		t.Fatalf("poke must keep it pending (due now), got %s", job.Status)
	}

	// Claim → processing; a third request returns the in-flight state.
	if _, err := svc.claimExactJob(context.Background(), first.Job.ID); err != nil {
		t.Fatalf("claim: %v", err)
	}
	third, _, err := svc.createOrReuseInvoiceJob(context.Background(), InvoiceRef{Kind: "sale", ID: fixture.saleID}, TriggerManual)
	if err != nil {
		t.Fatalf("third: %v", err)
	}
	if third.Created || third.Job == nil || third.Job.Status != StatusProcessing {
		t.Fatalf("third must return the in-flight processing state, got %+v", third.Job)
	}

	// After a terminal state, a later request creates a fresh intent.
	if _, _, err := svc.completeMessageJob(context.Background(), first.Job.ID, "cancel", nil, nil, nil); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	fourth, _, err := svc.createOrReuseInvoiceJob(context.Background(), InvoiceRef{Kind: "sale", ID: fixture.saleID}, TriggerManual)
	if err != nil {
		t.Fatalf("fourth: %v", err)
	}
	if !fourth.Created || fourth.Job.ID == first.Job.ID {
		t.Fatal("after terminal state a fresh intentional send must be created")
	}
}
