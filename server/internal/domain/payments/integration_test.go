// Copyright (c) 2026 developerasaad
// All rights reserved.

package payments

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

const ownerEmail = "owner.e2e@fusionone.test"

// istToday returns the business date's time.Time (Asia/Kolkata) — the
// DB's business_date authority. Date-guard tests must derive their dates
// from IST, not the sandbox UTC clock (which trails IST by 5.5 hours).
func istToday() time.Time {
	ist := time.FixedZone("IST", 5*3600+30*60)
	return time.Now().In(ist)
}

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

// fixtureAdmin connects the DB-admin credential for test-fixture setup and
// cleanup through the documented maintenance path.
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

func withMaintenance(ctx context.Context, pool *database.Pool, fn func(tx pgx.Tx) error) error {
	if pool == nil {
		return nil // no admin credential in this environment — the operation is skipped
	}
	return pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('fusionone.maintenance', 'on', true)`); err != nil {
			return err
		}
		return fn(tx)
	})
}

func userIDByEmail(t *testing.T, pool *database.Pool, email string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE email = $1`, email).Scan(&id); err != nil {
		t.Fatalf("load user %s: %v", email, err)
	}
	return id
}

func yearIDByStatus(t *testing.T, pool *database.Pool, status string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.financial_years WHERE status = $1`, status).Scan(&id); err != nil {
		t.Fatalf("year lookup %s: %v", status, err)
	}
	return id
}

func firstID(t *testing.T, pool *database.Pool, query string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(), query).Scan(&id); err != nil {
		t.Fatalf("lookup (%s): %v", query, err)
	}
	return id
}

func queryCount(t *testing.T, pool *database.Pool, query string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), query, args...).Scan(&n); err != nil {
		t.Fatalf("count (%s): %v", query, err)
	}
	return n
}

// imeiSeed makes every test PROCESS use a distinct IMEI range (the M9
// lesson: a run killed mid-flight leaves fixtures that would collide with
// a fresh process-local counter).
var imeiSeed = time.Now().UnixNano() % 10_000_000

var imeiCounter int64

func nextImei() string {
	n := atomic.AddInt64(&imeiCounter, 1)
	return fmt.Sprintf("99%07d%06d", imeiSeed, n)
}

func f64(v float64) *float64 { return &v }

func strPtr(v string) *string { return &v }

// wantRejected asserts the exact business-rule message (the reference
// contract: P0001 texts pass through verbatim).
func wantRejected(t *testing.T, err error, message string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected rejection %q, got success", message)
	}
	appErr := apperrors.As(err)
	if appErr == nil {
		t.Fatalf("expected an app error, got %v", err)
	}
	if appErr.Code != "PAYMENT_RULE_VIOLATION" {
		t.Fatalf("expected PAYMENT_RULE_VIOLATION, got %s (%s)", appErr.Code, appErr.Message)
	}
	if appErr.Message != message {
		t.Fatalf("message mismatch:\n want: %s\n  got: %s", message, appErr.Message)
	}
}

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error %s, got success", code)
	}
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != code {
		t.Fatalf("expected %s, got %v", code, err)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// receive_payment (the audit-payment-boundary.ts contract)
// ─────────────────────────────────────────────────────────────────────────────

// TestReceivePayment covers the full 0023 guard set and the happy path,
// against a fixture sale created through the maintenance path (no bill
// numbers consumed, no inventory effects — the payments domain is not the
// sales domain).
func TestReceivePayment(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("payment fixture cleanup requires the admin credential")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")
	upcomingFY := yearIDByStatus(t, pool, "upcoming")
	today := istToday().Format("2006-01-02")
	tomorrow := istToday().AddDate(0, 0, 1).Format("2006-01-02")
	bankID := firstID(t, pool, `SELECT id FROM public.bank_accounts WHERE is_cash ORDER BY created_at LIMIT 1`)
	partyID := firstID(t, pool, `SELECT id FROM public.parties ORDER BY name LIMIT 1`)

	// A fixture sale: total 1000, due 1000, active, in the open FY (via
	// the maintenance path — no sale counter consumed).
	newFixtureSale := func(t *testing.T) string {
		t.Helper()
		if admin == nil {
			t.Skip("the fixture sale requires the DB-admin maintenance path (admin credential unavailable in this environment)")
		}
		setupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		var saleID string
		err := withMaintenance(setupCtx, admin, func(tx pgx.Tx) error {
			return tx.QueryRow(setupCtx, `
                                INSERT INTO public.sales
                                       (bill_number, party_id, total, discount, trade_in_credit, final_total,
                                        paid, due, bank_account_id, date, financial_year_id, status)
                                VALUES ('SAL-GOPAY-TEST', $1, 1000, 0, 0, 1000, 0, 1000, $2, $3, $4, 'active')
                                RETURNING id`, partyID, bankID, today, openFY).Scan(&saleID)
		})
		if err != nil {
			t.Fatalf("fixture sale: %v", err)
		}
		t.Cleanup(func() {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
				if _, err := tx.Exec(cleanupCtx, `
                                        DELETE FROM public.message_jobs WHERE payment_in_id IN
                                          (SELECT id FROM public.payments_in WHERE sale_id = $1)`, saleID); err != nil {
					return err
				}
				if _, err := tx.Exec(cleanupCtx, `
                                        DELETE FROM public.account_transactions WHERE reference_type = 'payment_in'
                                          AND reference_id IN (SELECT id FROM public.payments_in WHERE sale_id = $1)`, saleID); err != nil {
					return err
				}
				if _, err := tx.Exec(cleanupCtx,
					`DELETE FROM public.payments_in WHERE sale_id = $1`, saleID); err != nil {
					return err
				}
				if _, err := tx.Exec(cleanupCtx, `DELETE FROM public.sales WHERE id = $1`, saleID); err != nil {
					return err
				}
				// Alert maintenance (0067): the paid fixture opened a receivable
				// alert; resolve it with its deleted source.
				_, err := tx.Exec(cleanupCtx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
					"overdue_receivable:"+saleID)
				return err
			}); err != nil {
				t.Errorf("fixture sale cleanup failed: %v", err)
			}
		})
		return saleID
	}

	pay := func(saleID string, amount *float64, date string) error {
		return service.Receive(ctx, ownerID, ReceiveInput{
			SaleID: saleID, Amount: amount, Date: date, BankAccountID: bankID,
		})
	}

	sideEffects := func(t *testing.T, saleID string) (payments, txs int) {
		t.Helper()
		payments = queryCount(t, pool, `SELECT count(*) FROM public.payments_in WHERE sale_id = $1`, saleID)
		txs = queryCount(t, pool, `
                        SELECT count(*) FROM public.account_transactions WHERE reference_type = 'payment_in'
                          AND reference_id IN (SELECT id FROM public.payments_in WHERE sale_id = $1)`, saleID)
		return
	}
	salePaidDue := func(t *testing.T, saleID string) (paid, due float64) {
		t.Helper()
		if err := pool.QueryRow(ctx,
			`SELECT paid, due FROM public.sales WHERE id = $1`, saleID).Scan(&paid, &due); err != nil {
			t.Fatal(err)
		}
		return
	}

	// ── A. NULL / zero / negative amounts — rejected, nothing written ─────
	for _, label := range []string{"zero", "negative"} {
		var amount *float64
		if label == "zero" {
			amount = f64(0)
		} else {
			amount = f64(-50)
		}
		sale := newFixtureSale(t)
		if err := pay(sale, amount, today); err == nil {
			t.Fatalf("%s amount must be rejected", label)
		} else {
			wantRejected(t, err, "Enter a payment amount greater than zero")
		}
		p, tx := sideEffects(t, sale)
		paid, due := salePaidDue(t, sale)
		if p != 0 || tx != 0 || paid != 0 || due != 1000 {
			t.Fatalf("%s amount left side effects: pay=%d tx=%d paid=%v due=%v", label, p, tx, paid, due)
		}
	}
	{
		sale := newFixtureSale(t)
		if err := pay(sale, nil, today); err == nil {
			t.Fatal("nil amount must be rejected")
		} else {
			wantRejected(t, err, "Enter a payment amount greater than zero")
		}
	}

	// ── B. Overpayment — the upper bound intact ────────────────────────────
	{
		sale := newFixtureSale(t)
		if err := pay(sale, f64(1001), today); err == nil {
			t.Fatal("overpay must be rejected")
		} else {
			wantRejected(t, err, "Cannot exceed due amount")
		}
		p, tx := sideEffects(t, sale)
		if p != 0 || tx != 0 {
			t.Fatalf("overpay left side effects: pay=%d tx=%d", p, tx)
		}
	}

	// ── C. Valid payment — the full write path ─────────────────────────────
	{
		sale := newFixtureSale(t)
		if err := pay(sale, f64(500), today); err != nil {
			t.Fatalf("valid payment: %v", err)
		}
		p, tx := sideEffects(t, sale)
		if p != 1 || tx != 1 {
			t.Fatalf("valid payment must write exactly one payment + one ledger row: %d/%d", p, tx)
		}
		var amount float64
		var payBank string
		var payMode *string
		var payDate, payFY string
		if err := pool.QueryRow(ctx, `
                        SELECT amount, bank_account_id, payment_mode_id, date::text, financial_year_id::text
                          FROM public.payments_in WHERE sale_id = $1`, sale).
			Scan(&amount, &payBank, &payMode, &payDate, &payFY); err != nil {
			t.Fatal(err)
		}
		if amount != 500 || payBank != bankID || payMode != nil || payDate != today || payFY != openFY {
			t.Fatalf("payment row: amount=%v bank=%s mode=%v date=%s fy=%s", amount, payBank, payMode, payDate, payFY)
		}
		var txType string
		var txAmount float64
		if err := pool.QueryRow(ctx, `
                        SELECT type, amount FROM public.account_transactions
                         WHERE reference_type = 'payment_in'
                           AND reference_id IN (SELECT id FROM public.payments_in WHERE sale_id = $1)`, sale).
			Scan(&txType, &txAmount); err != nil {
			t.Fatal(err)
		}
		if txType != "credit" || txAmount != 500 {
			t.Fatalf("ledger row: %s %v", txType, txAmount)
		}
		paid, due := salePaidDue(t, sale)
		if paid != 500 || due != 500 {
			t.Fatalf("sale split after payment: paid=%v due=%v", paid, due)
		}
		// The remaining due is collectible; then nothing more.
		if err := pay(sale, f64(500), today); err != nil {
			t.Fatalf("second payment: %v", err)
		}
		if err := pay(sale, f64(1), today); err == nil {
			t.Fatal("payment beyond due must be rejected")
		} else {
			wantRejected(t, err, "Cannot exceed due amount")
		}
	}

	// ── D. The date guard set ──────────────────────────────────────────────
	{
		sale := newFixtureSale(t)
		if err := pay(sale, f64(10), "2020-01-01"); err == nil {
			t.Fatal("no covering year must be rejected")
		} else {
			wantRejected(t, err, "No financial year covers the payment date 2020-01-01")
		}
		if err := pay(sale, f64(10), "2025-06-15"); err == nil {
			t.Fatal("closed-year date must be rejected")
		} else {
			wantRejected(t, err, "The payment date 2025-06-15 falls in a closed financial year — payments can only be recorded in the open year")
		}
		if err := pay(sale, f64(10), "2027-06-15"); err == nil {
			t.Fatal("upcoming-year date must be rejected")
		} else {
			wantRejected(t, err, "The payment date 2027-06-15 falls in a financial year that has not been opened yet")
		}
		if err := pay(sale, f64(10), tomorrow); err == nil {
			t.Fatal("future date must be rejected")
		} else {
			wantRejected(t, err, "Payment date cannot be in the future")
		}
		if err := pay(sale, f64(10), ""); err == nil {
			t.Fatal("missing date must be rejected")
		} else {
			wantRejected(t, err, "Payment date is required")
		}
		p, tx := sideEffects(t, sale)
		if p != 0 || tx != 0 {
			t.Fatalf("rejected dates left side effects: %d/%d", p, tx)
		}
	}

	// ── E. The invoice-date guard (payment before the sale date) ──────────
	{
		sale := newFixtureSale(t)
		// Move the fixture sale's date forward within the open year.
		if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx,
				`UPDATE public.sales SET date = (now() AT TIME ZONE 'Asia/Kolkata')::date + 2 WHERE id = $1`, sale)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if err := pay(sale, f64(10), today); err == nil {
			t.Fatal("payment before the invoice date must be rejected")
		} else {
			wantRejected(t, err, fmt.Sprintf("Payment date cannot be before the invoice date (%s)",
				istToday().AddDate(0, 0, 2).Format("2006-01-02")))
		}
	}

	// ── F. Cancelled sale + unknown sale ──────────────────────────────────
	{
		sale := newFixtureSale(t)
		if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE public.sales SET status = 'cancelled' WHERE id = $1`, sale)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if err := pay(sale, f64(10), today); err == nil {
			t.Fatal("cancelled sale must be rejected")
		} else {
			wantRejected(t, err, "This sale is cancelled — payments can no longer be received against it")
		}
		if err := pay("00000000-0000-4000-8000-000000000000", f64(10), today); err == nil {
			t.Fatal("unknown sale must be rejected")
		} else {
			wantRejected(t, err, "Sale not found")
		}
	}

	// ── G. Cross-year collection (the headline rule) ──────────────────────
	// The baseline's closed-FY sale SAL-2025-26-0004 (paid 15000, due
	// 17999) is collectible from the open year: the payment lands in the
	// open FY, the live due decreases, the closed bill stays put.
	oldSale := firstID(t, pool, `SELECT id FROM public.sales WHERE bill_number = 'SAL-2025-26-0004'`)
	var oldPaid, oldDue float64
	if err := pool.QueryRow(ctx,
		`SELECT paid, due FROM public.sales WHERE id = $1`, oldSale).Scan(&oldPaid, &oldDue); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(cleanupCtx, `
                                DELETE FROM public.message_jobs WHERE payment_in_id IN
                                  (SELECT id FROM public.payments_in WHERE sale_id = $1 AND date = $2)`, oldSale, today); err != nil {
				return err
			}
			if _, err := tx.Exec(cleanupCtx, `
                                DELETE FROM public.account_transactions WHERE reference_type = 'payment_in'
                                  AND reference_id IN (SELECT id FROM public.payments_in WHERE sale_id = $1 AND date = $2)`, oldSale, today); err != nil {
				return err
			}
			if _, err := tx.Exec(cleanupCtx, `
                                DELETE FROM public.payments_in WHERE sale_id = $1 AND date = $2`, oldSale, today); err != nil {
				return err
			}
			if _, err := tx.Exec(cleanupCtx, `
                                UPDATE public.sales SET paid = $2, due = $3 WHERE id = $1`, oldSale, oldPaid, oldDue); err != nil {
				return err
			}
			// Alert maintenance (0067): the reverted payment must restore the
			// receivable alert amount to the restored business state (the live
			// pay path maintains it; the cleanup must too).
			_, err := tx.Exec(cleanupCtx, `SELECT private.maintain_sale_alert($1)`, oldSale)
			return err
		}); err != nil {
			t.Errorf("cross-year revert failed: %v", err)
		}
	})
	if err := service.Receive(ctx, ownerID, ReceiveInput{
		SaleID: oldSale, Amount: f64(2000), Date: today, BankAccountID: bankID,
	}); err != nil {
		t.Fatalf("cross-year collection: %v", err)
	}
	var newPaid, newDue float64
	if err := pool.QueryRow(ctx,
		`SELECT paid, due FROM public.sales WHERE id = $1`, oldSale).Scan(&newPaid, &newDue); err != nil {
		t.Fatal(err)
	}
	if newPaid != oldPaid+2000 || newDue != oldDue-2000 {
		t.Fatalf("cross-year split: %v→%v %v→%v", oldPaid, newPaid, oldDue, newDue)
	}
	var payFY string
	if err := pool.QueryRow(ctx, `
                SELECT financial_year_id::text FROM public.payments_in
                 WHERE sale_id = $1 ORDER BY created_at DESC LIMIT 1`, oldSale).Scan(&payFY); err != nil {
		t.Fatal(err)
	}
	if payFY != openFY {
		t.Fatalf("cross-year payment must land in the OPEN year, got %s", payFY)
	}

	// ── H. Auto-receipt intent: armed iff the switch is on; only for
	// subsequent payments (this flow) ────────────────────────────────────
	{
		settingsCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := withMaintenance(settingsCtx, admin, func(tx pgx.Tx) error {
			_, err := tx.Exec(settingsCtx, `
                                INSERT INTO public.message_settings (auto_send_receipt_in, singleton)
                                VALUES (true, 1)
                                ON CONFLICT (singleton) DO UPDATE SET auto_send_receipt_in = true`)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
				_, err := tx.Exec(cleanupCtx, `DELETE FROM public.message_settings`)
				return err
			}); err != nil {
				t.Errorf("settings cleanup failed: %v", err)
			}
		})
		// The concurrently running messaging suite also resets
		// message_settings; when it clobbers the switch between the insert
		// and the payment, receive_payment correctly arms no receipt job.
		// Retry with the switch re-established and a fresh sale until the
		// observation lands (bounded attempts; a persistent failure is a
		// genuine defect).
		var n int
		for attempt := 1; attempt <= 6; attempt++ {
			if attempt > 1 {
				retryCtx, retryCancel := context.WithTimeout(context.Background(), 15*time.Second)
				if err := withMaintenance(retryCtx, admin, func(tx pgx.Tx) error {
					_, err := tx.Exec(retryCtx, `
                                                INSERT INTO public.message_settings (auto_send_receipt_in, singleton)
                                                VALUES (true, 1)
                                                ON CONFLICT (singleton) DO UPDATE SET auto_send_receipt_in = true`)
					return err
				}); err != nil {
					retryCancel()
					t.Fatal(err)
				}
				retryCancel()
				time.Sleep(500 * time.Millisecond)
			}
			sale := newFixtureSale(t)
			if err := pay(sale, f64(100), today); err != nil {
				t.Fatalf("pay with receipt intent: %v", err)
			}
			n = queryCount(t, admin, `
                                SELECT count(*) FROM public.message_jobs j
                                 JOIN public.payments_in pi ON pi.id = j.payment_in_id
                                 WHERE j.job_type = 'receipt' AND pi.sale_id = $1`, sale)
			if n == 1 {
				break
			}
		}
		if n != 1 {
			t.Fatalf("receive_payment must arm exactly one receipt job, got %d", n)
		}
	}

	_ = closedFY
	_ = upcomingFY
}

// ─────────────────────────────────────────────────────────────────────────────
// Registers and history (reads)
// ─────────────────────────────────────────────────────────────────────────────

func TestRegistersAndHistory(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")

	// The register: FY-scoped, both directions, with embeds.
	regIn, err := service.RegisterPage(ctx, "in", openFY, "", 1000, "")
	if err != nil {
		t.Fatalf("register in: %v", err)
	}
	regOut, err := service.RegisterPage(ctx, "out", openFY, "", 1000, "")
	if err != nil {
		t.Fatalf("register out: %v", err)
	}
	if len(regIn.Items) == 0 || len(regOut.Items) == 0 {
		t.Fatalf("the open year has seeded payments both ways: in=%d out=%d",
			len(regIn.Items), len(regOut.Items))
	}
	for _, it := range regIn.Items {
		r, ok := it.(PaymentInRow)
		if !ok {
			t.Fatalf("money-in page must carry PaymentInRow values: %T", it)
		}
		if r.Sale == nil || r.Sale.BillNumber == "" {
			t.Fatalf("money-in row must embed its sale bill number: %+v", r)
		}
		if r.BankAccount == nil || r.BankAccount.Name == nil {
			t.Fatalf("money-in row must embed its bank account: %+v", r)
		}
	}
	for _, it := range regOut.Items {
		r, ok := it.(PaymentOutRow)
		if !ok {
			t.Fatalf("money-out page must carry PaymentOutRow values: %T", it)
		}
		if r.Purchase == nil || r.Purchase.BillNumber == "" {
			t.Fatalf("money-out row must embed its purchase bill number: %+v", r)
		}
	}
	// Newest-first ordering.
	for i := 1; i < len(regIn.Items); i++ {
		if regIn.Items[i].(PaymentInRow).Date > regIn.Items[i-1].(PaymentInRow).Date {
			t.Fatal("money-in must be newest-date-first")
		}
	}
	// Invalid fy (the typed validation envelope).
	if _, err := service.RegisterPage(ctx, "in", "zzz", "", 1000, ""); err == nil {
		t.Fatal("invalid fy must be rejected")
	} else {
		wantCode(t, err, "FY_INVALID")
	}
	// Invalid direction.
	if _, err := service.RegisterPage(ctx, "sideways", openFY, "", 1000, ""); err == nil {
		t.Fatal("invalid direction must be rejected")
	}

	// The closed year carries the seeded cross-FY payments.
	regC, err := service.RegisterPage(ctx, "in", closedFY, "", 1000, "")
	if err != nil {
		t.Fatalf("closed register: %v", err)
	}
	if len(regC.Items) == 0 {
		t.Fatal("the closed year must list its seeded payments-in")
	}

	// Invoice history: the baseline closed-FY sale SAL-2025-26-0004 (paid
	// 15000 at creation + our collection runs may add — oldest-first
	// ordering and embeds are the contract).
	saleID := firstID(t, pool, `SELECT id FROM public.sales WHERE bill_number = 'SAL-2025-26-0004'`)
	history, err := service.SaleHistory(ctx, saleID)
	if err != nil {
		t.Fatalf("sale history: %v", err)
	}
	if len(history) == 0 {
		t.Fatal("the sale must have payment history")
	}
	for i := 1; i < len(history); i++ {
		if history[i].Date < history[i-1].Date {
			t.Fatal("history must be oldest-first")
		}
	}
	for _, h := range history {
		if h.BankAccount == nil {
			t.Fatalf("history row must embed the bank account: %+v", h)
		}
	}
	// Unknown-but-valid ids return an empty history (the PostgREST-shaped
	// contract the dialog relies on); malformed ids are rejected.
	if rows, err := service.SaleHistory(ctx, "00000000-0000-4000-8000-000000000000"); err != nil || len(rows) != 0 {
		t.Fatalf("unknown sale history must be an empty list: %v %d", err, len(rows))
	}
	if _, err := service.SaleHistory(ctx, "not-a-uuid"); err == nil {
		t.Fatal("malformed sale history id must be rejected")
	} else {
		wantCode(t, err, "API_REQUEST_INVALID")
	}

	// Purchase history: PUR-2025-26-0003 (paid 30000 at creation).
	purchaseID := firstID(t, pool, `SELECT id FROM public.purchases WHERE bill_number = 'PUR-2025-26-0003'`)
	phistory, err := service.PurchaseHistory(ctx, purchaseID)
	if err != nil {
		t.Fatalf("purchase history: %v", err)
	}
	if len(phistory) == 0 {
		t.Fatal("the purchase must have payment history")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Bank accounts + payment modes CRUD
// ─────────────────────────────────────────────────────────────────────────────

func TestAccountsCRUD(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("accounts fixture cleanup requires the admin credential")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)

	// List: cash accounts first.
	accounts, err := service.ListBankAccounts(ctx)
	if err != nil {
		t.Fatalf("list accounts: %v", err)
	}
	if len(accounts) < 2 {
		t.Fatalf("expected the seeded accounts, got %d", len(accounts))
	}
	if !accounts[0].IsCash {
		t.Fatal("the first account must be the cash account")
	}

	// Create + rename + list modes.
	created, err := service.CreateBankAccount(ctx, ownerID, CreateBankAccountInput{Name: "  GoTest Bank  "})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(cleanupCtx,
				`DELETE FROM public.payment_modes WHERE bank_account_id = $1`, created.ID); err != nil {
				return err
			}
			_, err := tx.Exec(cleanupCtx, `DELETE FROM public.bank_accounts WHERE id = $1`, created.ID)
			return err
		})
	})
	if created.Name != "GoTest Bank" || created.IsCash {
		t.Fatalf("created account: %+v", created)
	}

	renamed, err := service.RenameBankAccount(ctx, ownerID, created.ID, "GoTest Bank II")
	if err != nil {
		t.Fatalf("rename account: %v", err)
	}
	if renamed.Name != "GoTest Bank II" {
		t.Fatalf("renamed account: %+v", renamed)
	}
	if _, err := service.RenameBankAccount(ctx, ownerID, created.ID, "  "); err == nil {
		t.Fatal("empty rename must be rejected")
	} else {
		wantCode(t, err, "API_REQUEST_INVALID")
	}
	if _, err := service.RenameBankAccount(ctx, ownerID, "00000000-0000-4000-8000-000000000000", "X"); err == nil {
		t.Fatal("unknown account rename must 404")
	} else {
		wantCode(t, err, "BANK_ACCOUNT_NOT_FOUND")
	}

	mode, err := service.CreatePaymentMode(ctx, ownerID, CreatePaymentModeInput{
		BankAccountID: created.ID, Name: "  GoTest UPI  ",
	})
	if err != nil {
		t.Fatalf("create mode: %v", err)
	}
	if mode.Name != "GoTest UPI" || mode.BankAccountID != created.ID {
		t.Fatalf("created mode: %+v", mode)
	}
	modes, err := service.ListPaymentModes(ctx)
	if err != nil {
		t.Fatalf("list modes: %v", err)
	}
	found := false
	for _, m := range modes {
		if m.ID == mode.ID {
			found = true
		}
	}
	if !found {
		t.Fatal("the created mode must be listed")
	}

	// Delete: a fresh unreferenced mode goes; a referenced mode is blocked
	// by the FK with the friendly error.
	if err := service.DeletePaymentMode(ctx, ownerID, mode.ID); err != nil {
		t.Fatalf("delete fresh mode: %v", err)
	}
	// A referenced mode (any mode used by a seeded payment) — the FK
	// blocks its deletion with the friendly error.
	seededMode := firstID(t, pool, `
                SELECT payment_mode_id FROM public.payments_in WHERE payment_mode_id IS NOT NULL LIMIT 1`)
	if err := service.DeletePaymentMode(ctx, ownerID, seededMode); err == nil {
		t.Fatal("referenced mode deletion must be blocked")
	} else {
		wantCode(t, err, "PAYMENT_MODE_IN_USE")
	}
	if err := service.DeletePaymentMode(ctx, ownerID, "00000000-0000-4000-8000-000000000000"); err == nil {
		t.Fatal("unknown mode deletion must 404")
	} else {
		wantCode(t, err, "PAYMENT_MODE_NOT_FOUND")
	}

	// Validation: empty names, invalid ids.
	if _, err := service.CreateBankAccount(ctx, ownerID, CreateBankAccountInput{Name: " "}); err == nil {
		t.Fatal("empty account name must be rejected")
	}
	if _, err := service.CreatePaymentMode(ctx, ownerID, CreatePaymentModeInput{BankAccountID: "zzz", Name: "X"}); err == nil {
		t.Fatal("invalid bank id must be rejected")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// add_funds / transfer_funds (the 0023 ports)
// ─────────────────────────────────────────────────────────────────────────────

func TestFundsAndTransfers(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("funds fixture cleanup requires the admin credential")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")
	upcomingFY := yearIDByStatus(t, pool, "upcoming")
	today := istToday().Format("2006-01-02")
	cashID := firstID(t, pool, `SELECT id FROM public.bank_accounts WHERE is_cash ORDER BY created_at LIMIT 1`)
	hdfcID := firstID(t, pool, `SELECT id FROM public.bank_accounts WHERE NOT is_cash ORDER BY created_at LIMIT 1`)

	// Fixture cleanup: every fund entry + transfer + their ledger rows
	// created by this test (identified by the distinctive note).
	const note = "GO-M10-FUNDS-TEST"
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(cleanupCtx, `
                                DELETE FROM public.account_transactions WHERE notes = $1 OR reference_id IN
                                  (SELECT id FROM public.account_transfers WHERE notes = $1) OR reference_id IN
                                  (SELECT id FROM public.account_fund_entries WHERE notes = $1)`, note); err != nil {
				return err
			}
			if _, err := tx.Exec(cleanupCtx,
				`DELETE FROM public.account_transfers WHERE notes = $1`, note); err != nil {
				return err
			}
			_, err := tx.Exec(cleanupCtx, `DELETE FROM public.account_fund_entries WHERE notes = $1`, note)
			return err
		}); err != nil {
			t.Errorf("funds cleanup failed: %v", err)
		}
	})

	// ── A. add_funds: the guard set ────────────────────────────────────────
	fund := func(amount *float64, date, fy string) error {
		_, err := service.AddFunds(ctx, ownerID, AddFundsInput{
			BankAccountID: hdfcID, Amount: amount, Date: date,
			Notes: strPtr(note), FinancialYearID: fy,
		})
		return err
	}
	if err := fund(f64(1000), today, "00000000-0000-4000-8000-000000000000"); err == nil {
		t.Fatal("unknown FY must 404")
	} else {
		wantCode(t, err, "FINANCIAL_YEAR_NOT_FOUND")
	}
	if err := fund(f64(1000), today, closedFY); err == nil {
		t.Fatal("closed FY must be rejected")
	} else {
		wantRejected(t, err, "Cannot operate on a closed financial year")
	}
	if err := fund(f64(1000), today, upcomingFY); err == nil {
		t.Fatal("upcoming FY must be rejected")
	} else {
		wantRejected(t, err, "This financial year has not been opened yet")
	}
	if err := fund(f64(1000), "2025-06-15", openFY); err == nil {
		t.Fatal("out-of-FY date must be rejected")
	} else {
		wantRejected(t, err, "Date must be within financial year range (2026-04-01 to 2027-03-31)")
	}
	if err := fund(f64(0), today, openFY); err == nil {
		t.Fatal("zero amount must be rejected")
	} else {
		wantRejected(t, err, "Enter a payment amount greater than zero")
	}
	if _, err := service.AddFunds(ctx, ownerID, AddFundsInput{
		BankAccountID: "00000000-0000-4000-8000-000000000000", Amount: f64(10),
		Date: today, FinancialYearID: openFY,
	}); err == nil {
		t.Fatal("unknown bank must be rejected")
	} else {
		wantRejected(t, err, "Bank account not found")
	}

	// ── B. add_funds happy path ────────────────────────────────────────────
	fundID, err := service.AddFunds(ctx, ownerID, AddFundsInput{
		BankAccountID: hdfcID, Amount: f64(50000), Date: today,
		Notes: strPtr("  " + note + "  "), FinancialYearID: openFY,
	})
	if err != nil {
		t.Fatalf("add funds: %v", err)
	}
	if fundID == "" {
		t.Fatal("add funds must return the fund id")
	}
	var fundAmount float64
	var fundNotes *string
	if err := pool.QueryRow(ctx, `
                SELECT amount, notes FROM public.account_fund_entries WHERE id = $1`, fundID).
		Scan(&fundAmount, &fundNotes); err != nil {
		t.Fatal(err)
	}
	if fundAmount != 50000 || fundNotes == nil || *fundNotes != note {
		t.Fatalf("fund entry: amount=%v notes=%v (must be trimmed)", fundAmount, fundNotes)
	}
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.account_transactions
                 WHERE reference_type = 'add_funds' AND reference_id = $1`, fundID); n != 1 {
		t.Fatalf("add_funds must write exactly one ledger row, got %d", n)
	}
	var txType string
	var txNotes *string
	if err := pool.QueryRow(ctx, `
                SELECT type, notes FROM public.account_transactions
                 WHERE reference_type = 'add_funds' AND reference_id = $1`, fundID).
		Scan(&txType, &txNotes); err != nil {
		t.Fatal(err)
	}
	if txType != "credit" || txNotes == nil || *txNotes != note {
		t.Fatalf("fund ledger row: %s %v", txType, txNotes)
	}

	// ── C. transfer_funds: the guard set ──────────────────────────────────
	transfer := func(from, to string, amount *float64, date, fy string) error {
		_, err := service.TransferFunds(ctx, ownerID, TransferFundsInput{
			FromBankAccountID: from, ToBankAccountID: to, Amount: amount, Date: date,
			Notes: strPtr(note), FinancialYearID: fy,
		})
		return err
	}
	if err := transfer(hdfcID, hdfcID, f64(10), today, openFY); err == nil {
		t.Fatal("same-account transfer must be rejected")
	} else {
		wantRejected(t, err, "Source and destination accounts must be different")
	}
	if err := transfer(hdfcID, cashID, f64(10), today, closedFY); err == nil {
		t.Fatal("closed FY transfer must be rejected")
	} else {
		wantRejected(t, err, "Cannot operate on a closed financial year")
	}
	if err := transfer(hdfcID, "00000000-0000-4000-8000-000000000000", f64(10), today, openFY); err == nil {
		t.Fatal("unknown destination must be rejected")
	} else {
		wantRejected(t, err, "One or both bank accounts not found")
	}
	if err := transfer(hdfcID, cashID, f64(0), today, openFY); err == nil {
		t.Fatal("zero transfer must be rejected")
	} else {
		wantRejected(t, err, "Enter a payment amount greater than zero")
	}

	// ── D. Insufficient balance (the money_text message) ──────────────────
	// Source balance after the 50000 fund: check the live fold.
	var balance float64
	if err := pool.QueryRow(ctx, `
                SELECT COALESCE(sum(CASE WHEN type = 'credit' THEN amount ELSE -amount END), 0)
                  FROM public.account_transactions
                 WHERE bank_account_id = $1 AND financial_year_id = $2`, hdfcID, openFY).Scan(&balance); err != nil {
		t.Fatal(err)
	}
	if err := transfer(hdfcID, cashID, f64(balance+1), today, openFY); err == nil {
		t.Fatal("over-balance transfer must be rejected")
	} else {
		// The exact message needs money_text's rendering of the balance.
		var want string
		if err := pool.QueryRow(ctx, `SELECT public.money_text($1)`, balance).Scan(&want); err != nil {
			t.Fatal(err)
		}
		wantRejected(t, err, fmt.Sprintf("Insufficient balance. Source account has %s Rs. available.", want))
	}

	// ── E. transfer happy path: paired ledger rows with a group id ───────
	transferID, err := service.TransferFunds(ctx, ownerID, TransferFundsInput{
		FromBankAccountID: hdfcID, ToBankAccountID: cashID, Amount: f64(7000),
		Date: today, Notes: strPtr(note), FinancialYearID: openFY,
	})
	if err != nil {
		t.Fatalf("transfer: %v", err)
	}
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.account_transactions
                 WHERE reference_type = 'transfer' AND reference_id = $1`, transferID); n != 2 {
		t.Fatalf("transfer must write exactly two ledger rows, got %d", n)
	}
	rows, err := pool.Query(ctx, `
                SELECT bank_account_id, type, amount, transfer_group_id IS NOT NULL
                  FROM public.account_transactions
                 WHERE reference_type = 'transfer' AND reference_id = $1
                 ORDER BY type`, transferID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	groupSet := map[string]bool{}
	for rows.Next() {
		var accountID, txType string
		var amount float64
		var grouped bool
		if err := rows.Scan(&accountID, &txType, &amount, &grouped); err != nil {
			t.Fatal(err)
		}
		if amount != 7000 || !grouped {
			t.Fatalf("transfer ledger row: %s %v grouped=%v", txType, amount, grouped)
		}
		switch txType {
		case "debit":
			if accountID != hdfcID {
				t.Fatal("the debit must hit the source account")
			}
		case "credit":
			if accountID != cashID {
				t.Fatal("the credit must hit the destination account")
			}
		}
		groupSet[txType] = true
	}
	if !groupSet["debit"] || !groupSet["credit"] {
		t.Fatal("the transfer pair must be one debit + one credit")
	}
	// The account_transfers row itself.
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.account_transfers WHERE id = $1`, transferID); n != 1 {
		t.Fatalf("transfer row missing: %d", n)
	}

	// ── F. Ledger reads ────────────────────────────────────────────────────
	summaryRes, err := service.ListAccountBalances(ctx, openFY)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	summary := summaryRes.Summary
	if summaryRes.FY.ID != openFY {
		t.Fatalf("summary must echo its FY context: %+v", summaryRes.FY)
	}
	if _, err := service.ListAccountBalances(ctx, "zzz"); err == nil {
		t.Fatal("invalid fy must be rejected")
	}
	// Every account appears with its FY balance, and each balance matches
	// the independent per-account oracle fold.
	if n := queryCount(t, pool, `SELECT count(*) FROM public.bank_accounts`); len(summary) != n {
		t.Fatalf("summary must include every account: %d rows vs %d accounts", len(summary), n)
	}
	for _, row := range summary {
		var oracle float64
		if err := pool.QueryRow(ctx, `
                        SELECT COALESCE(sum(CASE WHEN type = 'credit' THEN amount ELSE -amount END), 0)
                          FROM public.account_transactions
                         WHERE bank_account_id = $1 AND financial_year_id = $2`,
			row.BankAccountID, openFY).Scan(&oracle); err != nil {
			t.Fatal(err)
		}
		if row.Balance != oracle {
			t.Fatalf("account %s: summary balance %v != oracle %v", row.BankAccountID, row.Balance, oracle)
		}
	}
	historyPage, err := service.AccountHistoryPage(ctx, hdfcID, openFY, 1000, "")
	if err != nil {
		t.Fatalf("history: %v", err)
	}
	history := historyPage.Items
	if len(history) < 3 {
		t.Fatalf("the account history must include this test's rows: %d", len(history))
	}
	// Newest-first ordering.
	for i := 1; i < len(history); i++ {
		if history[i].Date > history[i-1].Date {
			t.Fatal("history must be newest-date-first")
		}
	}
	// The history includes the reference vocabulary of this test's writes.
	kinds := map[string]bool{}
	for _, h := range history {
		kinds[h.ReferenceType] = true
	}
	if !kinds["add_funds"] || !kinds["transfer"] {
		t.Fatalf("history must include add_funds and transfer rows: %v", kinds)
	}
	if _, err := service.AccountHistoryPage(ctx, "zzz", openFY, 1000, ""); err == nil {
		t.Fatal("invalid account must be rejected")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Payment action context (P4 — Phase 2b)
// ─────────────────────────────────────────────────────────────────────────────

// TestPaymentContext pins the authoritative payment-action context: the
// eligibility reasons, the amount bound, and the admissible date window —
// which must be EXACTLY the Receive mutation's own admissible set (parity
// proven by driving the mutation to the window's edges), the banking
// pickers riding the same response, and the family-correct 404s.
func TestPaymentContext(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("BLOCKED: payment context fixture setup requires the DB-admin credential (admin DSN unavailable in this environment)")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")
	today := istToday().Format("2006-01-02")
	bankID := firstID(t, pool, `SELECT id FROM public.bank_accounts WHERE is_cash ORDER BY created_at LIMIT 1`)
	partyID := firstID(t, pool, `SELECT id FROM public.parties ORDER BY name LIMIT 1`)
	var cashName string
	if err := pool.QueryRow(ctx,
		`SELECT name FROM public.bank_accounts WHERE is_cash ORDER BY created_at LIMIT 1`).Scan(&cashName); err != nil {
		t.Fatal(err)
	}

	var openStart, openEnd string
	if err := pool.QueryRow(ctx,
		`SELECT start_date::text, end_date::text FROM public.financial_years WHERE status='open'`).
		Scan(&openStart, &openEnd); err != nil {
		t.Fatal(err)
	}
	var businessDate string
	if err := pool.QueryRow(ctx, `SELECT private.business_date()::text`).Scan(&businessDate); err != nil {
		t.Fatal(err)
	}

	// Fixture sale/purchase rows via the maintenance path (no counters,
	// no inventory effects). Sales carry both total and final_total.
	fixtureInvoice := func(t *testing.T, table, billNumber string, paid, due float64, date, status string) string {
		t.Helper()
		setupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		var id string
		columns := `(bill_number, party_id, total, paid, due, bank_account_id, date, financial_year_id, status)`
		if table == "sales" {
			columns = `(bill_number, party_id, total, final_total, paid, due, bank_account_id, date, financial_year_id, status)`
		}
		err := withMaintenance(setupCtx, admin, func(tx pgx.Tx) error {
			if table == "sales" {
				return tx.QueryRow(setupCtx, `
                                        INSERT INTO public.sales`+columns+`
                                        VALUES ($1, $2, 1000, 1000, $3, $4, $5, $6, $7, $8) RETURNING id`,
					billNumber, partyID, paid, due, bankID, date, openFY, status).Scan(&id)
			}
			return tx.QueryRow(setupCtx, `
                                INSERT INTO public.purchases`+columns+`
                                VALUES ($1, $2, 1000, $3, $4, $5, $6, $7, $8) RETURNING id`,
				billNumber, partyID, paid, due, bankID, date, openFY, status).Scan(&id)
		})
		if err != nil {
			t.Fatalf("fixture %s: %v", table, err)
		}
		t.Cleanup(func() {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
				if table == "sales" {
					// The parity subtest records real payments — remove
					// their auto-receipt intents, ledger rows, and payment
					// rows before the sale itself (FK order).
					if _, err := tx.Exec(cleanupCtx, `
                                                DELETE FROM public.message_jobs WHERE payment_in_id IN
                                                  (SELECT id FROM public.payments_in WHERE sale_id = $1)`, id); err != nil {
						return err
					}
					if _, err := tx.Exec(cleanupCtx, `
                                                DELETE FROM public.account_transactions WHERE reference_type = 'payment_in'
                                                  AND reference_id IN (SELECT id FROM public.payments_in WHERE sale_id = $1)`, id); err != nil {
						return err
					}
					if _, err := tx.Exec(cleanupCtx,
						`DELETE FROM public.payments_in WHERE sale_id = $1`, id); err != nil {
						return err
					}
				}
				_, err := tx.Exec(cleanupCtx, `DELETE FROM public.`+table+` WHERE id = $1`, id)
				return err
			}); err != nil {
				t.Errorf("fixture %s cleanup failed: %v", table, err)
			}
		})
		return id
	}

	t.Run("active sale with due — allowed, window = the mutation's own edges", func(t *testing.T) {
		saleID := fixtureInvoice(t, "sales", "SAL-GOPCTX-1", 0, 1000, today, "active")
		c, err := service.PaymentContext(ctx, "sale", saleID)
		if err != nil {
			t.Fatal(err)
		}
		if !c.Allowed || c.Reason != "" {
			t.Fatalf("want allowed, got allowed=%v reason=%q", c.Allowed, c.Reason)
		}
		if c.MaximumAmount != 1000 || c.Paid != 0 || c.Due != 1000 || c.Status != "active" {
			t.Fatalf("amounts: %+v", c)
		}
		if c.OpenYear == nil || c.OpenYear.ID != openFY {
			t.Fatalf("open year: %+v", c.OpenYear)
		}
		// The window is exactly [max(bill date, open start), min(open end, business date)].
		wantMin, wantMax := today, businessDate
		if openStart > wantMin {
			wantMin = openStart
		}
		if openEnd < wantMax {
			wantMax = openEnd
		}
		if c.MinimumDate == nil || *c.MinimumDate != wantMin || c.MaximumDate == nil || *c.MaximumDate != wantMax {
			t.Fatalf("window: min=%v max=%v want [%s, %s]", c.MinimumDate, c.MaximumDate, wantMin, wantMax)
		}
		// Banking pickers ride the response.
		if len(c.Accounts) == 0 || c.Accounts[0].Name != cashName || !c.Accounts[0].IsCash {
			t.Fatalf("accounts: %+v", c.Accounts)
		}
		// PARITY: the mutation accepts both window edges and the
		// maximum amount…
		for _, edge := range []string{*c.MinimumDate, *c.MaximumDate} {
			if err := service.Receive(ctx, ownerID, ReceiveInput{
				SaleID: saleID, Amount: f64(100), Date: edge, BankAccountID: bankID,
			}); err != nil {
				t.Fatalf("mutation must accept the window edge %s: %v", edge, err)
			}
		}
		if err := service.Receive(ctx, ownerID, ReceiveInput{
			SaleID: saleID, Amount: f64(801), Date: today, BankAccountID: bankID,
		}); err == nil {
			t.Fatal("mutation must reject an amount over the context maximum (due is now 800)")
		} else {
			wantRejected(t, err, "Cannot exceed due amount")
		}
	})

	t.Run("closed-year bill — cross-year collection window starts at the open year", func(t *testing.T) {
		// A bill dated inside the CLOSED year with due remaining.
		closedDate := closedFYBillDate(t, pool, closedFY)
		saleID := fixtureInvoice(t, "sales", "SAL-GOPCTX-2", 0, 1000, closedDate, "active")
		c, err := service.PaymentContext(ctx, "sale", saleID)
		if err != nil {
			t.Fatal(err)
		}
		if !c.Allowed {
			t.Fatalf("a closed-year bill must stay collectible: %q", c.Reason)
		}
		if c.MinimumDate == nil || *c.MinimumDate != openStart {
			t.Fatalf("window min must be the open-year start for cross-year collection: %v", c.MinimumDate)
		}
		// PARITY: the mutation rejects a payment dated inside the closed
		// year (the bill's own date) — the context's window excludes it.
		if err := service.Receive(ctx, ownerID, ReceiveInput{
			SaleID: saleID, Amount: f64(100), Date: closedDate, BankAccountID: bankID,
		}); err == nil {
			t.Fatal("mutation must reject a payment dated inside the closed year")
		}
	})

	t.Run("paid in full", func(t *testing.T) {
		saleID := fixtureInvoice(t, "sales", "SAL-GOPCTX-3", 1000, 0, today, "active")
		c, err := service.PaymentContext(ctx, "sale", saleID)
		if err != nil {
			t.Fatal(err)
		}
		if c.Allowed || c.Reason != "paid_in_full" {
			t.Fatalf("want paid_in_full, got allowed=%v reason=%q", c.Allowed, c.Reason)
		}
		if c.MaximumAmount != 0 {
			t.Fatalf("maximum amount must be 0: %v", c.MaximumAmount)
		}
	})

	t.Run("cancelled sale", func(t *testing.T) {
		saleID := fixtureInvoice(t, "sales", "SAL-GOPCTX-4", 0, 1000, today, "cancelled")
		c, err := service.PaymentContext(ctx, "sale", saleID)
		if err != nil {
			t.Fatal(err)
		}
		if c.Allowed || c.Reason != "cancelled" {
			t.Fatalf("want cancelled, got allowed=%v reason=%q", c.Allowed, c.Reason)
		}
	})

	t.Run("purchase variant — the purchases.total shape", func(t *testing.T) {
		purchaseID := fixtureInvoice(t, "purchases", "PUR-GOPCTX-1", 400, 600, today, "active")
		c, err := service.PaymentContext(ctx, "purchase", purchaseID)
		if err != nil {
			t.Fatal(err)
		}
		if !c.Allowed || c.Total != 1000 || c.Paid != 400 || c.Due != 600 || c.MaximumAmount != 600 {
			t.Fatalf("purchase context: %+v", c)
		}
	})

	t.Run("errors", func(t *testing.T) {
		if _, err := service.PaymentContext(ctx, "sale", "00000000-0000-4000-8000-0000000000ff"); err == nil {
			t.Fatal("unknown sale must 404")
		} else {
			wantCode(t, err, "SALE_NOT_FOUND")
		}
		if _, err := service.PaymentContext(ctx, "purchase", "00000000-0000-4000-8000-0000000000ff"); err == nil {
			t.Fatal("unknown purchase must 404")
		} else {
			wantCode(t, err, "PURCHASE_NOT_FOUND")
		}
		if _, err := service.PaymentContext(ctx, "sale", "zzz"); err == nil {
			t.Fatal("invalid id must be rejected")
		} else {
			wantCode(t, err, "API_REQUEST_INVALID")
		}
		if _, err := service.PaymentContext(ctx, "refund", "00000000-0000-4000-8000-0000000000ff"); err == nil {
			t.Fatal("invalid type must be rejected")
		} else {
			wantCode(t, err, "API_REQUEST_INVALID")
		}
	})
}

// closedFYBillDate returns a date inside the closed year that is BEFORE the
// open year's start (the cross-year-collection shape).
func closedFYBillDate(t *testing.T, pool *database.Pool, closedFY string) string {
	t.Helper()
	var start string
	if err := pool.QueryRow(context.Background(),
		`SELECT start_date::text FROM public.financial_years WHERE id = $1`, closedFY).Scan(&start); err != nil {
		t.Fatal(err)
	}
	return start
}

// ─────────────────────────────────────────────────────────────────────────────
// Account balances summary (P3 — the server-owned fold)
// ─────────────────────────────────────────────────────────────────────────────

// TestAccountBalancesSummary pins the authoritative server-side balance read:
// one set-based query covering every account, folding every ledger row kind
// the system supports (opening_balance, payment_in, payment_out, transfer,
// sale_cancelled, add_funds) with positive/zero/negative results, each
// cross-checked against an independent per-account oracle.
func TestAccountBalancesSummary(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("balance fixture cleanup requires the admin credential")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	openFY := yearIDByStatus(t, pool, "open")
	today := istToday().Format("2006-01-02")

	// Two dedicated accounts: one with the full row-kind matrix, one with
	// zero activity. Created under maintenance so cleanup can remove them.
	var accountA, accountZero string
	if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx,
			`INSERT INTO public.bank_accounts (name, is_cash) VALUES ('GO-P3-BAL-A', false) RETURNING id`,
		).Scan(&accountA); err != nil {
			return err
		}
		return tx.QueryRow(ctx,
			`INSERT INTO public.bank_accounts (name, is_cash) VALUES ('GO-P3-BAL-ZERO', false) RETURNING id`,
		).Scan(&accountZero)
	}); err != nil {
		t.Fatalf("fixture accounts: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(cleanupCtx,
				`DELETE FROM public.account_transactions WHERE bank_account_id IN ($1, $2)`,
				accountA, accountZero); err != nil {
				return err
			}
			_, err := tx.Exec(cleanupCtx,
				`DELETE FROM public.bank_accounts WHERE id IN ($1, $2)`, accountA, accountZero)
			return err
		}); err != nil {
			t.Errorf("balance fixture cleanup failed: %v", err)
		}
	})

	// The full row-kind matrix on account A:
	//   opening_balance +10000 · payment_in +2500 · payment_out −14000
	//   transfer −300 (grouped debit) · sale_cancelled +800
	// expected balance = −1000 (the NEGATIVE case).
	ledger := []struct {
		typ    string
		amount float64
	}{
		{"opening_balance", 10000},
		{"payment_in", 2500},
		{"payment_out", 14000},
		{"transfer", 300},
		{"sale_cancelled", 800},
	}
	if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		for _, l := range ledger {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.account_transactions
                                       (bank_account_id, payment_mode_id, type, amount, date,
                                        reference_type, reference_id, financial_year_id, notes)
                                VALUES ($1, NULL, $2, $3, $4, $5, gen_random_uuid(), $6, 'GO-P3-BAL-TEST')`,
				accountA, creditOrDebit(l.typ), l.amount, today, l.typ, openFY); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("fixture ledger: %v", err)
	}

	summaryRes, err := service.ListAccountBalances(ctx, openFY)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	summary := summaryRes.Summary
	byID := map[string]float64{}
	for _, row := range summary {
		byID[row.BankAccountID] = row.Balance
	}
	// Every account is present (the zero-activity account included).
	if n := queryCount(t, pool, `SELECT count(*) FROM public.bank_accounts`); len(summary) != n {
		t.Fatalf("summary must include every account: %d rows vs %d accounts", len(summary), n)
	}
	if got := byID[accountA]; got != -1000 {
		t.Fatalf("account A balance: got %v, want -1000 (opening+payment_in−payment_out−transfer+sale_cancelled)", got)
	}
	if got := byID[accountZero]; got != 0 {
		t.Fatalf("zero-activity account balance: got %v, want 0", got)
	}
	// Independent per-account oracle over the whole summary.
	for _, row := range summary {
		var oracle float64
		if err := pool.QueryRow(ctx, `
                        SELECT COALESCE(sum(CASE WHEN type = 'credit' THEN amount ELSE -amount END), 0)
                          FROM public.account_transactions
                         WHERE bank_account_id = $1 AND financial_year_id = $2`,
			row.BankAccountID, openFY).Scan(&oracle); err != nil {
			t.Fatal(err)
		}
		if row.Balance != oracle {
			t.Fatalf("account %s: summary %v != oracle %v", row.BankAccountID, row.Balance, oracle)
		}
	}
	// Guard: invalid FY rejected.
	if _, err := service.ListAccountBalances(ctx, "not-a-uuid"); err == nil {
		t.Fatal("invalid fy must be rejected")
	} else {
		// The canonical resolver's precise validation code (FY_INVALID, 400)
		// replaced the generic request-invalid shape.
		wantCode(t, err, "FY_INVALID")
	}
}

// creditOrDebit maps the fixture row kind to its ledger direction: credits
// add (opening_balance, payment_in, sale_cancelled), debits subtract
// (payment_out, transfer-out).
func creditOrDebit(referenceType string) string {
	switch referenceType {
	case "payment_out", "transfer":
		return "debit"
	default:
		return "credit"
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Permission gates (the second challenge — a stripped role cannot write)
// ─────────────────────────────────────────────────────────────────────────────

func TestPaymentPermissionGuards(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	openFY := yearIDByStatus(t, pool, "open")
	today := istToday().Format("2006-01-02")
	cashID := firstID(t, pool, `SELECT id FROM public.bank_accounts WHERE is_cash ORDER BY created_at LIMIT 1`)

	// A nonexistent user id carries no role → require_app_permission
	// raises → the friendly permission error.
	ghost := "00000000-0000-4000-8000-0000000000ff"
	err := service.Receive(ctx, ghost, ReceiveInput{
		SaleID: "00000000-0000-4000-8000-000000000001", Amount: f64(10),
		Date: today, BankAccountID: cashID,
	})
	wantCode(t, err, "API_PERMISSION_DENIED")

	_, err = service.AddFunds(ctx, ghost, AddFundsInput{
		BankAccountID: cashID, Amount: f64(10), Date: today, FinancialYearID: openFY,
	})
	wantCode(t, err, "API_PERMISSION_DENIED")

	_, err = service.CreateBankAccount(ctx, ghost, CreateBankAccountInput{Name: "X"})
	wantCode(t, err, "API_PERMISSION_DENIED")

}
