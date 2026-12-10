// Copyright (c) 2026 developerasaad
// All rights reserved.

package purchases

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/domain/inventory"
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

func yearBounds(t *testing.T, pool *database.Pool, fyID string) (time.Time, time.Time) {
	t.Helper()
	var start, end time.Time
	if err := pool.QueryRow(context.Background(),
		`SELECT start_date, end_date FROM public.financial_years WHERE id = $1`, fyID).Scan(&start, &end); err != nil {
		t.Fatalf("year bounds: %v", err)
	}
	return start, end
}

func purchaseCounter(t *testing.T, pool *database.Pool, fyID string) int {
	t.Helper()
	var counter int
	if err := pool.QueryRow(context.Background(),
		`SELECT purchase_counter FROM public.financial_years WHERE id = $1`, fyID).Scan(&counter); err != nil {
		t.Fatalf("counter: %v", err)
	}
	return counter
}

// claimedCounter parses the 4-digit numeric suffix of a PUR-… bill number
// (the counter value the claim consumed). Parallel package tests (the sales
// suite's trade-in hidden bills) consume the same purchase counter
// concurrently, so exact snapshot-delta assertions are racy; asserting on
// the CLAIMED number itself is race-free (claims serialize on the FY lock).
func claimedCounter(t *testing.T, billNumber string) int {
	t.Helper()
	parts := strings.Split(billNumber, "-")
	if len(parts) != 4 {
		t.Fatalf("bill number %q: unexpected shape", billNumber)
	}
	n, err := strconv.Atoi(parts[3])
	if err != nil {
		t.Fatalf("bill number %q: %v", billNumber, err)
	}
	return n
}

func firstID(t *testing.T, pool *database.Pool, query string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(), query).Scan(&id); err != nil {
		t.Fatalf("lookup (%s): %v", query, err)
	}
	return id
}

var imeiCounter int64

// imeiSeed gives every test PROCESS a distinct IMEI range, so fixture
// accumulation (degraded cleanup in environments without the admin
// credential) can never collide with a later run.
var imeiSeed = time.Now().UnixNano() % 10_000_000

func nextImei() string {
	n := atomic.AddInt64(&imeiCounter, 1)
	return fmt.Sprintf("99%07d%06d", imeiSeed, n)
}

func f64(v float64) *float64 { return &v }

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
	if appErr.Code != "PURCHASE_RULE_VIOLATION" {
		t.Fatalf("expected PURCHASE_RULE_VIOLATION, got %s (%s)", appErr.Code, appErr.Message)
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

// cleanup removes a test purchase bill and its whole footprint through the
// maintenance path: payment/ledger rows, line items, the bill, the
// Type-B-created devices, and the open-FY counter restoration.
func cleanupBill(t *testing.T, admin *database.Pool, purchaseID string, fyID string, counterBefore int, deviceIDs ...string) {
	t.Helper()
	if admin == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		// Receipt jobs key on payment_out_id, not purchase_id.
		if _, err := tx.Exec(ctx, `
                        DELETE FROM public.message_jobs
                         WHERE purchase_id = $1
                            OR payment_out_id IN (SELECT id FROM public.payments_out WHERE purchase_id = $1)`, purchaseID); err != nil {
			return err
		}
		// The payment ledger rows must go BEFORE their payments_out rows —
		// otherwise orphaned 'payment_out' references break the FY
		// validation's payment↔ledger pairing scan.
		if _, err := tx.Exec(ctx, `
                        DELETE FROM public.account_transactions
                         WHERE (reference_type = 'purchase' AND reference_id = $1)
                            OR (reference_type = 'payment_out' AND reference_id IN
                                (SELECT id FROM public.payments_out WHERE purchase_id = $1))`, purchaseID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.payments_out WHERE purchase_id = $1`, purchaseID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.purchase_items WHERE purchase_id = $1`, purchaseID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM public.purchases WHERE id = $1`, purchaseID); err != nil {
			return err
		}
		for _, id := range deviceIDs {
			if _, err := tx.Exec(ctx, `DELETE FROM public.inventory_items WHERE id = $1`, id); err != nil {
				return err
			}
		}
		if fyID != "" {
			// Convergence restore: the counter equals the max numeric
			// suffix of the LIVE bills — never regresses below a live
			// claim, converges to the seeded baseline once test bills
			// are gone, and is immune to transiently-elevated snapshots
			// (parallel package tests share this counter).
			if _, err := tx.Exec(ctx, `
                                UPDATE public.financial_years f
                                   SET purchase_counter = COALESCE((
                                         SELECT max(CASE WHEN (string_to_array(p.bill_number, '-'))[array_length(string_to_array(p.bill_number, '-'), 1)] ~ '^[0-9]+$' THEN (string_to_array(p.bill_number, '-'))[array_length(string_to_array(p.bill_number, '-'), 1)]::int ELSE NULL END)
                                           FROM public.purchases p WHERE p.financial_year_id = f.id), 0)
                                 WHERE f.id = $1`, fyID); err != nil {
				return err
			}
		}
		// Alert maintenance (0067): the deleted fixtures' alert conditions
		// resolve with their sources (the live delete paths maintain them;
		// the cleanup must too — resolve_alert is a no-op when closed).
		if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
			"overdue_payable:"+purchaseID); err != nil {
			return err
		}
		for _, id := range deviceIDs {
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"old_inventory:"+id); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"aging_trade_in_stock:"+id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Errorf("bill cleanup failed: %v", err)
	}
}

// deviceIDsForBill returns the inventory ids linked by a bill (Type A and
// Type B alike — for cleanup and effect verification).
func deviceIDsForBill(t *testing.T, pool *database.Pool, purchaseID string) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(),
		`SELECT inventory_item_id FROM public.purchase_items WHERE purchase_id = $1`, purchaseID)
	if err != nil {
		t.Fatalf("device ids: %v", err)
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatalf("scan device id: %v", err)
		}
		ids = append(ids, id)
	}
	return ids
}

// baseInput is a valid bill payload for the open year (mutated per case).
func baseInput(t *testing.T, pool *database.Pool) CreateInput {
	return CreateInput{
		PartyID:         firstID(t, pool, `SELECT id FROM public.parties ORDER BY name LIMIT 1`),
		Date:            istToday().Format("2006-01-02"),
		BankAccountID:   firstID(t, pool, `SELECT id FROM public.bank_accounts ORDER BY created_at LIMIT 1`),
		FinancialYearID: yearIDByStatus(t, pool, "open"),
		Items: []LineInput{{
			Brand: "GoPurch", Model: "One", Imei: nextImei(), RamRom: "8/128",
			Color: "Black", PurchasePrice: f64(10000), BaseSellingPrice: f64(13000),
		}},
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Creation flows (the inventory-purchase-linkage-tests.ts §B–G contracts)
// ─────────────────────────────────────────────────────────────────────────────

func TestPurchasesCreateFlows(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")
	upcomingFY := yearIDByStatus(t, pool, "upcoming")
	counterBefore := purchaseCounter(t, pool, openFY)
	openStart, openEnd := yearBounds(t, pool, openFY)

	// ── A. Type B bill: two new devices, partially paid ────────────────────
	imei1, imei2 := nextImei(), nextImei()
	input := baseInput(t, pool)
	input.Items = []LineInput{
		{Brand: " GoPurch ", Model: " Alpha ", Imei: "  " + imei1 + "  ", RamRom: " 8/256 ",
			Color: " Red ", PurchasePrice: f64(10000.5), BaseSellingPrice: f64(13999.99)},
		{Brand: "GoPurch", Model: "Beta", Imei: imei2, RamRom: "12/512",
			Color: "Blue", PurchasePrice: f64(20000), BaseSellingPrice: f64(25999)},
	}
	paid := 25000.5
	input.Paid = f64(paid)
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("create type B: %v", err)
	}
	claimedCounter(t, result.BillNumber)
	t.Cleanup(func() {
		cleanupBill(t, admin, result.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, result.PurchaseID)...)
	})

	// The bill row.
	var total, gotPaid, due float64
	var status string
	var modeID *string
	if err := pool.QueryRow(ctx, `
                SELECT total, paid, due, status, payment_mode_id FROM public.purchases WHERE id = $1`,
		result.PurchaseID).Scan(&total, &gotPaid, &due, &status, &modeID); err != nil {
		t.Fatalf("bill row: %v", err)
	}
	if total != 30000.5 || gotPaid != paid || due != total-paid || status != "active" || modeID != nil {
		t.Fatalf("bill row mismatch: total=%v paid=%v due=%v status=%s mode=%v", total, gotPaid, due, status, modeID)
	}

	// Inventory effects: two in_stock/purchase devices in the open year,
	// with trimmed identity.
	devices := deviceIDsForBill(t, pool, result.PurchaseID)
	if len(devices) != 2 {
		t.Fatalf("expected 2 devices, got %d", len(devices))
	}
	var brand, model, imei, src, st string
	var deviceFY string
	if err := pool.QueryRow(ctx, `
                SELECT brand, model, imei, source, status, financial_year_id::text
                  FROM public.inventory_items WHERE id = $1`, devices[0]).Scan(&brand, &model, &imei, &src, &st, &deviceFY); err != nil {
		t.Fatalf("device row: %v", err)
	}
	if brand != "GoPurch" || model != "Alpha" || imei != imei1 || src != "purchase" || st != "in_stock" || deviceFY != openFY {
		t.Fatalf("device row mismatch: %s/%s/%s/%s/%s/%s", brand, model, imei, src, st, deviceFY)
	}

	// The cost snapshot + the payment split.
	var itemCosts []float64
	rows, err := pool.Query(ctx,
		`SELECT item_cost FROM public.purchase_items WHERE purchase_id = $1 ORDER BY item_cost`, result.PurchaseID)
	if err != nil {
		t.Fatalf("items: %v", err)
	}
	for rows.Next() {
		var c float64
		if err := rows.Scan(&c); err != nil {
			t.Fatalf("item scan: %v", err)
		}
		itemCosts = append(itemCosts, c)
	}
	rows.Close()
	if len(itemCosts) != 2 || itemCosts[0] != 10000.5 || itemCosts[1] != 20000 {
		t.Fatalf("item costs: %v", itemCosts)
	}
	var payCount, ledgerCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.payments_out WHERE purchase_id = $1`, result.PurchaseID).Scan(&payCount); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.account_transactions
                 WHERE reference_id = $1 AND reference_type = 'purchase'`, result.PurchaseID).Scan(&ledgerCount); err != nil {
		t.Fatal(err)
	}
	if payCount != 1 || ledgerCount != 1 {
		t.Fatalf("payment split: pay=%d ledger=%d", payCount, ledgerCount)
	}

	// Both devices disappear from the eligible list.
	eligible, err := inventoryService.ListPurchaseEligible(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range eligible {
		if e.Imei == imei1 || e.Imei == imei2 {
			t.Fatal("a documented device must leave the eligible list")
		}
	}

	// ── B. Type A bill: existing manual device, zero paid ──────────────────
	manual := createManualDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, manual) })
	inputA := baseInput(t, pool)
	inputA.Paid = nil // paid 0
	inputA.Items = []LineInput{{InventoryItemID: manual.ID, PurchasePrice: f64(5000)}}
	resultA, err := service.Create(ctx, ownerID, inputA)
	if err != nil {
		t.Fatalf("create type A: %v", err)
	}
	claimedCounter(t, resultA.BillNumber)
	t.Cleanup(func() {
		cleanupBill(t, admin, resultA.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, resultA.PurchaseID)...)
	})

	// No new inventory row; exactly one linkage.
	if ids := deviceIDsForBill(t, pool, resultA.PurchaseID); len(ids) != 1 || ids[0] != manual.ID {
		t.Fatalf("type A linkage: %v", ids)
	}
	var deviceCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.inventory_items WHERE imei = $1`, manual.Imei).Scan(&deviceCount); err != nil {
		t.Fatal(err)
	}
	if deviceCount != 1 {
		t.Fatal("type A must not create another inventory row")
	}

	// The authoritative cost becomes the confirmed bill cost.
	var newPrice float64
	if err := pool.QueryRow(ctx,
		`SELECT purchase_price FROM public.inventory_items WHERE id = $1`, manual.ID).Scan(&newPrice); err != nil {
		t.Fatal(err)
	}
	if newPrice != 5000 {
		t.Fatalf("authoritative cost not updated: %v", newPrice)
	}

	// Zero paid → no fictitious money movement.
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.payments_out WHERE purchase_id = $1`, resultA.PurchaseID).Scan(&payCount); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.account_transactions
                 WHERE reference_id = $1 AND reference_type = 'purchase'`, resultA.PurchaseID).Scan(&ledgerCount); err != nil {
		t.Fatal(err)
	}
	if payCount != 0 || ledgerCount != 0 {
		t.Fatalf("zero paid must not move money: pay=%d ledger=%d", payCount, ledgerCount)
	}

	// The device leaves the eligible list.
	eligible, err = inventoryService.ListPurchaseEligible(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range eligible {
		if e.ID == manual.ID {
			t.Fatal("the linked device must leave the eligible list")
		}
	}

	// ── C. Mixed bill (Type A + Type B in one transaction) ─────────────────
	manual2 := createManualDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, manual2) })
	inputM := baseInput(t, pool)
	inputM.Paid = f64(1)
	inputM.Items = []LineInput{
		{InventoryItemID: manual2.ID, PurchasePrice: f64(3000)},
		{Brand: "GoPurch", Model: "Gamma", Imei: nextImei(), RamRom: "8/128",
			Color: "Black", PurchasePrice: f64(7000), BaseSellingPrice: f64(9000)},
	}
	resultM, err := service.Create(ctx, ownerID, inputM)
	if err != nil {
		t.Fatalf("mixed bill: %v", err)
	}
	if resultM.BillNumber != fmt.Sprintf("PUR-2026-27-%04d", purchaseCounter(t, pool, openFY)) {
		t.Fatalf("mixed bill number: %s", resultM.BillNumber)
	}
	t.Cleanup(func() {
		cleanupBill(t, admin, resultM.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, resultM.PurchaseID)...)
	})
	// Total = sum over BOTH line types.
	if err := pool.QueryRow(ctx,
		`SELECT total FROM public.purchases WHERE id = $1`, resultM.PurchaseID).Scan(&total); err != nil {
		t.Fatal(err)
	}
	if total != 10000 {
		t.Fatalf("mixed total: %v", total)
	}

	// ── D. The validation matrix (exact reference texts) ───────────────────
	reject := func(name string, mutate func(in *CreateInput), message string) {
		t.Helper()
		in := baseInput(t, pool)
		mutate(&in)
		_, err := service.Create(ctx, ownerID, in)
		wantRejected(t, err, message)
	}

	reject("closed FY", func(in *CreateInput) {
		in.FinancialYearID = closedFY
		in.Date = "2025-06-01"
	}, "Cannot operate on a closed financial year")
	reject("upcoming FY", func(in *CreateInput) {
		in.FinancialYearID = upcomingFY
		in.Date = "2027-06-01"
	}, "This financial year has not been opened yet")
	reject("date before FY", func(in *CreateInput) {
		in.Date = openStart.AddDate(0, 0, -1).Format("2006-01-02")
	}, fmt.Sprintf("Date must be within the financial year (%s to %s)",
		openStart.Format("2006-01-02"), openEnd.Format("2006-01-02")))
	reject("date after FY", func(in *CreateInput) {
		in.Date = openEnd.AddDate(0, 0, 1).Format("2006-01-02")
	}, fmt.Sprintf("Date must be within the financial year (%s to %s)",
		openStart.Format("2006-01-02"), openEnd.Format("2006-01-02")))
	reject("empty items", func(in *CreateInput) { in.Items = nil },
		"A purchase requires at least one item")
	reject("brand required", func(in *CreateInput) { in.Items[0].Brand = "  " },
		"Brand is required on item 1")
	reject("model required", func(in *CreateInput) { in.Items[0].Model = "" },
		"Model is required on item 1")
	reject("imei invalid", func(in *CreateInput) { in.Items[0].Imei = "12345" },
		"IMEI on item 1 is invalid: it must be exactly 15 digits")
	reject("ram/rom required", func(in *CreateInput) { in.Items[0].RamRom = "" },
		"RAM/ROM is required on item 1")
	reject("color required", func(in *CreateInput) { in.Items[0].Color = " " },
		"Color is required on item 1")
	reject("purchase price missing", func(in *CreateInput) { in.Items[0].PurchasePrice = nil },
		"Purchase price on item 1 must be a non-negative amount")
	reject("purchase price negative", func(in *CreateInput) { in.Items[0].PurchasePrice = f64(-1) },
		"Purchase price on item 1 must be a non-negative amount")
	reject("selling price missing", func(in *CreateInput) { in.Items[0].BaseSellingPrice = nil },
		"Base selling price on item 1 must be a non-negative amount")
	reject("type A price missing", func(in *CreateInput) {
		in.Items = []LineInput{{InventoryItemID: manual.ID, PurchasePrice: nil}}
	}, "Purchase price on item 1 must be a non-negative amount")
	reject("type A invalid uuid", func(in *CreateInput) {
		in.Items = []LineInput{{InventoryItemID: "not-a-uuid", PurchasePrice: f64(5)}}
	}, "Item 1 references an invalid inventory item")
	reject("duplicate device refs", func(in *CreateInput) {
		in.Items = []LineInput{
			{InventoryItemID: manual.ID, PurchasePrice: f64(5000)},
			{InventoryItemID: manual.ID, PurchasePrice: f64(5000)},
		}
	}, "The same existing device cannot be added to a purchase twice")
	dupImei := nextImei()
	reject("duplicate payload IMEI", func(in *CreateInput) {
		in.Items = []LineInput{
			{Brand: "X", Model: "Y", Imei: dupImei, RamRom: "8/128", Color: "Red",
				PurchasePrice: f64(1), BaseSellingPrice: f64(2)},
			{Brand: "X", Model: "Z", Imei: dupImei, RamRom: "8/128", Color: "Red",
				PurchasePrice: f64(1), BaseSellingPrice: f64(2)},
		}
	}, fmt.Sprintf("Duplicate IMEI %s in the request", dupImei))
	reject("nonexistent device", func(in *CreateInput) {
		in.Items = []LineInput{{InventoryItemID: "00000000-0000-4000-8000-000000000000", PurchasePrice: f64(100)}}
	}, "Item 1: the selected inventory device no longer exists.")
	// The resolved-duplicate case needs a still-ELIGIBLE device (the
	// per-line eligibility guard runs before the resolved-IMEI check).
	manual3 := createManualDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, manual3) })
	reject("resolved duplicate (device IMEI as new line)", func(in *CreateInput) {
		in.Items = []LineInput{
			{InventoryItemID: manual3.ID, PurchasePrice: f64(5000)},
			{Brand: "X", Model: "Y", Imei: manual3.Imei, RamRom: "8/128", Color: "Red",
				PurchasePrice: f64(1), BaseSellingPrice: f64(2)},
		}
	}, fmt.Sprintf("Duplicate IMEI %s in the request", manual3.Imei))
	reject("trade-in device", func(in *CreateInput) {
		trd := firstID(t, pool, `SELECT id FROM public.inventory_items WHERE source = 'trade_in' LIMIT 1`)
		in.Items = []LineInput{{InventoryItemID: trd, PurchasePrice: f64(4000)}}
	}, fmt.Sprintf("Item 1 (IMEI %s) was acquired through a trade-in and cannot be added to a supplier purchase.",
		firstID(t, pool, `SELECT imei FROM public.inventory_items WHERE source = 'trade_in' LIMIT 1`)))
	reject("already-documented device", func(in *CreateInput) {
		in.Items = []LineInput{{InventoryItemID: manual.ID, PurchasePrice: f64(5000)}}
	}, fmt.Sprintf("Item 1 (IMEI %s): its acquisition has already been recorded or is no longer eligible. Remove it from this bill and refresh the page.", manual.Imei))
	reject("in-stock IMEI elsewhere", func(in *CreateInput) {
		in.Items[0].Imei = imei1 // device created by bill A above (in stock)
	}, fmt.Sprintf("IMEI %s is already in stock in the database.", imei1))
	reject("paid negative", func(in *CreateInput) { in.Paid = f64(-1) },
		"Paid amount cannot be negative")
	reject("paid exceeds total", func(in *CreateInput) { in.Paid = f64(999999) },
		"Paid amount cannot exceed the purchase total")

	// Go-side shape guards.
	_, err = service.Create(ctx, ownerID, CreateInput{Items: []LineInput{{}}})
	wantCode(t, err, "API_REQUEST_INVALID")
	bad := baseInput(t, pool)
	bad.PartyID = "not-a-uuid"
	_, err = service.Create(ctx, ownerID, bad)
	wantCode(t, err, "API_REQUEST_INVALID")

	// ── E. Atomicity: a failed bill consumes no counter, leaves no rows ────
	counterPre := purchaseCounter(t, pool, openFY)
	var billsPre, devicesPre int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.purchases WHERE financial_year_id = $1`, openFY).Scan(&billsPre); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.inventory_items WHERE financial_year_id = $1`, openFY).Scan(&devicesPre); err != nil {
		t.Fatal(err)
	}
	failInput := baseInput(t, pool)
	failInput.Items = []LineInput{
		{InventoryItemID: manual.ID, PurchasePrice: f64(1)}, // already documented → guard fires
		{Brand: "GoPurch", Model: "Delta", Imei: nextImei(), RamRom: "8/128",
			Color: "Black", PurchasePrice: f64(100), BaseSellingPrice: f64(200)},
	}
	failInput.Paid = f64(50)
	if _, err := service.Create(ctx, ownerID, failInput); err == nil {
		t.Fatal("ineligible+new mixed bill must fail")
	}
	if purchaseCounter(t, pool, openFY) != counterPre {
		t.Fatal("a failed purchase must consume NO counter")
	}
	var billsPost, devicesPost int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.purchases WHERE financial_year_id = $1`, openFY).Scan(&billsPost); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.inventory_items WHERE financial_year_id = $1`, openFY).Scan(&devicesPost); err != nil {
		t.Fatal(err)
	}
	if billsPost != billsPre || devicesPost != devicesPre {
		t.Fatalf("failed purchase left rows: bills %d→%d devices %d→%d",
			billsPre, billsPost, devicesPre, devicesPost)
	}

	// ── F. Concurrency: one eligible device, two competing bills ──────────
	raceDevice := createManualDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, raceDevice) })
	raceInput := func() CreateInput {
		in := baseInput(t, pool)
		in.Paid = nil
		in.Items = []LineInput{{InventoryItemID: raceDevice.ID, PurchasePrice: f64(6000)}}
		return in
	}
	var wg sync.WaitGroup
	results := make([]error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := service.Create(ctx, ownerID, raceInput())
			results[i] = err
		}(i)
	}
	wg.Wait()
	succeeded := 0
	for _, err := range results {
		if err == nil {
			succeeded++
		}
	}
	if succeeded != 1 {
		t.Fatalf("exactly ONE competing purchase must succeed, got %d (%v)", succeeded, results)
	}
	var linkCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.purchase_items WHERE inventory_item_id = $1`, raceDevice.ID).Scan(&linkCount); err != nil {
		t.Fatal(err)
	}
	if linkCount != 1 {
		t.Fatalf("the device must end up with exactly ONE linkage, got %d", linkCount)
	}

	// The winner's bill.
	winnerID := firstID(t, pool, fmt.Sprintf(
		`SELECT purchase_id FROM public.purchase_items WHERE inventory_item_id = '%s'`, raceDevice.ID))
	t.Cleanup(func() {
		cleanupBill(t, admin, winnerID, openFY, counterBefore)
	})

	_ = closedFY
}

// createManualDevice adds a device through the inventory manual-entry path
// (the eligibility fixture — undocumented 'purchase'-source stock).
func createManualDevice(t *testing.T, service *inventory.Service, ownerID string) inventory.Record {
	t.Helper()
	record, err := service.Create(context.Background(), ownerID, inventory.CreateInput{
		Brand: "GoPurch", Model: "Manual", Imei: nextImei(), RamRom: strPtr("8/128"),
		Color: "Black", PurchasePrice: f64(4000), BaseSellingPrice: f64(6000),
	})
	if err != nil {
		t.Fatalf("manual device fixture: %v", err)
	}
	return record
}

func strPtr(v string) *string { return &v }

func cleanupDevices(t *testing.T, admin *database.Pool, records ...inventory.Record) {
	t.Helper()
	if admin == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		for _, r := range records {
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.purchase_items WHERE inventory_item_id = $1`, r.ID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.inventory_items WHERE id = $1`, r.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Errorf("device cleanup failed: %v", err)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// The resolved-FY payment-split regression (the mobile purchase-creation
// defect): a bill created WITHOUT an explicit FinancialYearID (the client
// omits it; the server resolves the effective open year) must record its
// creation payment split under the RESOLVED year. Before the fix, the
// payments_out insert used the raw input.FinancialYearID — an empty string
// — so any partially-paid creation relying on the server-resolved year
// failed on the empty uuid and rolled back the whole bill.
// ─────────────────────────────────────────────────────────────────────────────

func TestPurchasesCreateResolvedFYPaymentSplit(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	counterBefore := purchaseCounter(t, pool, openFY)

	// The client-omitted year: the ONE field the defect turned into an
	// empty-uuid insert. Everything else is a valid partial-payment bill
	// (paid 4000 of 10000 → due > 0, so the authoritative pay capability
	// is exercised as TRUE).
	input := baseInput(t, pool)
	input.FinancialYearID = ""
	input.Paid = f64(4000)
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("create with the server-resolved year + a payment split: %v", err)
	}
	t.Cleanup(func() {
		cleanupBill(t, admin, result.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, result.PurchaseID)...)
	})

	// The bill itself resolves to the open year and claims its number.
	var billFY string
	if err := pool.QueryRow(ctx,
		`SELECT financial_year_id::text FROM public.purchases WHERE id = $1`,
		result.PurchaseID).Scan(&billFY); err != nil {
		t.Fatalf("bill row: %v", err)
	}
	if billFY != openFY {
		t.Fatalf("bill FY: want the resolved open year %s, got %s", openFY, billFY)
	}

	// The creation payment split: BOTH rows must carry the RESOLVED year —
	// payments_out is the exact site that received the empty raw input.
	var payFY, ledgerFY string
	if err := pool.QueryRow(ctx,
		`SELECT financial_year_id::text FROM public.payments_out WHERE purchase_id = $1`,
		result.PurchaseID).Scan(&payFY); err != nil {
		t.Fatalf("payments_out split row: %v (before the fix this insert failed on the empty uuid)", err)
	}
	if payFY != openFY {
		t.Fatalf("payments_out FY: want the resolved open year %s, got %s", openFY, payFY)
	}
	if err := pool.QueryRow(ctx, `
                SELECT financial_year_id::text FROM public.account_transactions
                 WHERE reference_type = 'purchase' AND reference_id = $1`,
		result.PurchaseID).Scan(&ledgerFY); err != nil {
		t.Fatalf("account_transactions split row: %v", err)
	}
	if ledgerFY != openFY {
		t.Fatalf("account_transactions FY: want the resolved open year %s, got %s", openFY, ledgerFY)
	}

	// The compact detail's WIRE SHAPE — the authoritative contract the
	// shared-core PurchaseDetail type must mirror (the purchase-detail
	// contract-mismatch regression): `items` serializes as a JSON NUMBER
	// (the line-item count — an ARRAY here is the exact mismatch that once
	// shipped in the shared contract), `actions` is the authoritative
	// capability object, `fy` the record's context, `document` the
	// canonical version reference (null when none). Established against
	// the REAL marshal of our own bill, not a fixture copy.
	view, err := service.View(ctx, result.PurchaseID)
	if err != nil {
		t.Fatalf("view our bill: %v", err)
	}
	wire, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal the view: %v", err)
	}
	var probe map[string]json.RawMessage
	if err := json.Unmarshal(wire, &probe); err != nil {
		t.Fatalf("probe the wire shape: %v", err)
	}
	if _, ok := probe["purchase"]; !ok {
		t.Fatal("wire must carry the `purchase` record key")
	}
	items, ok := probe["items"]
	if !ok {
		t.Fatal("wire must carry the `items` key (the line-item count)")
	}
	// THE type assertion (the contract-mismatch regression): unmarshaling
	// into an int fails for a JSON array and for a JSON string — the count
	// must be a JSON NUMBER, never an array of per-line rows.
	var gotItems int
	if err := json.Unmarshal(items, &gotItems); err != nil {
		t.Fatalf("wire `items` must be a JSON NUMBER (the line-item count — never an array; the shared-contract mismatch regression): got %s (%v)", string(items), err)
	}
	var wantCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.purchase_items WHERE purchase_id = $1`,
		result.PurchaseID).Scan(&wantCount); err != nil {
		t.Fatal(err)
	}
	if gotItems != wantCount || view.Items != wantCount {
		t.Fatalf("items count: wire=%d view=%d want=%d", gotItems, view.Items, wantCount)
	}
	var actions struct {
		Pay      bool `json:"pay"`
		Payments bool `json:"payments"`
	}
	if raw, ok := probe["actions"]; !ok {
		t.Fatal("wire must carry the `actions` capability object")
	} else if err := json.Unmarshal(raw, &actions); err != nil {
		t.Fatalf("actions shape: %v", err)
	}
	// The authoritative semantics for OUR bill: active, due 6000 > 0, and
	// an open year exists → pay/payments both TRUE (the client presents
	// these; the backend still authorizes the actual payment).
	if !actions.Pay || !actions.Payments {
		t.Fatalf("actions: want pay=true payments=true for an active due-carrying bill in an open-FY world, got %+v", actions)
	}
	var fyCtx struct {
		ID    string `json:"id"`
		Label string `json:"label"`
	}
	if raw, ok := probe["fy"]; !ok {
		t.Fatal("wire must carry the `fy` context key")
	} else if err := json.Unmarshal(raw, &fyCtx); err != nil {
		t.Fatalf("fy shape: %v", err)
	}
	if fyCtx.ID != openFY {
		t.Fatalf("wire fy.id: want the resolved open year %s, got %s", openFY, fyCtx.ID)
	}
	if _, ok := probe["document"]; !ok {
		t.Fatal("wire must carry the `document` key (the canonical version reference; null when none)")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Payment flows (pay_purchase, 0023)
// ─────────────────────────────────────────────────────────────────────────────

func TestPurchasesPayFlows(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")
	counterBefore := purchaseCounter(t, pool, openFY)
	today := istToday().Format("2006-01-02")

	// An unpaid bill of our own in the open year.
	input := baseInput(t, pool)
	input.Paid = nil
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("unpaid bill fixture: %v", err)
	}
	t.Cleanup(func() {
		cleanupBill(t, admin, result.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, result.PurchaseID)...)
	})
	if err := pool.QueryRow(ctx,
		`SELECT due FROM public.purchases WHERE id = $1`, result.PurchaseID).Scan(new(float64)); err != nil {
		t.Fatal(err)
	}

	pay := func(amount float64, date string) error {
		return service.Pay(ctx, ownerID, PayInput{
			PurchaseID:    result.PurchaseID,
			Amount:        f64(amount),
			Date:          date,
			BankAccountID: input.BankAccountID,
		})
	}

	// ── A. A valid partial payment ─────────────────────────────────────────
	if err := pay(4000, today); err != nil {
		t.Fatalf("pay: %v", err)
	}
	var paidAmt, dueAmt float64
	if err := pool.QueryRow(ctx,
		`SELECT paid, due FROM public.purchases WHERE id = $1`, result.PurchaseID).Scan(&paidAmt, &dueAmt); err != nil {
		t.Fatal(err)
	}
	if paidAmt != 4000 || dueAmt != 6000 {
		t.Fatalf("split after pay: paid=%v due=%v", paidAmt, dueAmt)
	}
	var payRow struct {
		Amount float64
		FY     string
	}
	if err := pool.QueryRow(ctx, `
                SELECT amount, financial_year_id::text FROM public.payments_out
                 WHERE purchase_id = $1 ORDER BY created_at DESC LIMIT 1`, result.PurchaseID).
		Scan(&payRow.Amount, &payRow.FY); err != nil {
		t.Fatal(err)
	}
	if payRow.Amount != 4000 || payRow.FY != openFY {
		t.Fatalf("payment row: %+v", payRow)
	}
	var ledgerType string
	var ledgerRef string
	if err := pool.QueryRow(ctx, `
                SELECT type, reference_type FROM public.account_transactions
                 WHERE reference_type = 'payment_out' AND reference_id IN
                       (SELECT id FROM public.payments_out WHERE purchase_id = $1)
                 ORDER BY created_at DESC LIMIT 1`, result.PurchaseID).Scan(&ledgerType, &ledgerRef); err != nil {
		t.Fatal(err)
	}
	if ledgerType != "debit" || ledgerRef != "payment_out" {
		t.Fatalf("ledger row: %s %s", ledgerType, ledgerRef)
	}

	// ── B. The guard set (exact reference texts) ──────────────────────────
	if err := pay(0, today); err == nil {
		t.Fatal("zero payment must fail")
	} else {
		wantRejected(t, err, "Enter a payment amount greater than zero")
	}
	if err := pay(-5, today); err == nil {
		t.Fatal("negative payment must fail")
	} else {
		wantRejected(t, err, "Enter a payment amount greater than zero")
	}
	if err := pay(999999, today); err == nil {
		t.Fatal("over-due payment must fail")
	} else {
		wantRejected(t, err, "Cannot exceed due amount")
	}
	if err := pay(1, "2020-01-01"); err == nil {
		t.Fatal("date before bill date must fail")
	} else {
		wantRejected(t, err, fmt.Sprintf("No financial year covers the payment date 2020-01-01"))
	}
	if err := pay(1, "2060-01-01"); err == nil {
		t.Fatal("far-future date must fail")
	} else {
		wantRejected(t, err, "No financial year covers the payment date 2060-01-01")
	}
	// A date inside the CLOSED year.
	if err := pay(1, "2025-06-15"); err == nil {
		t.Fatal("closed-year payment date must fail")
	} else {
		wantRejected(t, err, "The payment date 2025-06-15 falls in a closed financial year — payments can only be recorded in the open year")
	}
	// A date inside the UPCOMING year.
	if err := pay(1, "2027-06-15"); err == nil {
		t.Fatal("upcoming-year payment date must fail")
	} else {
		wantRejected(t, err, "The payment date 2027-06-15 falls in a financial year that has not been opened yet")
	}
	// A future date inside the open year.
	future := istToday().AddDate(0, 0, 1).Format("2006-01-02")
	if err := pay(1, future); err == nil {
		t.Fatal("future payment date must fail")
	} else {
		wantRejected(t, err, "Payment date cannot be in the future")
	}
	// The bill date itself is allowed (date == bill date).
	if err := pay(1, input.Date); err != nil {
		t.Fatalf("payment on the bill date must be allowed: %v", err)
	}
	// Cancelled bill: the baseline's cancelled PUR-TRD bill.
	cancelledID := firstID(t, pool,
		`SELECT id FROM public.purchases WHERE status = 'cancelled' LIMIT 1`)
	err = service.Pay(ctx, ownerID, PayInput{
		PurchaseID: cancelledID, Amount: f64(1), Date: today, BankAccountID: input.BankAccountID,
	})
	wantRejected(t, err, "This purchase is cancelled — payments can no longer be made against it")
	// Unknown bill.
	err = service.Pay(ctx, ownerID, PayInput{
		PurchaseID: "00000000-0000-4000-8000-000000000000", Amount: f64(1),
		Date: today, BankAccountID: input.BankAccountID,
	})
	wantRejected(t, err, "Purchase not found")

	// ── C. Cross-year settlement (the headline rule) ──────────────────────
	// PUR-2025-26-0003 (closed FY) carries due 35500 — pay 500 from the open
	// year: the payment lands in the open FY, the live due decreases, the
	// closed bill stays in the closed FY.
	oldBill := firstID(t, pool,
		`SELECT id FROM public.purchases WHERE bill_number = 'PUR-2025-26-0003'`)
	var oldPaid, oldDue float64
	if err := pool.QueryRow(ctx,
		`SELECT paid, due FROM public.purchases WHERE id = $1`, oldBill).Scan(&oldPaid, &oldDue); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.account_transactions WHERE reference_type = 'payment_out'
                                  AND reference_id IN (SELECT id FROM public.payments_out WHERE purchase_id = $1 AND date = $2)`,
				oldBill, today); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.payments_out WHERE purchase_id = $1 AND date = $2`, oldBill, today); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
                                UPDATE public.purchases SET paid = $2, due = $3 WHERE id = $1`,
				oldBill, oldPaid, oldDue); err != nil {
				return err
			}
			// Alert maintenance (0067): the reverted payment must restore the
			// payable alert amount to the restored business state (the live
			// pay path maintains it; the cleanup must too).
			_, err := tx.Exec(ctx, `SELECT private.maintain_purchase_alert($1)`, oldBill)
			return err
		})
		if err != nil {
			t.Logf("cross-year pay revert failed: %v", err)
		}
	})
	if err := service.Pay(ctx, ownerID, PayInput{
		PurchaseID: oldBill, Amount: f64(500), Date: today, BankAccountID: input.BankAccountID,
	}); err != nil {
		t.Fatalf("cross-year pay: %v", err)
	}
	var newPaid, newDue float64
	if err := pool.QueryRow(ctx,
		`SELECT paid, due FROM public.purchases WHERE id = $1`, oldBill).Scan(&newPaid, &newDue); err != nil {
		t.Fatal(err)
	}
	if newPaid != oldPaid+500 || newDue != oldDue-500 {
		t.Fatalf("cross-year split: paid %v→%v due %v→%v", oldPaid, newPaid, oldDue, newDue)
	}
	var payFY string
	if err := pool.QueryRow(ctx, `
                SELECT financial_year_id::text FROM public.payments_out
                 WHERE purchase_id = $1 ORDER BY created_at DESC LIMIT 1`, oldBill).Scan(&payFY); err != nil {
		t.Fatal(err)
	}
	if payFY != openFY {
		t.Fatalf("cross-year payment must land in the OPEN year, got %s", payFY)
	}
	var billFY string
	if err := pool.QueryRow(ctx,
		`SELECT financial_year_id::text FROM public.purchases WHERE id = $1`, oldBill).Scan(&billFY); err != nil {
		t.Fatal(err)
	}
	if billFY != closedFY {
		t.Fatal("the closed bill must stay in its own year")
	}

	_ = closedFY
}

// ─────────────────────────────────────────────────────────────────────────────
// Recovery bills (create_trade_in_purchase_bill, 0022)
// ─────────────────────────────────────────────────────────────────────────────

func TestPurchasesRecoveryBill(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")

	// ── A. Rejections ──────────────────────────────────────────────────────
	_, err := service.CreateTradeInBill(ctx, ownerID, RecoveryInput{
		SaleID: "00000000-0000-4000-8000-000000000000", TradeInID: "00000000-0000-4000-8000-000000000001",
	})
	wantRejected(t, err, "Sale not found")

	// The baseline's trade-in belongs to a sale in the CLOSED year.
	baselineSale, baselineTI := firstID(t, pool, `
                SELECT s.id FROM public.sales s
                 JOIN public.trade_ins ti ON ti.sale_id = s.id
                 JOIN public.financial_years f ON f.id = s.financial_year_id
                 WHERE f.status = 'closed' LIMIT 1`), ""
	baselineTI = firstID(t, pool, fmt.Sprintf(
		`SELECT id FROM public.trade_ins WHERE sale_id = '%s' LIMIT 1`, baselineSale))
	_, err = service.CreateTradeInBill(ctx, ownerID, RecoveryInput{
		SaleID: baselineSale, TradeInID: baselineTI,
	})
	wantRejected(t, err, "Cannot create a recovery bill in a closed financial year")

	// ── B. Happy path: a fixture cancelled sale + trade-in in the OPEN year ─
	credit := 7500.0
	var fixtureSale, fixtureTI, fixtureDevice string
	setupCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err = pool.WithUserTransaction(setupCtx, ownerID, func(tx pgx.Tx) error {
		partyID := input_PartyID(t, pool)
		bankID := input_BankID(t, pool)
		imei := nextImei()
		if err := tx.QueryRow(setupCtx, `
                        INSERT INTO public.inventory_items
                               (brand, model, imei, ram_rom, color, purchase_price, base_selling_price,
                                status, source, financial_year_id)
                        VALUES ('GoPurch', 'TradedIn', $1, '8/128', 'Black', $2, $3, 'in_stock', 'trade_in', $4)
                        RETURNING id`, imei, credit, credit+2000, openFY).Scan(&fixtureDevice); err != nil {
			return err
		}
		if err := tx.QueryRow(setupCtx, `
                        INSERT INTO public.sales
                               (bill_number, party_id, total, discount, trade_in_credit, final_total,
                                paid, due, bank_account_id, date, financial_year_id, status)
                        VALUES ('SAL-GOTEST-RECOVERY', $1, 10000, 0, $2, 10000, 10000, 0, $3, current_date, $4, 'cancelled')
                        RETURNING id`, partyID, credit, bankID, openFY).Scan(&fixtureSale); err != nil {
			return err
		}
		return tx.QueryRow(setupCtx, `
                        INSERT INTO public.trade_ins (sale_id, credit_value, mrp, inventory_item_id)
                        VALUES ($1, $2, $3, $4)
                        RETURNING id`, fixtureSale, credit, credit+3000, fixtureDevice).Scan(&fixtureTI)
	})
	if err != nil {
		t.Fatalf("recovery fixtures: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `DELETE FROM public.trade_ins WHERE id = $1`, fixtureTI); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM public.sales WHERE id = $1`, fixtureSale); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM public.inventory_items WHERE id = $1`, fixtureDevice); err != nil {
				return err
			}
			// Alert maintenance (0067): the trade-in fixture + recovery bill
			// opened aging/payable conditions; resolve them with their sources.
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"old_inventory:"+fixtureDevice); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"aging_trade_in_stock:"+fixtureDevice); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `
                                UPDATE public.financial_years f
                                   SET purchase_counter = COALESCE((
                                         SELECT max(CASE WHEN (string_to_array(p.bill_number, '-'))[array_length(string_to_array(p.bill_number, '-'), 1)] ~ '^[0-9]+$' THEN (string_to_array(p.bill_number, '-'))[array_length(string_to_array(p.bill_number, '-'), 1)]::int ELSE NULL END)
                                           FROM public.purchases p WHERE p.financial_year_id = f.id), 0)
                                 WHERE f.id = $1`, openFY)
			return err
		})
		if err != nil {
			t.Errorf("recovery fixture cleanup failed: %v", err)
		}
	})

	billNumber, err := service.CreateTradeInBill(ctx, ownerID, RecoveryInput{
		SaleID: fixtureSale, TradeInID: fixtureTI,
	})
	if err != nil {
		t.Fatalf("recovery bill: %v", err)
	}
	claimedCounter(t, billNumber)
	recoveryID := firstID(t, pool, fmt.Sprintf(
		`SELECT id FROM public.purchases WHERE bill_number = '%s'`, billNumber))
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `DELETE FROM public.purchase_items WHERE purchase_id = $1`, recoveryID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM public.purchases WHERE id = $1`, recoveryID); err != nil {
				return err
			}
			// Alert maintenance (0067): the recovery bill's payable condition
			// resolves with its deleted source (due is 0 so normally none is
			// open — this covers the maintained edge states).
			_, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"overdue_payable:"+recoveryID)
			return err
		}); err != nil {
			t.Errorf("recovery bill cleanup failed: %v", err)
		}
	})

	// The bill shape: total = paid = credit, due 0, no payment/ledger rows,
	// the SAME device linked, the date clamped inside the sale's year.
	var rt, rp, rd float64
	var rDate time.Time
	var rStatus string
	if err := pool.QueryRow(ctx, `
                SELECT total, paid, due, date, status FROM public.purchases WHERE id = $1`,
		recoveryID).Scan(&rt, &rp, &rd, &rDate, &rStatus); err != nil {
		t.Fatal(err)
	}
	if rt != credit || rp != credit || rd != 0 || rStatus != "active" {
		t.Fatalf("recovery bill shape: total=%v paid=%v due=%v status=%s", rt, rp, rd, rStatus)
	}
	openStart, openEnd := yearBounds(t, pool, openFY)
	if rDate.Before(openStart) || rDate.After(openEnd) {
		t.Fatalf("recovery bill date must lie inside the sale's year: %s", rDate.Format("2006-01-02"))
	}
	if ids := deviceIDsForBill(t, pool, recoveryID); len(ids) != 1 || ids[0] != fixtureDevice {
		t.Fatalf("recovery must link the SAME device: %v", ids)
	}
	var rPay, rLedger int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.payments_out WHERE purchase_id = $1`, recoveryID).Scan(&rPay); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.account_transactions WHERE reference_id = $1 AND reference_type = 'purchase'`,
		recoveryID).Scan(&rLedger); err != nil {
		t.Fatal(err)
	}
	if rPay != 0 || rLedger != 0 {
		t.Fatalf("recovery bills move no money: pay=%d ledger=%d", rPay, rLedger)
	}

}

// input_PartyID / input_BankID resolve baseline reference rows for fixture
// SQL (kept as functions so the fixture INSERTs read clearly).
func input_PartyID(t *testing.T, pool *database.Pool) string {
	return firstID(t, pool, `SELECT id FROM public.parties ORDER BY name LIMIT 1`)
}

func input_BankID(t *testing.T, pool *database.Pool) string {
	return firstID(t, pool, `SELECT id FROM public.bank_accounts ORDER BY created_at LIMIT 1`)
}

// ─────────────────────────────────────────────────────────────────────────────
// Reads
// ─────────────────────────────────────────────────────────────────────────────

func TestPurchasesReads(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")

	openBillsPage, err := service.ListPage(ctx, openFY, ListOptions{Limit: 1000})
	if err != nil {
		t.Fatalf("list open: %v", err)
	}
	openBills := openBillsPage.Items
	if len(openBills) < 2 {
		t.Fatalf("open year must list its baseline bills, got %d", len(openBills))
	}
	for _, b := range openBills {
		if b.FinancialYearID != openFY {
			t.Fatal("scoped list must only contain the scoped year's bills")
		}
		if b.Party == nil || b.Party.Name == "" {
			t.Fatalf("bill %s must embed its party", b.BillNumber)
		}
	}
	// Newest-first ordering.
	for i := 1; i < len(openBills); i++ {
		if openBills[i].Date > openBills[i-1].Date {
			t.Fatal("list must be newest-date-first")
		}
	}
	// The closed year contains the seeded bills incl. the cancelled TRD.
	closedBillsPage, err := service.ListPage(ctx, closedFY, ListOptions{Limit: 1000})
	if err != nil {
		t.Fatalf("list closed: %v", err)
	}
	closedBills := closedBillsPage.Items
	found := map[string]bool{}
	for _, b := range closedBills {
		found[b.BillNumber] = true
	}
	if !found["PUR-2025-26-0001"] || !found["PUR-TRD-2025-26-0004"] {
		t.Fatalf("closed-year list must contain the seeded bills: %v", found)
	}

	// Optional party_id scope (the party detail tabs): only that
	// party's rows, still FY-scoped, exact count, same ordering.
	var scopedParty string
	if err := pool.QueryRow(ctx, `
                SELECT party_id FROM public.purchases
                 WHERE financial_year_id = $1
                 ORDER BY date DESC, created_at DESC, id LIMIT 1`, openFY).
		Scan(&scopedParty); err != nil {
		t.Fatalf("pick scoped party: %v", err)
	}
	scopedPage, err := service.ListPage(ctx, openFY, ListOptions{PartyID: scopedParty, Limit: 1000})
	if err != nil {
		t.Fatalf("list party-scoped: %v", err)
	}
	scoped := scopedPage.Items
	var scopedCount int
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.purchases
                 WHERE financial_year_id = $1 AND party_id = $2`, openFY, scopedParty).
		Scan(&scopedCount); err != nil {
		t.Fatalf("count scoped: %v", err)
	}
	if len(scoped) != scopedCount || scopedCount == 0 {
		t.Fatalf("party-scoped list count = %d, want %d", len(scoped), scopedCount)
	}
	for _, b := range scoped {
		if b.PartyID != scopedParty || b.FinancialYearID != openFY {
			t.Fatalf("party-scoped list leaked a row: %+v", b)
		}
		if b.Party == nil || b.Party.Name == "" {
			t.Fatalf("scoped bill %s must still embed its party", b.BillNumber)
		}
	}

	// Detail: the compact view with its authoritative surface.
	first := closedBills[0]
	detail, err := service.View(ctx, first.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if detail.Purchase == nil || detail.Purchase.BillNumber != first.BillNumber {
		t.Fatal("detail purchase mismatch")
	}
	if detail.Items == 0 {
		t.Fatal("detail must carry the line-item count")
	}
	if detail.FY.ID != detail.Purchase.FinancialYearID {
		t.Fatal("detail must echo the record's own FY context")
	}
	// The party embed carries the address in the detail.
	if detail.Purchase.Party == nil || detail.Purchase.Party.Address == nil {
		t.Fatal("detail party embed must include the address")
	}

	// 404s.
	_, err = service.View(ctx, "00000000-0000-4000-8000-000000000000")
	wantCode(t, err, "PURCHASE_NOT_FOUND")
	_, err = service.View(ctx, "not-a-uuid")
	wantCode(t, err, "PURCHASE_NOT_FOUND")
}

// ─────────────────────────────────────────────────────────────────────────────
// Auto-send intent (0028): armed inside the same transaction when enabled
// ─────────────────────────────────────────────────────────────────────────────

func TestPurchasesAutoSendIntent(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	counterBefore := purchaseCounter(t, pool, openFY)

	// Enable auto_send_purchase (the settings singleton is absent on the
	// baseline — create it, remove it afterwards).
	settingsCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := pool.WithUserTransaction(settingsCtx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(settingsCtx, `
                        INSERT INTO public.message_settings (auto_send_purchase, singleton)
                        VALUES (true, 1)`)
		return err
	}); err != nil {
		t.Fatalf("settings fixture: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `DELETE FROM public.message_settings`)
			return err
		}); err != nil {
			t.Errorf("settings fixture cleanup failed: %v", err)
		}
	})

	input := baseInput(t, pool)
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("create with auto-send: %v", err)
	}
	t.Cleanup(func() {
		cleanupBill(t, admin, result.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, result.PurchaseID)...)
	})
	var jobCount int
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.message_jobs
                 WHERE job_type = 'invoice_send' AND purchase_id = $1`, result.PurchaseID).Scan(&jobCount); err != nil {
		t.Fatal(err)
	}
	if jobCount != 1 {
		t.Fatalf("auto-send intent must arm exactly one job, got %d", jobCount)
	}

	// Disabled (settings removed): no job.
	disableCtx, cancel2 := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel2()
	if err := pool.WithUserTransaction(disableCtx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(disableCtx, `DELETE FROM public.message_settings`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	input2 := baseInput(t, pool)
	result2, err := service.Create(ctx, ownerID, input2)
	if err != nil {
		t.Fatalf("create without auto-send: %v", err)
	}
	t.Cleanup(func() {
		cleanupBill(t, admin, result2.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, result2.PurchaseID)...)
	})
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.message_jobs WHERE purchase_id = $1`, result2.PurchaseID).Scan(&jobCount); err != nil {
		t.Fatal(err)
	}
	if jobCount != 0 {
		t.Fatalf("auto-send disabled must arm no job, got %d", jobCount)
	}

	// The pay flow's receipt intent (auto_send_receipt_out).
	if err := pool.WithUserTransaction(disableCtx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(disableCtx, `
                        INSERT INTO public.message_settings (auto_send_receipt_out, singleton)
                        VALUES (true, 1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	input3 := baseInput(t, pool)
	input3.Paid = nil
	result3, err := service.Create(ctx, ownerID, input3)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanupBill(t, admin, result3.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, result3.PurchaseID)...)
	})
	if err := service.Pay(ctx, ownerID, PayInput{
		PurchaseID: result3.PurchaseID, Amount: f64(100),
		Date: istToday().Format("2006-01-02"), BankAccountID: input3.BankAccountID,
	}); err != nil {
		t.Fatalf("pay with receipt intent: %v", err)
	}
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.message_jobs j
                 JOIN public.payments_out po ON po.id = j.payment_out_id
                 WHERE j.job_type = 'receipt' AND po.purchase_id = $1`, result3.PurchaseID).Scan(&jobCount); err != nil {
		t.Fatal(err)
	}
	if jobCount != 1 {
		t.Fatalf("pay must arm exactly one receipt job, got %d", jobCount)
	}

	// Creation-time paid must NOT arm a receipt (subsequent payments only).
	input4 := baseInput(t, pool)
	input4.Paid = f64(500)
	result4, err := service.Create(ctx, ownerID, input4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanupBill(t, admin, result4.PurchaseID, openFY, counterBefore, deviceIDsForBill(t, pool, result4.PurchaseID)...)
	})
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.message_jobs j
                 JOIN public.payments_out po ON po.id = j.payment_out_id
                 WHERE po.purchase_id = $1`, result4.PurchaseID).Scan(&jobCount); err != nil {
		t.Fatal(err)
	}
	if jobCount != 0 {
		t.Fatalf("creation-time paid must not arm a receipt job, got %d", jobCount)
	}
}
