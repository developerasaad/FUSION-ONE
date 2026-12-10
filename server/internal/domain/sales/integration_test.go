// Copyright (c) 2026 developerasaad
// All rights reserved.

package sales

import (
	"context"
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
// DB's business_date authority. Date-assertion tests must derive their
// expected dates from IST, not the sandbox UTC clock (which trails IST by
// 5.5 hours).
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
		// Degrade gracefully: the admin credential may be unavailable in a
		// given environment (rotation/loss). Cleanup becomes best-effort —
		// the tests' own assertions are hermetic (relative counters,
		// per-run fixtures) or self-consistent (oracle comparisons).
		t.Logf("admin connect failed — fixture cleanup degraded (fixtures accumulate): %v", err)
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

func fyCounter(t *testing.T, pool *database.Pool, fyID, column string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		fmt.Sprintf(`SELECT %s FROM public.financial_years WHERE id = $1`, column), fyID).Scan(&n); err != nil {
		t.Fatalf("counter %s: %v", column, err)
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

func queryCount(t *testing.T, pool *database.Pool, query string, args ...any) int {
	t.Helper()
	if pool == nil {
		// The app pool can read the same tables — fall back to it so the
		// oracle assertions survive an unavailable admin credential.
		pool = connectPool(t)
		t.Cleanup(pool.Close)
	}
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), query, args...).Scan(&n); err != nil {
		t.Fatalf("count (%s): %v", query, err)
	}
	return n
}

func queryIDs(t *testing.T, pool *database.Pool, query string, args ...any) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), query, args...)
	if err != nil {
		t.Fatalf("ids (%s): %v", query, err)
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatalf("scan id: %v", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("ids iteration: %v", err)
	}
	return ids
}

// imeiSeed makes every test PROCESS use a distinct IMEI range: a run
// killed mid-flight (shell timeout, agent interruption) leaves uncleaned
// fixtures behind, and a fresh process-local counter would generate the
// same IMEIs and collide at fixture setup. Seeding by process start time
// makes cross-process collisions impossible.
var imeiSeed = time.Now().UnixNano() % 10_000_000

var imeiCounter int64

func nextImei() string {
	n := atomic.AddInt64(&imeiCounter, 1)
	return fmt.Sprintf("99%07d%06d", imeiSeed, n)
}

// trdCounter parses the numeric suffix of a PUR-TRD-… bill number.
func trdCounter(t *testing.T, billNumber string) int {
	t.Helper()
	parts := strings.Split(billNumber, "-")
	if len(parts) != 5 || parts[0] != "PUR" || parts[1] != "TRD" {
		t.Fatalf("TRD bill number %q: unexpected shape", billNumber)
	}
	n, err := strconv.Atoi(parts[4])
	if err != nil {
		t.Fatalf("TRD bill number %q: %v", billNumber, err)
	}
	return n
}

func f64(v float64) *float64  { return &v }
func iPtr(v int) *int         { return &v }
func strPtr(v string) *string { return &v }

// wantSaleRejected asserts the exact sale business-rule message (the
// reference contract: P0001 texts pass through verbatim).
func wantSaleRejected(t *testing.T, err error, message string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected rejection %q, got success", message)
	}
	appErr := apperrors.As(err)
	if appErr == nil {
		t.Fatalf("expected an app error, got %v", err)
	}
	if appErr.Code != "SALE_RULE_VIOLATION" {
		t.Fatalf("expected SALE_RULE_VIOLATION, got %s (%s)", appErr.Code, appErr.Message)
	}
	if appErr.Message != message {
		t.Fatalf("message mismatch:\n want: %s\n  got: %s", message, appErr.Message)
	}
}

// wantProformaRejected is the quotation-lifecycle sibling.
func wantProformaRejected(t *testing.T, err error, message string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected rejection %q, got success", message)
	}
	appErr := apperrors.As(err)
	if appErr == nil {
		t.Fatalf("expected an app error, got %v", err)
	}
	if appErr.Code != "PROFORMA_RULE_VIOLATION" {
		t.Fatalf("expected PROFORMA_RULE_VIOLATION, got %s (%s)", appErr.Code, appErr.Message)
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

// fyCounters snapshots the open year's counters so every cleanup can restore
// the baseline exactly (idempotently — LIFO cleanups restore the same values).
type fyCounters struct {
	fyID     string
	sale     int
	purchase int
	proforma int
}

func snapshotFY(t *testing.T, pool *database.Pool, fyID string) fyCounters {
	t.Helper()
	return fyCounters{
		fyID:     fyID,
		sale:     fyCounter(t, pool, fyID, "sale_counter"),
		purchase: fyCounter(t, pool, fyID, "purchase_counter"),
		proforma: fyCounter(t, pool, fyID, "proforma_counter"),
	}
}

func (c fyCounters) restore(ctx context.Context, tx pgx.Tx) error {
	// Restore the snapshot, but never REGRESS below the max live bill
	// number: the purchases package's tests claim purchase numbers
	// concurrently (parallel test packages share this database), and a
	// plain snapshot-write would clobber their live claims mid-flight.
	// GREATEST keeps the counter >= every live bill at all times; once all
	// test bills are deleted, the final cleanup restores the exact
	// baseline (the seeded bills max out at the baseline counters).
	// Convergence restore: the counter equals the max numeric suffix of the
	// LIVE bills. This never regresses below any live claim (a claim's bill
	// exists from its own transaction), and once every test bill is deleted
	// it converges to the seeded baseline exactly — regardless of when the
	// test snapshotted the counters (parallel package tests make the
	// counter transiently non-monotonic, so a snapshot floor can anchor a
	// stale elevation).
	_, err := tx.Exec(ctx, `
                UPDATE public.financial_years f
                   SET sale_counter = COALESCE((
                         SELECT max(CASE WHEN (string_to_array(s.bill_number, '-'))[array_length(string_to_array(s.bill_number, '-'), 1)] ~ '^[0-9]+$' THEN (string_to_array(s.bill_number, '-'))[array_length(string_to_array(s.bill_number, '-'), 1)]::int ELSE NULL END)
                           FROM public.sales s WHERE s.financial_year_id = f.id), 0),
                       purchase_counter = COALESCE((
                         SELECT max(CASE WHEN (string_to_array(p.bill_number, '-'))[array_length(string_to_array(p.bill_number, '-'), 1)] ~ '^[0-9]+$' THEN (string_to_array(p.bill_number, '-'))[array_length(string_to_array(p.bill_number, '-'), 1)]::int ELSE NULL END)
                           FROM public.purchases p WHERE p.financial_year_id = f.id), 0),
                       proforma_counter = COALESCE((
                         SELECT max(CASE WHEN (string_to_array(pi.bill_number, '-'))[array_length(string_to_array(pi.bill_number, '-'), 1)] ~ '^[0-9]+$' THEN (string_to_array(pi.bill_number, '-'))[array_length(string_to_array(pi.bill_number, '-'), 1)]::int ELSE NULL END)
                           FROM public.proforma_invoices pi WHERE pi.financial_year_id = f.id), 0)
                 WHERE f.id = $1`, c.fyID)
	return err
}

// cleanupSale removes a test sale and its WHOLE footprint through the
// maintenance path: message jobs, payment/ledger rows (ledger BEFORE
// payments — otherwise orphaned references break the FY validation's
// payment↔ledger pairing scan), the trade-in graphs of every device the
// sale touched (trade_in rows, hidden PUR-TRD bills, the devices), the sale
// lines, the bill, any passed-in proformas, and the counter restoration.
func cleanupSale(t *testing.T, admin *database.Pool, saleID string, snap fyCounters, proformaIDs ...string) {
	t.Helper()
	if admin == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		// Capture the device graph BEFORE deleting the relationship rows.
		devices := make([]string, 0)
		rows, err := tx.Query(ctx, `
                        SELECT inventory_item_id FROM public.sale_items WHERE sale_id = $1
                         UNION
                        SELECT inventory_item_id FROM public.trade_ins WHERE sale_id = $1`, saleID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			devices = append(devices, id)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		// The hidden acquisition bills linked to those devices.
		hidden := make([]string, 0)
		rows, err = tx.Query(ctx, `
                        SELECT DISTINCT purchase_id FROM public.purchase_items
                         WHERE inventory_item_id = ANY($1::uuid[])`, devices)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			hidden = append(hidden, id)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		// Auto-send intents (sale, hidden bills, the passed-in proformas).
		if _, err := tx.Exec(ctx, `
                        DELETE FROM public.message_jobs
                         WHERE sale_id = $1
                            OR purchase_id = ANY($2::uuid[])
                            OR proforma_id = ANY($3::uuid[])`,
			saleID, hidden, proformaIDs); err != nil {
			return err
		}
		// Ledger rows BEFORE their payments (the pairing scan).
		if _, err := tx.Exec(ctx, `
                        DELETE FROM public.account_transactions
                         WHERE (reference_id = $1::uuid AND reference_type IN ('sale', 'sale_cancelled'))
                            OR (reference_type = 'payment_in' AND reference_id IN
                                (SELECT id FROM public.payments_in WHERE sale_id = $1))
                            OR (reference_type = 'purchase' AND reference_id = ANY($2::uuid[]))`,
			saleID, hidden); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.payments_in WHERE sale_id = $1`, saleID); err != nil {
			return err
		}
		// Sweep every cross-reference on the device graph (a device may be
		// a sold line of this sale AND the trade-in of another test sale).
		if _, err := tx.Exec(ctx, `
                        DELETE FROM public.trade_ins WHERE inventory_item_id = ANY($1::uuid[])`, devices); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
                        DELETE FROM public.purchase_items WHERE inventory_item_id = ANY($1::uuid[])`, devices); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
                        DELETE FROM public.proforma_invoice_items WHERE inventory_item_id = ANY($1::uuid[])`, devices); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.sale_items WHERE sale_id = $1`, saleID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.purchases WHERE id = ANY($1::uuid[])`, hidden); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.inventory_items WHERE id = ANY($1::uuid[])`, devices); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.sales WHERE id = $1`, saleID); err != nil {
			return err
		}
		// The sale row must be gone before its proforma (sales.proforma_id).
		for _, pid := range proformaIDs {
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.proforma_trade_ins WHERE proforma_invoice_id = $1`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.proforma_invoices WHERE id = $1`, pid); err != nil {
				return err
			}
		}
		// Alert maintenance (0067): the deleted fixtures' alert conditions
		// resolve with their sources (the live delete paths maintain them;
		// the cleanup must too — resolve_alert is a no-op when closed).
		if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
			"overdue_receivable:"+saleID); err != nil {
			return err
		}
		for _, d := range devices {
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"old_inventory:"+d); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"aging_trade_in_stock:"+d); err != nil {
				return err
			}
		}
		for _, h := range hidden {
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"overdue_payable:"+h); err != nil {
				return err
			}
		}
		for _, pid := range proformaIDs {
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"old_proforma:"+pid); err != nil {
				return err
			}
		}
		return snap.restore(ctx, tx)
	})
	if err != nil {
		t.Errorf("sale cleanup failed: %v", err)
	}
}

// cleanupProformas removes quotation fixtures standalone.
func cleanupProformas(t *testing.T, admin *database.Pool, snap fyCounters, proformaIDs ...string) {
	t.Helper()
	if admin == nil || len(proformaIDs) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		for _, pid := range proformaIDs {
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.message_jobs WHERE proforma_id = $1`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.proforma_trade_ins WHERE proforma_invoice_id = $1`, pid); err != nil {
				return err
			}
			// A converted proforma may still be referenced by a leftover
			// sale graph — sweep those first (test-fixture sales only).
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.account_transactions
                                 WHERE reference_type IN ('sale', 'sale_cancelled')
                                   AND reference_id IN (SELECT id FROM public.sales WHERE proforma_id = $1)`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.payments_in
                                 WHERE sale_id IN (SELECT id FROM public.sales WHERE proforma_id = $1)`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.trade_ins
                                 WHERE sale_id IN (SELECT id FROM public.sales WHERE proforma_id = $1)`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.sale_items
                                 WHERE sale_id IN (SELECT id FROM public.sales WHERE proforma_id = $1)`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.message_jobs
                                 WHERE sale_id IN (SELECT id FROM public.sales WHERE proforma_id = $1)`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
                                DELETE FROM public.sales WHERE proforma_id = $1`, pid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.proforma_invoices WHERE id = $1`, pid); err != nil {
				return err
			}
		}
		// Alert maintenance (0067): the deleted proformas' alert conditions
		// resolve with their sources (the live void/delete paths maintain
		// them; the cleanup must too).
		for _, pid := range proformaIDs {
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, 'fixture_deleted')`,
				"old_proforma:"+pid); err != nil {
				return err
			}
		}
		return snap.restore(ctx, tx)
	})
	if err != nil {
		t.Errorf("proforma cleanup failed: %v", err)
	}
}

// createStockDevice adds a sellable in-stock device through the inventory
// manual-entry path.
func createStockDevice(t *testing.T, service *inventory.Service, ownerID string) inventory.Record {
	t.Helper()
	record, err := service.Create(context.Background(), ownerID, inventory.CreateInput{
		Brand: "GoSales", Model: "Stock", Imei: nextImei(), RamRom: strPtr("8/128"),
		Color: "Black", PurchasePrice: f64(9000), BaseSellingPrice: f64(12000),
	})
	if err != nil {
		t.Fatalf("stock device fixture: %v", err)
	}
	return record
}

// cleanupDevices removes raw inventory fixtures (and their purchase_items
// debris, if any).
func cleanupDevices(t *testing.T, admin *database.Pool, ids ...string) {
	t.Helper()
	if admin == nil || len(ids) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.purchase_items WHERE inventory_item_id = ANY($1::uuid[])`, ids); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.inventory_items WHERE id = ANY($1::uuid[])`, ids); err != nil {
			return err
		}
		// Alert maintenance (0067): the deleted fixtures' aging conditions
		// resolve with their sources (the inventory create path registered
		// them; resolve_alert is a no-op when closed).
		for _, id := range ids {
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
		t.Errorf("device cleanup failed: %v", err)
	}
}

// saleBase is a valid sale payload for the open year (mutated per case).
func saleBase(t *testing.T, pool *database.Pool, deviceID string) CreateInput {
	return CreateInput{
		PartyID:         firstID(t, pool, `SELECT id FROM public.parties ORDER BY name LIMIT 1`),
		Date:            istToday().Format("2006-01-02"),
		BankAccountID:   firstID(t, pool, `SELECT id FROM public.bank_accounts ORDER BY created_at LIMIT 1`),
		PaymentModeID:   firstID(t, pool, `SELECT id FROM public.payment_modes ORDER BY name LIMIT 1`),
		FinancialYearID: yearIDByStatus(t, pool, "open"),
		Items:           []SaleItemInput{{InventoryItemID: deviceID, SoldPrice: f64(10000)}},
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Creation flows (normal mode + trade-ins + the validation matrix)
// ─────────────────────────────────────────────────────────────────────────────

func TestSalesCreateFlows(t *testing.T) {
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
	snap := snapshotFY(t, pool, openFY)
	openStart, openEnd := yearBounds(t, pool, openFY)
	today := istToday().Format("2006-01-02")

	// ── A. Normal mode: one device, partially paid ───────────────────────────
	deviceA := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceA.ID) })
	input := saleBase(t, pool, deviceA.ID)
	input.Items[0].SoldPrice = f64(10000.5)
	input.Paid = f64(4000)
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("create normal: %v", err)
	}
	wantNumber := fmt.Sprintf("SAL-2026-27-%04d", snap.sale+1)
	if result.BillNumber != wantNumber {
		t.Fatalf("bill number: want %s got %s", wantNumber, result.BillNumber)
	}
	if fyCounter(t, pool, openFY, "sale_counter") != snap.sale+1 {
		t.Fatal("the sale counter must be consumed")
	}
	t.Cleanup(func() { cleanupSale(t, admin, result.SaleID, snap) })

	// The bill row: server-computed arithmetic.
	var total, discount, credit, finalTotal, paid, due float64
	var status string
	var modeID *string
	var proformaID *string
	if err := pool.QueryRow(ctx, `
                SELECT total, discount, trade_in_credit, final_total, paid, due,
                       status, payment_mode_id, proforma_id
                  FROM public.sales WHERE id = $1`, result.SaleID).
		Scan(&total, &discount, &credit, &finalTotal, &paid, &due, &status, &modeID, &proformaID); err != nil {
		t.Fatalf("sale row: %v", err)
	}
	if total != 10000.5 || discount != 0 || credit != 0 || finalTotal != 10000.5 ||
		paid != 4000 || due != 6000.5 || status != "active" || proformaID != nil {
		t.Fatalf("sale row mismatch: total=%v disc=%v credit=%v final=%v paid=%v due=%v status=%s pf=%v",
			total, discount, credit, finalTotal, paid, due, status, proformaID)
	}
	if modeID == nil || *modeID != input.PaymentModeID {
		t.Fatalf("payment mode not recorded: %v", modeID)
	}

	// The line item + the sold device.
	if ids := queryIDs(t, pool,
		`SELECT inventory_item_id FROM public.sale_items WHERE sale_id = $1`, result.SaleID); len(ids) != 1 || ids[0] != deviceA.ID {
		t.Fatalf("sale items: %v", ids)
	}
	var soldPrice float64
	var devStatus string
	if err := pool.QueryRow(ctx, `
                SELECT si.sold_price, i.status FROM public.sale_items si
                  JOIN public.inventory_items i ON i.id = si.inventory_item_id
                 WHERE si.sale_id = $1`, result.SaleID).Scan(&soldPrice, &devStatus); err != nil {
		t.Fatal(err)
	}
	if soldPrice != 10000.5 || devStatus != "sold" {
		t.Fatalf("sold line: price=%v status=%s", soldPrice, devStatus)
	}

	// Paid > 0 → exactly one payment row and one credit ledger row.
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.payments_in WHERE sale_id = $1`, result.SaleID); n != 1 {
		t.Fatalf("payments_in rows: %d", n)
	}
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.account_transactions
                 WHERE reference_type = 'sale' AND reference_id = $1`, result.SaleID); n != 1 {
		t.Fatalf("ledger rows: %d", n)
	}
	var ledgerType string
	var ledgerAmount float64
	if err := pool.QueryRow(ctx, `
                SELECT type, amount FROM public.account_transactions
                 WHERE reference_type = 'sale' AND reference_id = $1`, result.SaleID).
		Scan(&ledgerType, &ledgerAmount); err != nil {
		t.Fatal(err)
	}
	if ledgerType != "credit" || ledgerAmount != 4000 {
		t.Fatalf("ledger row: %s %v", ledgerType, ledgerAmount)
	}

	// Auto-send is off by default (no message_settings row on the baseline).
	if n := queryCount(t, admin,
		`SELECT count(*) FROM public.message_jobs WHERE sale_id = $1`, result.SaleID); n != 0 {
		t.Fatalf("auto-send off by default: %d jobs", n)
	}

	// ── B. Trade-ins: hidden PUR-TRD bills + the arithmetic ──────────────────
	deviceB := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceB.ID) })
	tiImei1, tiImei2 := nextImei(), nextImei()
	inputB := saleBase(t, pool, deviceB.ID)
	inputB.Items[0].SoldPrice = f64(10000)
	inputB.Discount = f64(500)
	inputB.Paid = f64(1000)
	inputB.TradeIns = []TradeInInput{
		{Brand: " GoTrade ", Model: " One ", Imei: tiImei1, RamRom: " 8/256 ", Color: " Red ",
			CreditValue: f64(3000), Mrp: f64(4500)},
		{Brand: "GoTrade", Model: "Two", Imei: tiImei2, RamRom: "12/512", Color: "Blue",
			CreditValue: f64(2000)},
	}
	resultB, err := service.Create(ctx, ownerID, inputB)
	if err != nil {
		t.Fatalf("create with trade-ins: %v", err)
	}
	if resultB.BillNumber != fmt.Sprintf("SAL-2026-27-%04d", snap.sale+2) {
		t.Fatalf("trade-in sale bill number: %s", resultB.BillNumber)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultB.SaleID, snap) })

	// Arithmetic: total 10000, discount 500, credit 5000 → final 4500, paid
	// 1000, due 3500.
	if err := pool.QueryRow(ctx, `
                SELECT total, discount, trade_in_credit, final_total, paid, due
                  FROM public.sales WHERE id = $1`, resultB.SaleID).
		Scan(&total, &discount, &credit, &finalTotal, &paid, &due); err != nil {
		t.Fatal(err)
	}
	if total != 10000 || discount != 500 || credit != 5000 || finalTotal != 4500 || paid != 1000 || due != 3500 {
		t.Fatalf("trade-in arithmetic: total=%v disc=%v credit=%v final=%v paid=%v due=%v",
			total, discount, credit, finalTotal, paid, due)
	}

	// Both counters consumed: one sale + two hidden bills. The sale counter
	// is sales-suite-only (exact delta safe); the purchase counter is shared
	// with the concurrently-running purchases package, so the TRD claims are
	// verified by their own numbers below (race-free — claims serialize on
	// the FY lock and numbers within one transaction are consecutive).
	if fyCounter(t, pool, openFY, "sale_counter") != snap.sale+2 {
		t.Fatal("sale counter after B")
	}

	// This sale's hidden PUR-TRD bills, identified by linkage (not by
	// snapshot-derived numbers, which concurrent packages may shift).
	hiddenBills := queryIDs(t, pool, fmt.Sprintf(`
                SELECT p.bill_number FROM public.purchases p
                  JOIN public.purchase_items pi ON pi.purchase_id = p.id
                  JOIN public.trade_ins ti ON ti.inventory_item_id = pi.inventory_item_id
                 WHERE ti.sale_id = '%s' ORDER BY p.bill_number`, resultB.SaleID))
	if len(hiddenBills) != 2 {
		t.Fatalf("two trade-ins must create exactly two hidden bills: %v", hiddenBills)
	}
	// Claims within one transaction are consecutive (serialized by the FY
	// lock); the absolute values depend on concurrent package claims, so
	// only the consecutiveness is asserted (snapshot comparisons are racy
	// under the parallel-packages counter traffic).
	firstTRD, secondTRD := trdCounter(t, hiddenBills[0]), trdCounter(t, hiddenBills[1])
	if secondTRD != firstTRD+1 {
		t.Fatalf("hidden bill numbering must be consecutive claims: %v", hiddenBills)
	}

	// The hidden bill shape: total = paid = credit, due 0, the sale's party
	// and bank, no payment_mode, no payments_out, no ledger rows.
	var hTotal, hPaid, hDue float64
	var hStatus, hParty, hBank, hDate string
	var hMode *string
	var hFY string
	if err := pool.QueryRow(ctx, `
                SELECT p.total, p.paid, p.due, p.status, p.party_id::text, p.bank_account_id::text,
                       p.payment_mode_id, p.date::text, p.financial_year_id::text
                  FROM public.purchases p WHERE p.bill_number = $1`,
		hiddenBills[0]).Scan(
		&hTotal, &hPaid, &hDue, &hStatus, &hParty, &hBank, &hMode, &hDate, &hFY); err != nil {
		t.Fatal(err)
	}
	if hTotal != 3000 || hPaid != 3000 || hDue != 0 || hStatus != "active" || hMode != nil ||
		hParty != inputB.PartyID || hBank != inputB.BankAccountID || hDate != today || hFY != openFY {
		t.Fatalf("hidden bill shape: total=%v paid=%v due=%v status=%s mode=%v party=%s bank=%s date=%s fy=%s",
			hTotal, hPaid, hDue, hStatus, hMode, hParty, hBank, hDate, hFY)
	}
	// Trade-in devices: in_stock, source trade_in, trimmed identity, prices
	// = credit; trade_ins rows carry credit + mrp. (Ordered by imei, not
	// id: trade_ins ids are random UUIDs, so id order does not track the
	// insertion order; the imeis were drawn in sequence.)
	type tiRow struct {
		Brand, Model, Imei, RamRom, Color, Source, Status string
		PurchasePrice, BasePrice, Credit                  float64
		Mrp                                               *float64
	}
	tis := make([]tiRow, 0)
	rows, err := pool.Query(ctx, `
                SELECT i.brand, i.model, i.imei, i.ram_rom, i.color, i.source, i.status,
                       i.purchase_price, i.base_selling_price, t.credit_value, t.mrp
                  FROM public.trade_ins t
                  JOIN public.inventory_items i ON i.id = t.inventory_item_id
                 WHERE t.sale_id = $1 ORDER BY i.imei`, resultB.SaleID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var r tiRow
		if err := rows.Scan(&r.Brand, &r.Model, &r.Imei, &r.RamRom, &r.Color, &r.Source, &r.Status,
			&r.PurchasePrice, &r.BasePrice, &r.Credit, &r.Mrp); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		tis = append(tis, r)
	}
	rows.Close()
	if len(tis) != 2 {
		t.Fatalf("trade-in rows: %d", len(tis))
	}
	if tis[0].Brand != "GoTrade" || tis[0].Model != "One" || tis[0].Imei != tiImei1 ||
		tis[0].RamRom != "8/256" || tis[0].Color != "Red" || tis[0].Source != "trade_in" ||
		tis[0].Status != "in_stock" || tis[0].PurchasePrice != 3000 || tis[0].BasePrice != 3000 ||
		tis[0].Credit != 3000 || tis[0].Mrp == nil || *tis[0].Mrp != 4500 {
		t.Fatalf("trade-in device 1: %+v", tis[0])
	}
	if tis[1].Credit != 2000 || tis[1].Mrp != nil {
		t.Fatalf("trade-in device 2: %+v", tis[1])
	}
	// Hidden bills move no money.
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.payments_out po
                  JOIN public.purchase_items pi ON pi.purchase_id = po.purchase_id
                  JOIN public.trade_ins ti ON ti.inventory_item_id = pi.inventory_item_id
                 WHERE ti.sale_id = $1`, resultB.SaleID); n != 0 {
		t.Fatalf("hidden bills must have no payments_out: %d", n)
	}
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.account_transactions a
                  JOIN public.purchase_items pi ON pi.purchase_id = a.reference_id
                 WHERE a.reference_type = 'purchase'
                   AND pi.inventory_item_id IN
                       (SELECT inventory_item_id FROM public.trade_ins WHERE sale_id = $1)`,
		resultB.SaleID); n != 0 {
		t.Fatalf("hidden bills must have no ledger rows: %d", n)
	}

	// ── C. Zero paid → no fictitious money movement ──────────────────────────
	deviceC := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceC.ID) })
	inputC := saleBase(t, pool, deviceC.ID)
	inputC.Paid = nil
	resultC, err := service.Create(ctx, ownerID, inputC)
	if err != nil {
		t.Fatalf("create unpaid: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultC.SaleID, snap) })
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.payments_in WHERE sale_id = $1`, resultC.SaleID); n != 0 {
		t.Fatalf("zero paid must not move money: %d", n)
	}
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.account_transactions
                 WHERE reference_type = 'sale' AND reference_id = $1`, resultC.SaleID); n != 0 {
		t.Fatalf("zero paid must not write ledger rows: %d", n)
	}

	// The max(0, …) floor: credit + discount exceeding the total.
	inputFloor := saleBase(t, pool, deviceC.ID) // deviceC is sold now → unavailable; use a fresh one
	_ = inputFloor
	deviceD := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceD.ID) })
	inputD := saleBase(t, pool, deviceD.ID)
	inputD.Items[0].SoldPrice = f64(1000)
	inputD.Discount = f64(500)
	inputD.Paid = nil
	inputD.TradeIns = []TradeInInput{{
		Brand: "GoTrade", Model: "Floor", Imei: nextImei(), RamRom: "4/64",
		Color: "Black", CreditValue: f64(3000),
	}}
	resultD, err := service.Create(ctx, ownerID, inputD)
	if err != nil {
		t.Fatalf("create floor: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultD.SaleID, snap) })
	if err := pool.QueryRow(ctx,
		`SELECT final_total, paid, due FROM public.sales WHERE id = $1`, resultD.SaleID).
		Scan(&finalTotal, &paid, &due); err != nil {
		t.Fatal(err)
	}
	if finalTotal != 0 || paid != 0 || due != 0 {
		t.Fatalf("floor arithmetic: final=%v paid=%v due=%v", finalTotal, paid, due)
	}

	// ── D. The validation matrix (exact reference texts) ─────────────────────
	reject := func(name string, mutate func(in *CreateInput), message string) {
		t.Helper()
		in := saleBase(t, pool, deviceC.ID)
		mutate(&in)
		_, err := service.Create(ctx, ownerID, in)
		wantSaleRejected(t, err, message)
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
		"A sale requires at least one item")
	reject("negative sold price", func(in *CreateInput) { in.Items[0].SoldPrice = f64(-1) },
		"Sold price cannot be negative")
	reject("unknown party", func(in *CreateInput) {
		in.PartyID = "00000000-0000-4000-8000-000000000000"
	}, "Customer not found")
	reject("unknown bank", func(in *CreateInput) {
		in.BankAccountID = "00000000-0000-4000-8000-000000000000"
	}, "Bank account not found")
	reject("unknown mode", func(in *CreateInput) {
		in.PaymentModeID = "00000000-0000-4000-8000-000000000000"
	}, "Payment mode not found")
	reject("negative discount", func(in *CreateInput) { in.Discount = f64(-1) },
		"Discount cannot be negative")
	reject("double sell", func(in *CreateInput) {
		in.Items = []SaleItemInput{
			{InventoryItemID: deviceC.ID, SoldPrice: f64(100)},
			{InventoryItemID: deviceC.ID, SoldPrice: f64(200)},
		}
	}, "The same device cannot be sold twice")
	// deviceC is sold by sale C above → unavailable.
	reject("unavailable device", func(in *CreateInput) {},
		"One or more selected items are no longer available in stock.")
	// A baseline in-stock device referenced twice with a missing second
	// device — distinct check fires first.
	reject("double sell unknown device", func(in *CreateInput) {
		stock := firstID(t, pool, `SELECT id FROM public.inventory_items WHERE status = 'in_stock' AND source = 'purchase' LIMIT 1`)
		in.Items = []SaleItemInput{
			{InventoryItemID: stock, SoldPrice: f64(100)},
			{InventoryItemID: stock, SoldPrice: f64(200)},
		}
	}, "The same device cannot be sold twice")

	// The trade-in and paid guards run AFTER the availability guard in the
	// reference order (availability precedes trade-in/paid validation), so
	// those cases need a base device that is still in stock — the sold
	// deviceC base would trip the availability guard first. Every case
	// below is rejected before any write, so the shared device never
	// leaves stock.
	stockBase := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, stockBase.ID) })
	rejectInStock := func(name string, mutate func(in *CreateInput), message string) {
		t.Helper()
		in := saleBase(t, pool, stockBase.ID)
		mutate(&in)
		_, err := service.Create(ctx, ownerID, in)
		wantSaleRejected(t, err, message)
	}

	// Trade-in field cascade (in order: brand → model → IMEI → RAM/ROM → color).
	rejectInStock("trade-in brand required", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "  ", Model: "M", Imei: nextImei(), RamRom: "8/128", Color: "Red", CreditValue: f64(1)}}
	}, "Trade-in brand is required")
	rejectInStock("trade-in model required", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "", Imei: nextImei(), RamRom: "8/128", Color: "Red", CreditValue: f64(1)}}
	}, "Trade-in model is required")
	rejectInStock("trade-in IMEI required", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "M", Imei: " ", RamRom: "8/128", Color: "Red", CreditValue: f64(1)}}
	}, "Trade-in IMEI is required")
	rejectInStock("trade-in RAM/ROM required", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "M", Imei: nextImei(), RamRom: "", Color: "Red", CreditValue: f64(1)}}
	}, "Trade-in RAM/ROM is required")
	rejectInStock("trade-in color required", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "M", Imei: nextImei(), RamRom: "8/128", Color: " ", CreditValue: f64(1)}}
	}, "Trade-in color is required")
	badImei := "12345abc"
	rejectInStock("trade-in bad IMEI", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "M", Imei: badImei, RamRom: "8/128", Color: "Red", CreditValue: f64(1)}}
	}, fmt.Sprintf("Trade-in IMEI %s is invalid: it must be exactly 15 digits", badImei))
	rejectInStock("trade-in negative credit", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "M", Imei: nextImei(), RamRom: "8/128", Color: "Red", CreditValue: f64(-1)}}
	}, "Trade-in credit value cannot be negative")
	rejectInStock("trade-in negative mrp", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "M", Imei: nextImei(), RamRom: "8/128", Color: "Red", CreditValue: f64(1), Mrp: f64(-2)}}
	}, "Trade-in MRP cannot be negative")
	dupImei := nextImei()
	rejectInStock("duplicate trade-in IMEI", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{
			{Brand: "B", Model: "M", Imei: dupImei, RamRom: "8/128", Color: "Red", CreditValue: f64(1)},
			{Brand: "B", Model: "M2", Imei: dupImei, RamRom: "8/128", Color: "Red", CreditValue: f64(1)},
		}
	}, fmt.Sprintf("Duplicate trade-in IMEI in the request: %s", dupImei))
	// An IMEI already in stock anywhere (the baseline iPhone 11).
	inStockImei := firstID(t, pool,
		`SELECT imei FROM public.inventory_items WHERE status = 'in_stock' AND source = 'trade_in' LIMIT 1`)
	rejectInStock("trade-in IMEI in stock", func(in *CreateInput) {
		in.TradeIns = []TradeInInput{{Brand: "B", Model: "M", Imei: inStockImei, RamRom: "8/128", Color: "Red", CreditValue: f64(1)}}
	}, fmt.Sprintf("Trade-In IMEI %s already in stock in the system.", inStockImei))
	rejectInStock("paid negative", func(in *CreateInput) { in.Paid = f64(-1) },
		"Paid amount cannot be negative")
	rejectInStock("paid exceeds final", func(in *CreateInput) { in.Paid = f64(999999) },
		"Paid amount cannot exceed the final total")

	// Go-side shape guards.
	_, err = service.Create(ctx, ownerID, CreateInput{})
	wantCode(t, err, "API_REQUEST_INVALID")
	bad := saleBase(t, pool, deviceC.ID)
	bad.PartyID = "not-a-uuid"
	_, err = service.Create(ctx, ownerID, bad)
	wantCode(t, err, "API_REQUEST_INVALID")
	bad = saleBase(t, pool, deviceC.ID)
	bad.Items[0].SoldPrice = nil
	_, err = service.Create(ctx, ownerID, bad)
	wantCode(t, err, "API_REQUEST_INVALID")
	// Unknown financial year: the claim helper's friendly 404.
	bad = saleBase(t, pool, deviceC.ID)
	bad.FinancialYearID = "00000000-0000-4000-8000-000000000000"
	_, err = service.Create(ctx, ownerID, bad)
	wantCode(t, err, "FINANCIAL_YEAR_NOT_FOUND")

	// ── E. Atomicity: a failed sale consumes no counters, leaves no rows ─────
	salePre := fyCounter(t, pool, openFY, "sale_counter")
	purPre := fyCounter(t, pool, openFY, "purchase_counter")
	failInput := saleBase(t, pool, deviceC.ID) // deviceC is sold → guard fires
	failInput.TradeIns = []TradeInInput{{
		Brand: "GoTrade", Model: "Atomic", Imei: nextImei(), RamRom: "8/128",
		Color: "Black", CreditValue: f64(1000),
	}}
	if _, err := service.Create(ctx, ownerID, failInput); err == nil {
		t.Fatal("unavailable-device sale must fail")
	}
	if fyCounter(t, pool, openFY, "sale_counter") != salePre ||
		fyCounter(t, pool, openFY, "purchase_counter") != purPre {
		t.Fatal("a failed sale must consume NO counters")
	}

	// ── F. Concurrency: one device, two competing sales ─────────────────────
	raceDevice := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, raceDevice.ID) })
	raceInput := func() CreateInput {
		in := saleBase(t, pool, raceDevice.ID)
		in.Paid = nil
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
		t.Fatalf("exactly ONE competing sale must succeed, got %d (%v)", succeeded, results)
	}
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.sale_items WHERE inventory_item_id = $1`, raceDevice.ID); n != 1 {
		t.Fatalf("the device must end up on exactly ONE sale, got %d", n)
	}
	winnerSale := firstID(t, pool, fmt.Sprintf(
		`SELECT sale_id FROM public.sale_items WHERE inventory_item_id = '%s'`, raceDevice.ID))
	t.Cleanup(func() { cleanupSale(t, admin, winnerSale, snap) })

	_ = upcomingFY
}

// ─────────────────────────────────────────────────────────────────────────────
// Proforma conversion (create_sale's proforma mode)
// ─────────────────────────────────────────────────────────────────────────────

func TestSalesProformaConversion(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	snap := snapshotFY(t, pool, openFY)

	// ── A. Happy path: quote one device + a proposed trade-in, then convert ──
	device := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device.ID) })
	otherParty := firstID(t, pool, `SELECT id FROM public.parties ORDER BY name OFFSET 1 LIMIT 1`)
	pf, err := service.CreateProforma(ctx, ownerID, CreateProformaInput{
		FinancialYearID: openFY,
		PartyID:         otherParty, // distinct from saleBase's first party
		Date:            istToday().Format("2006-01-02"),
		Discount:        f64(250),
		Items:           []ProformaItemInput{{InventoryItemID: device.ID, Rate: f64(15500)}},
		TradeIns:        []ProformaTradeInInput{{Description: "Old phone", Qty: iPtr(2), Rate: f64(500)}},
	})
	if err != nil {
		t.Fatalf("proforma fixture: %v", err)
	}
	if pf.BillNumber != fmt.Sprintf("PI-2026-27-%04d", snap.proforma+1) {
		t.Fatalf("proforma bill number: %s", pf.BillNumber)
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf.ProformaID) })

	quotedIDs := queryIDs(t, pool,
		`SELECT id FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1 ORDER BY id`, pf.ProformaID)
	if len(quotedIDs) != 1 {
		t.Fatalf("quoted lines: %v", quotedIDs)
	}

	// The conversion: payload carries a decoy party/price — the commercial
	// content must come from the quotation.
	conv := CreateInput{
		ProformaID:    pf.ProformaID,
		Date:          istToday().Format("2006-01-02"),
		Paid:          f64(5000),
		BankAccountID: firstID(t, pool, `SELECT id FROM public.bank_accounts ORDER BY created_at LIMIT 1`),
		PaymentModeID: firstID(t, pool, `SELECT id FROM public.payment_modes ORDER BY name LIMIT 1`),
		Items: []SaleItemInput{{
			ProformaItemID:  quotedIDs[0],
			InventoryItemID: device.ID,
			SoldPrice:       f64(1), // decoy — the quoted value must win
		}},
		TradeIns: []TradeInInput{{
			Brand: "GoTrade", Model: "Converted", Imei: nextImei(), RamRom: "8/128",
			Color: "Black", CreditValue: f64(1000),
		}},
	}
	result, err := service.Create(ctx, ownerID, conv)
	if err != nil {
		t.Fatalf("convert: %v", err)
	}
	if result.BillNumber != fmt.Sprintf("SAL-2026-27-%04d", snap.sale+1) {
		t.Fatalf("converted sale bill number: %s", result.BillNumber)
	}
	t.Cleanup(func() { cleanupSale(t, admin, result.SaleID, snap, pf.ProformaID) })

	// The quotation's detail response now carries the converted-sale link
	// (§43 — the narrow server-side lifecycle read).
	after, err := service.ViewProforma(ctx, pf.ProformaID)
	if err != nil {
		t.Fatalf("re-read proforma: %v", err)
	}
	if after.ConvertedSale == nil || after.ConvertedSale.ID != result.SaleID ||
		after.ConvertedSale.BillNumber != result.BillNumber ||
		after.ConvertedSale.Status != "active" {
		t.Fatalf("converted_sale embed: %+v", after.ConvertedSale)
	}

	// The sale row: quoted total, the PROFORMA's party and discount, the
	// conversion trade-in credit; proforma_id links back.
	var total, discount, credit, finalTotal, paid, due float64
	var saleParty, salePF, saleFY string
	if err := pool.QueryRow(ctx, `
                SELECT total, discount, trade_in_credit, final_total, paid, due,
                       party_id::text, proforma_id::text, financial_year_id::text
                  FROM public.sales WHERE id = $1`, result.SaleID).
		Scan(&total, &discount, &credit, &finalTotal, &paid, &due, &saleParty, &salePF, &saleFY); err != nil {
		t.Fatal(err)
	}
	if total != 15500 || discount != 250 || credit != 1000 || finalTotal != 14250 ||
		paid != 5000 || due != 9250 || saleParty != otherParty || salePF != pf.ProformaID || saleFY != openFY {
		t.Fatalf("converted sale row: total=%v disc=%v credit=%v final=%v paid=%v due=%v party=%s pf=%s fy=%s",
			total, discount, credit, finalTotal, paid, due, saleParty, salePF, saleFY)
	}
	// The sold price is the QUOTED value.
	var soldPrice float64
	if err := pool.QueryRow(ctx, `
                SELECT sold_price FROM public.sale_items WHERE sale_id = $1`, result.SaleID).
		Scan(&soldPrice); err != nil {
		t.Fatal(err)
	}
	if soldPrice != 15500 {
		t.Fatalf("quoted price snapshot: %v", soldPrice)
	}
	// The quotation is converted.
	var pfStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.proforma_invoices WHERE id = $1`, pf.ProformaID).Scan(&pfStatus); err != nil {
		t.Fatal(err)
	}
	if pfStatus != "converted" {
		t.Fatalf("proforma status: %s", pfStatus)
	}

	// ── B. The conversion guard set (exact texts) ────────────────────────────
	_, err = service.Create(ctx, ownerID, conv)
	wantSaleRejected(t, err, "Only an active proforma can be converted (current status: converted)")

	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID:    "00000000-0000-4000-8000-000000000000",
		Date:          istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items:         []SaleItemInput{{ProformaItemID: quotedIDs[0], InventoryItemID: device.ID}},
	})
	wantSaleRejected(t, err, "Proforma not found")

	// Count mismatch (in-stock fixtures — the availability guard must
	// not preempt the count/coverage checks).
	pf2Device := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, pf2Device.ID) })
	pf2, err := service.CreateProforma(ctx, ownerID, CreateProformaInput{
		FinancialYearID: openFY,
		PartyID:         otherParty,
		Date:            istToday().Format("2006-01-02"),
		Items: []ProformaItemInput{
			{InventoryItemID: pf2Device.ID, Rate: f64(100)},
		},
	})
	if err != nil {
		t.Fatalf("proforma 2 fixture: %v", err)
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf2.ProformaID) })
	// A one-line proforma: converting with an empty fulfillment list hits
	// the count check first (expected 1, got 0).
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf2.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID, Items: nil,
	})
	wantSaleRejected(t, err, "Every quoted item must be fulfilled to convert the proforma (expected 1, got 0)")

	// Count mismatch with a duplicate fulfillment: one quoted line, two
	// payload items. The reference checks the COUNT first, so the count
	// message fires (not the coverage one).
	pf3Device := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, pf3Device.ID) })
	pf3, err := service.CreateProforma(ctx, ownerID, CreateProformaInput{
		FinancialYearID: openFY,
		PartyID:         otherParty,
		Date:            istToday().Format("2006-01-02"),
		Items: []ProformaItemInput{
			{InventoryItemID: pf3Device.ID, Rate: f64(100)},
		},
	})
	if err != nil {
		t.Fatalf("proforma 3 fixture: %v", err)
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf3.ProformaID) })
	quoted3 := queryIDs(t, pool,
		`SELECT id FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pf3.ProformaID)
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf3.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items: []SaleItemInput{
			{ProformaItemID: quoted3[0], InventoryItemID: pf3Device.ID},
			{ProformaItemID: quoted3[0], InventoryItemID: pf3Device.ID},
		},
	})
	wantSaleRejected(t, err, "Every quoted item must be fulfilled to convert the proforma (expected 1, got 2)")

	// Coverage one-to-one with the RIGHT count: two quoted lines, two
	// payload items — but both fulfillments point at the SAME quoted line.
	pf6Device1 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, pf6Device1.ID) })
	pf6Device2 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, pf6Device2.ID) })
	pf6, err := service.CreateProforma(ctx, ownerID, CreateProformaInput{
		FinancialYearID: openFY,
		PartyID:         otherParty,
		Date:            istToday().Format("2006-01-02"),
		Items: []ProformaItemInput{
			{InventoryItemID: pf6Device1.ID, Rate: f64(100)},
			{InventoryItemID: pf6Device2.ID, Rate: f64(200)},
		},
	})
	if err != nil {
		t.Fatalf("proforma 6 fixture: %v", err)
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf6.ProformaID) })
	quoted6 := queryIDs(t, pool,
		`SELECT id FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pf6.ProformaID)
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf6.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items: []SaleItemInput{
			{ProformaItemID: quoted6[0], InventoryItemID: pf6Device1.ID},
			{ProformaItemID: quoted6[0], InventoryItemID: pf6Device2.ID},
		},
	})
	wantSaleRejected(t, err, "Each quoted item must be fulfilled exactly once")

	// A quoted line of ANOTHER proforma.
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf2.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items:         []SaleItemInput{{ProformaItemID: quoted3[0], InventoryItemID: pf2Device.ID}},
	})
	wantSaleRejected(t, err, fmt.Sprintf("Quoted item %s does not belong to this proforma", quoted3[0]))

	// Substitution: quote a fresh device, fulfill with a different one.
	fresh1 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, fresh1.ID) })
	fresh2 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, fresh2.ID) })
	pf4, err := service.CreateProforma(ctx, ownerID, CreateProformaInput{
		FinancialYearID: openFY,
		PartyID:         otherParty,
		Date:            istToday().Format("2006-01-02"),
		Items:           []ProformaItemInput{{InventoryItemID: fresh1.ID, Rate: f64(5000)}},
	})
	if err != nil {
		t.Fatalf("proforma 4 fixture: %v", err)
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf4.ProformaID) })
	quoted4 := queryIDs(t, pool,
		`SELECT id FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pf4.ProformaID)
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf4.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items:         []SaleItemInput{{ProformaItemID: quoted4[0], InventoryItemID: fresh2.ID}},
	})
	wantSaleRejected(t, err, "Quoted device cannot be substituted with another inventory item")

	// Quoted device no longer available (sold meanwhile — mark it sold
	// through the app role with the owner's permission context; a real
	// second sale would consume a bill number).
	if err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE public.inventory_items SET status = 'sold' WHERE id = $1`, fresh1.ID)
		return err
	}); err != nil {
		t.Fatalf("sold-quoted-device fixture: %v", err)
	}
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf4.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items:         []SaleItemInput{{ProformaItemID: quoted4[0], InventoryItemID: fresh1.ID}},
	})
	wantSaleRejected(t, err, "One or more selected items are no longer available in stock.")
	// Restore availability so the qty case below exercises only the qty rule.
	if err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE public.inventory_items SET status = 'in_stock' WHERE id = $1`, fresh1.ID)
		return err
	}); err != nil {
		t.Fatalf("restore-quoted-device fixture: %v", err)
	}

	// qty ≠ 1 (a legacy multi-quantity line — constructed through the app
	// role's permitted write shapes: delete + reinsert with qty 2).
	var qty2ID string
	if err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.proforma_invoice_items WHERE id = $1`, quoted4[0]); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.proforma_invoice_items
                               (id, proforma_invoice_id, inventory_item_id, description, qty, rate, discount, value)
                        VALUES (gen_random_uuid(), $1, $2, NULL, 2, 5000, 0, 10000)
                        RETURNING id`, pf4.ProformaID, fresh1.ID).Scan(&qty2ID)
	}); err != nil {
		t.Fatalf("qty fixture: %v", err)
	}
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf4.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items:         []SaleItemInput{{ProformaItemID: qty2ID, InventoryItemID: fresh1.ID}},
	})
	wantSaleRejected(t, err, "Quoted lines with a quantity other than 1 cannot be converted — edit the quotation first")

	// 'Proforma has no items to convert' (an emptied quotation).
	pf5, err := service.CreateProforma(ctx, ownerID, CreateProformaInput{
		FinancialYearID: openFY,
		PartyID:         otherParty,
		Date:            istToday().Format("2006-01-02"),
		Items:           []ProformaItemInput{{InventoryItemID: fresh1.ID, Rate: f64(5000)}},
	})
	if err != nil {
		t.Fatalf("proforma 5 fixture: %v", err)
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf5.ProformaID) })
	if err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx,
			`DELETE FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pf5.ProformaID)
		return err
	}); err != nil {
		t.Fatalf("empty-quotation fixture: %v", err)
	}
	_, err = service.Create(ctx, ownerID, CreateInput{
		ProformaID: pf5.ProformaID, Date: istToday().Format("2006-01-02"),
		BankAccountID: conv.BankAccountID,
		Items:         []SaleItemInput{{ProformaItemID: quoted4[0], InventoryItemID: fresh1.ID}},
	})
	wantSaleRejected(t, err, "Proforma has no items to convert")

	// Nothing above may have consumed counters.
	if fyCounter(t, pool, openFY, "sale_counter") != snap.sale+1 {
		t.Fatal("rejected conversions must consume no sale counter")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// update_sale
// ─────────────────────────────────────────────────────────────────────────────

func TestSalesUpdate(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	snap := snapshotFY(t, pool, openFY)
	openStart, openEnd := yearBounds(t, pool, openFY)

	device1 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device1.ID) })
	device2 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device2.ID) })

	input := saleBase(t, pool, device1.ID)
	input.Items = []SaleItemInput{
		{InventoryItemID: device1.ID, SoldPrice: f64(10000)},
		{InventoryItemID: device2.ID, SoldPrice: f64(8000)},
	}
	input.Discount = f64(500)
	input.Paid = f64(5000)
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("fixture sale: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, result.SaleID, snap) })
	itemIDs := queryIDs(t, pool,
		`SELECT id FROM public.sale_items WHERE sale_id = $1 ORDER BY id`, result.SaleID)
	if len(itemIDs) != 2 {
		t.Fatalf("fixture items: %v", itemIDs)
	}

	// ── A. Re-price + re-date + re-discount ──────────────────────────────────
	newDate := istToday().AddDate(0, 0, 1).Format("2006-01-02")
	err = service.Update(ctx, ownerID, UpdateInput{
		SaleID: result.SaleID,
		Date:   newDate,
		Items: []UpdateItemInput{
			{SaleItemID: itemIDs[0], SoldPrice: f64(12000)},
			{SaleItemID: itemIDs[1], SoldPrice: f64(9000)},
		},
		Discount: f64(1000),
	})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	var total, discount, finalTotal, paid, due float64
	var date string
	if err := pool.QueryRow(ctx, `
                SELECT total, discount, final_total, paid, due, date::text
                  FROM public.sales WHERE id = $1`, result.SaleID).
		Scan(&total, &discount, &finalTotal, &paid, &due, &date); err != nil {
		t.Fatal(err)
	}
	if total != 21000 || discount != 1000 || finalTotal != 20000 || paid != 5000 || due != 15000 || date != newDate {
		t.Fatalf("updated header: total=%v disc=%v final=%v paid=%v due=%v date=%s",
			total, discount, finalTotal, paid, due, date)
	}
	var p0, p1 float64
	if err := pool.QueryRow(ctx, `
                SELECT sold_price FROM public.sale_items WHERE id = $1`, itemIDs[0]).Scan(&p0); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `
                SELECT sold_price FROM public.sale_items WHERE id = $1`, itemIDs[1]).Scan(&p1); err != nil {
		t.Fatal(err)
	}
	if p0 != 12000 || p1 != 9000 {
		t.Fatalf("updated prices: %v %v", p0, p1)
	}

	// ── B. The guard set (exact texts) ───────────────────────────────────────
	update := func(mutate func(in *UpdateInput)) error {
		in := UpdateInput{
			SaleID: result.SaleID,
			Date:   istToday().Format("2006-01-02"),
			Items: []UpdateItemInput{
				{SaleItemID: itemIDs[0], SoldPrice: f64(12000)},
				{SaleItemID: itemIDs[1], SoldPrice: f64(9000)},
			},
		}
		mutate(&in)
		return service.Update(ctx, ownerID, in)
	}
	err = update(func(in *UpdateInput) { in.Items[1].SoldPrice = f64(-5) })
	wantSaleRejected(t, err, "Sold price cannot be negative")
	err = update(func(in *UpdateInput) { in.Discount = f64(-1) })
	wantSaleRejected(t, err, "Discount cannot be negative")
	err = update(func(in *UpdateInput) { in.Date = openStart.AddDate(0, 0, -1).Format("2006-01-02") })
	wantSaleRejected(t, err, fmt.Sprintf("Date must be within the financial year (%s to %s)",
		openStart.Format("2006-01-02"), openEnd.Format("2006-01-02")))
	err = update(func(in *UpdateInput) { in.Date = openEnd.AddDate(0, 0, 1).Format("2006-01-02") })
	wantSaleRejected(t, err, fmt.Sprintf("Date must be within the financial year (%s to %s)",
		openStart.Format("2006-01-02"), openEnd.Format("2006-01-02")))
	// Count mismatch (one line omitted).
	err = update(func(in *UpdateInput) { in.Items = in.Items[:1] })
	wantSaleRejected(t, err, "The sale items cannot be added or removed here — every item must be priced")
	// Non-member line id.
	stranger := firstID(t, pool, `SELECT id FROM public.sale_items LIMIT 1`)
	err = update(func(in *UpdateInput) { in.Items[1].SaleItemID = stranger })
	wantSaleRejected(t, err, fmt.Sprintf("Sale item %s does not belong to this sale", stranger))
	// final < paid — with the reference's money_text formatting.
	err = update(func(in *UpdateInput) {
		in.Items[0].SoldPrice = f64(1000)
		in.Items[1].SoldPrice = f64(1000)
		in.Discount = nil
	})
	wantSaleRejected(t, err,
		"New total (2000.00 Rs.) cannot be less than the already-received payment (5000.00 Rs.).")

	// Unknown and closed-year sales.
	err = service.Update(ctx, ownerID, UpdateInput{
		SaleID: "00000000-0000-4000-8000-000000000000",
		Date:   istToday().Format("2006-01-02"),
	})
	wantSaleRejected(t, err, "Sale not found")
	closedSale := firstID(t, pool,
		`SELECT id FROM public.sales WHERE bill_number = 'SAL-2025-26-0001'`)
	err = service.Update(ctx, ownerID, UpdateInput{
		SaleID: closedSale,
		Date:   "2025-06-01",
	})
	wantSaleRejected(t, err, "Cannot edit a sale in a closed financial year")

	// Cancelled sale.
	if _, err := service.Cancel(ctx, ownerID, result.SaleID); err != nil {
		t.Fatalf("cancel fixture: %v", err)
	}
	err = update(func(in *UpdateInput) {})
	wantSaleRejected(t, err, "Only an active sale can be edited")

	// Malformed ids are the shape guard.
	err = service.Update(ctx, ownerID, UpdateInput{SaleID: "not-a-uuid", Date: istToday().Format("2006-01-02")})
	wantCode(t, err, "SALE_NOT_FOUND")
}

// ─────────────────────────────────────────────────────────────────────────────
// cancel_sale
// ─────────────────────────────────────────────────────────────────────────────

func TestSalesCancel(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	snap := snapshotFY(t, pool, openFY)
	today := istToday().Format("2006-01-02")

	// ── A. Happy path: paid sale, no trade-ins ───────────────────────────────
	device := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device.ID) })
	input := saleBase(t, pool, device.ID)
	input.Paid = f64(4000)
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("fixture sale: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, result.SaleID, snap) })

	cancelResult, err := service.Cancel(ctx, ownerID, result.SaleID)
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if len(cancelResult.Resold) != 0 {
		t.Fatalf("no-trade-in cancel must return no resold entries: %+v", cancelResult.Resold)
	}
	var status string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.sales WHERE id = $1`, result.SaleID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "cancelled" {
		t.Fatalf("sale status: %s", status)
	}
	// The device is back in stock.
	var devStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.inventory_items WHERE id = $1`, device.ID).Scan(&devStatus); err != nil {
		t.Fatal(err)
	}
	if devStatus != "in_stock" {
		t.Fatalf("device status after cancel: %s", devStatus)
	}
	// The payment reversal: one debit ledger row, dated the clamped business
	// date, referencing the sale, no payment mode.
	var revType, revRef string
	var revAmount float64
	var revDate string
	var revMode *string
	var revFY string
	if err := pool.QueryRow(ctx, `
                SELECT type, reference_type, amount, date::text, payment_mode_id, financial_year_id::text
                  FROM public.account_transactions
                 WHERE reference_type = 'sale_cancelled' AND reference_id = $1`, result.SaleID).
		Scan(&revType, &revRef, &revAmount, &revDate, &revMode, &revFY); err != nil {
		t.Fatal(err)
	}
	if revType != "debit" || revRef != "sale_cancelled" || revAmount != 4000 ||
		revDate != today || revMode != nil || revFY != openFY {
		t.Fatalf("reversal ledger row: %s %s %v %s %v %s", revType, revRef, revAmount, revDate, revMode, revFY)
	}
	// The payment row itself stays (history).
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.payments_in WHERE sale_id = $1`, result.SaleID); n != 1 {
		t.Fatalf("payments_in after cancel: %d", n)
	}

	// Guards on the now-cancelled sale.
	_, err = service.Cancel(ctx, ownerID, result.SaleID)
	wantSaleRejected(t, err, "Only an active sale can be cancelled")
	_, err = service.Cancel(ctx, ownerID, "00000000-0000-4000-8000-000000000000")
	wantSaleRejected(t, err, "Sale not found")
	closedSale := firstID(t, pool,
		`SELECT id FROM public.sales WHERE bill_number = 'SAL-2025-26-0001'`)
	_, err = service.Cancel(ctx, ownerID, closedSale)
	wantSaleRejected(t, err, "Cannot cancel a sale in a closed financial year")

	// ── B. Trade-in still in stock: the full reversal branch ─────────────────
	deviceB := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceB.ID) })
	inputB := saleBase(t, pool, deviceB.ID)
	inputB.TradeIns = []TradeInInput{{
		Brand: "GoTrade", Model: "StillStock", Imei: nextImei(), RamRom: "8/128",
		Color: "Black", CreditValue: f64(2500), Mrp: f64(4000),
	}}
	resultB, err := service.Create(ctx, ownerID, inputB)
	if err != nil {
		t.Fatalf("trade-in sale fixture: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultB.SaleID, snap) })
	// The trade-in device id must be captured BEFORE the cancel: the
	// full-reversal branch deletes the trade_in row (and the device), so
	// it can no longer be looked up afterwards.
	tiDevice := firstID(t, pool, fmt.Sprintf(
		`SELECT inventory_item_id FROM public.trade_ins WHERE sale_id = '%s'`, resultB.SaleID))
	cancelB, err := service.Cancel(ctx, ownerID, resultB.SaleID)
	if err != nil {
		t.Fatalf("cancel trade-in sale: %v", err)
	}
	if len(cancelB.Resold) != 0 {
		t.Fatalf("in-stock trade-in must fully reverse: %+v", cancelB.Resold)
	}
	// The whole hidden graph is gone.
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.trade_ins WHERE sale_id = $1`, resultB.SaleID); n != 0 {
		t.Fatalf("trade_in row must be deleted: %d", n)
	}
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.inventory_items WHERE id = $1`, tiDevice); n != 0 {
		t.Fatal("the trade-in device must be deleted")
	}
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.purchase_items WHERE inventory_item_id = $1`, tiDevice); n != 0 {
		t.Fatal("the hidden bill line must be deleted")
	}
	if n := queryCount(t, pool, `
                SELECT count(*) FROM public.purchases p
                 WHERE p.id IN (SELECT purchase_id FROM public.purchase_items WHERE inventory_item_id = $1)`,
		tiDevice); n != 0 {
		t.Fatal("the hidden bill must be deleted")
	}

	// ── C. The resold branch: trade-in device sold on a second sale ──────────
	deviceC := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceC.ID) })
	inputC := saleBase(t, pool, deviceC.ID)
	inputC.TradeIns = []TradeInInput{{
		Brand: "GoTrade", Model: "Resold", Imei: nextImei(), RamRom: "8/256",
		Color: "Blue", CreditValue: f64(3000), Mrp: f64(5000),
	}}
	resultC, err := service.Create(ctx, ownerID, inputC)
	if err != nil {
		t.Fatalf("resold-branch sale fixture: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultC.SaleID, snap) })
	// The trade-in device id + hidden bill id (captured before cancelling).
	tiRow := struct {
		ID, Device string
	}{}
	if err := pool.QueryRow(ctx, `
                SELECT t.id, t.inventory_item_id::text FROM public.trade_ins t
                 WHERE t.sale_id = $1 ORDER BY t.id LIMIT 1`, resultC.SaleID).Scan(&tiRow.ID, &tiRow.Device); err != nil {
		t.Fatal(err)
	}
	hiddenBill := firstID(t, pool, fmt.Sprintf(
		`SELECT purchase_id FROM public.purchase_items WHERE inventory_item_id = '%s' LIMIT 1`, tiRow.Device))

	// Sell the trade-in device on a second sale.
	inputC2 := saleBase(t, pool, tiRow.Device)
	inputC2.Paid = nil
	resultC2, err := service.Create(ctx, ownerID, inputC2)
	if err != nil {
		t.Fatalf("resale fixture: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultC2.SaleID, snap) })

	cancelC, err := service.Cancel(ctx, ownerID, resultC.SaleID)
	if err != nil {
		t.Fatalf("cancel resold-branch sale: %v", err)
	}
	if len(cancelC.Resold) != 1 {
		t.Fatalf("the resold branch must report one entry: %+v", cancelC.Resold)
	}
	rs := cancelC.Resold[0]
	if rs.ID != tiRow.ID || rs.SaleID != resultC.SaleID || rs.InventoryItemID != tiRow.Device ||
		rs.Brand != "GoTrade" || rs.Model != "Resold" || rs.CreditValue != 3000 ||
		rs.Mrp == nil || *rs.Mrp != 5000 || rs.Status != "sold" ||
		rs.PurchaseID == nil || *rs.PurchaseID != hiddenBill {
		t.Fatalf("resold entry: %+v (hidden bill %s)", rs, hiddenBill)
	}
	// The hidden bill is cancelled (not deleted); the device stays sold.
	var hbStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.purchases WHERE id = $1`, hiddenBill).Scan(&hbStatus); err != nil {
		t.Fatal(err)
	}
	if hbStatus != "cancelled" {
		t.Fatalf("hidden bill status: %s", hbStatus)
	}
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.inventory_items WHERE id = $1`, tiRow.Device).Scan(&devStatus); err != nil {
		t.Fatal(err)
	}
	if devStatus != "sold" {
		t.Fatalf("resold device must stay sold: %s", devStatus)
	}
	// The trade_in row stays as the resold record.
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.trade_ins WHERE id = $1`, tiRow.ID); n != 1 {
		t.Fatal("the resold trade_in row must remain")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// delete_sale
// ─────────────────────────────────────────────────────────────────────────────

func TestSalesDelete(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin // cleanup-only: nil degrades (fixtures accumulate without the admin credential)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	snap := snapshotFY(t, pool, openFY)
	otherParty := firstID(t, pool, `SELECT id FROM public.parties ORDER BY name OFFSET 1 LIMIT 1`)
	bankID := firstID(t, pool, `SELECT id FROM public.bank_accounts ORDER BY created_at LIMIT 1`)

	// ── A. Happy path: unpaid sale with a trade-in — everything goes ─────────
	device := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device.ID) })
	input := saleBase(t, pool, device.ID)
	input.Paid = nil
	input.TradeIns = []TradeInInput{{
		Brand: "GoTrade", Model: "DeleteMe", Imei: nextImei(), RamRom: "8/128",
		Color: "Black", CreditValue: f64(1500),
	}}
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("delete fixture sale: %v", err)
	}
	tiDevice := firstID(t, pool, fmt.Sprintf(
		`SELECT inventory_item_id FROM public.trade_ins WHERE sale_id = '%s'`, result.SaleID))
	hiddenBill := firstID(t, pool, fmt.Sprintf(
		`SELECT purchase_id FROM public.purchase_items WHERE inventory_item_id = '%s' LIMIT 1`, tiDevice))
	if err := service.Delete(ctx, ownerID, result.SaleID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if n := queryCount(t, pool, `SELECT count(*) FROM public.sales WHERE id = $1`, result.SaleID); n != 0 {
		t.Fatal("the sale must be gone")
	}
	if n := queryCount(t, pool, `SELECT count(*) FROM public.sale_items WHERE sale_id = $1`, result.SaleID); n != 0 {
		t.Fatal("the sale lines must be gone")
	}
	if n := queryCount(t, pool, `SELECT count(*) FROM public.trade_ins WHERE sale_id = $1`, result.SaleID); n != 0 {
		t.Fatal("the trade-in rows must be gone")
	}
	if n := queryCount(t, pool, `SELECT count(*) FROM public.inventory_items WHERE id = $1`, tiDevice); n != 0 {
		t.Fatal("the trade-in device must be gone")
	}
	if n := queryCount(t, pool, `SELECT count(*) FROM public.purchases WHERE id = $1`, hiddenBill); n != 0 {
		t.Fatal("the hidden bill must be gone")
	}
	if n := queryCount(t, pool, `SELECT count(*) FROM public.purchase_items WHERE purchase_id = $1`, hiddenBill); n != 0 {
		t.Fatal("the hidden bill line must be gone")
	}
	// The SOLD device is restocked (and remains — it predates the sale).
	var devStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.inventory_items WHERE id = $1`, device.ID).Scan(&devStatus); err != nil {
		t.Fatal(err)
	}
	if devStatus != "in_stock" {
		t.Fatalf("sold device must be restocked: %s", devStatus)
	}

	// ── B. Converted-then-deleted: the proforma reactivates ──────────────────
	quoteDevice := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, quoteDevice.ID) })
	pf, err := service.CreateProforma(ctx, ownerID, CreateProformaInput{
		FinancialYearID: openFY,
		PartyID:         otherParty,
		Date:            istToday().Format("2006-01-02"),
		Items:           []ProformaItemInput{{InventoryItemID: quoteDevice.ID, Rate: f64(7000)}},
	})
	if err != nil {
		t.Fatalf("proforma fixture: %v", err)
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf.ProformaID) })
	quoted := queryIDs(t, pool,
		`SELECT id FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pf.ProformaID)
	conv, err := service.Create(ctx, ownerID, CreateInput{
		ProformaID:    pf.ProformaID,
		Date:          istToday().Format("2006-01-02"),
		BankAccountID: bankID,
		Items:         []SaleItemInput{{ProformaItemID: quoted[0], InventoryItemID: quoteDevice.ID}},
	})
	if err != nil {
		t.Fatalf("conversion fixture: %v", err)
	}
	if err := service.Delete(ctx, ownerID, conv.SaleID); err != nil {
		t.Fatalf("delete converted sale: %v", err)
	}
	var pfStatus string
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.proforma_invoices WHERE id = $1`, pf.ProformaID).Scan(&pfStatus); err != nil {
		t.Fatal(err)
	}
	if pfStatus != "active" {
		t.Fatalf("the originating proforma must reactivate: %s", pfStatus)
	}

	// ── C. The guard set (exact texts) ───────────────────────────────────────
	// paid > 0.
	deviceC := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceC.ID) })
	inputC := saleBase(t, pool, deviceC.ID)
	inputC.Paid = f64(4000)
	resultC, err := service.Create(ctx, ownerID, inputC)
	if err != nil {
		t.Fatalf("paid sale fixture: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultC.SaleID, snap) })
	err = service.Delete(ctx, ownerID, resultC.SaleID)
	wantSaleRejected(t, err, "Cannot delete: payment has already been received.")

	// paid = 0 but a payment record exists (constructed state).
	deviceD := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceD.ID) })
	inputD := saleBase(t, pool, deviceD.ID)
	inputD.Paid = nil
	resultD, err := service.Create(ctx, ownerID, inputD)
	if err != nil {
		t.Fatalf("unpaid sale fixture: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultD.SaleID, snap) })
	if err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
                        INSERT INTO public.payments_in (sale_id, party_id, amount, bank_account_id, date, financial_year_id)
                        VALUES ($1, $2, 100, $3, $4, $5)`,
			resultD.SaleID, inputD.PartyID, bankID, istToday().Format("2006-01-02"), openFY)
		return err
	}); err != nil {
		t.Fatalf("payment-record fixture: %v", err)
	}
	err = service.Delete(ctx, ownerID, resultD.SaleID)
	wantSaleRejected(t, err, "Cannot delete: payment records exist for this sale.")

	// A resold trade-in device blocks the deletion.
	deviceE := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, deviceE.ID) })
	inputE := saleBase(t, pool, deviceE.ID)
	inputE.Paid = nil
	inputE.TradeIns = []TradeInInput{{
		Brand: "GoTrade", Model: "ResoldBlock", Imei: nextImei(), RamRom: "8/128",
		Color: "Black", CreditValue: f64(900),
	}}
	resultE, err := service.Create(ctx, ownerID, inputE)
	if err != nil {
		t.Fatalf("resold-block fixture: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultE.SaleID, snap) })
	tiDeviceE := firstID(t, pool, fmt.Sprintf(
		`SELECT inventory_item_id FROM public.trade_ins WHERE sale_id = '%s'`, resultE.SaleID))
	inputE2 := saleBase(t, pool, tiDeviceE)
	inputE2.Paid = nil
	resultE2, err := service.Create(ctx, ownerID, inputE2)
	if err != nil {
		t.Fatalf("resale fixture: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, resultE2.SaleID, snap) })
	err = service.Delete(ctx, ownerID, resultE.SaleID)
	wantSaleRejected(t, err, "Cannot delete: trade-in device has already been resold.")

	// A cancelled sale cannot be deleted.
	if _, err := service.Cancel(ctx, ownerID, resultE.SaleID); err != nil {
		t.Fatalf("cancel fixture: %v", err)
	}
	err = service.Delete(ctx, ownerID, resultE.SaleID)
	wantSaleRejected(t, err, "Only an active sale can be deleted")

	// Closed-year and unknown ids.
	closedSale := firstID(t, pool,
		`SELECT id FROM public.sales WHERE bill_number = 'SAL-2025-26-0001'`)
	err = service.Delete(ctx, ownerID, closedSale)
	wantSaleRejected(t, err, "Cannot delete a sale in a closed financial year")
	err = service.Delete(ctx, ownerID, "00000000-0000-4000-8000-000000000000")
	wantSaleRejected(t, err, "Sale not found")
	err = service.Delete(ctx, ownerID, "not-a-uuid")
	wantCode(t, err, "SALE_NOT_FOUND")
}

// ─────────────────────────────────────────────────────────────────────────────
// Reads (sales + proformas)
// ─────────────────────────────────────────────────────────────────────────────

func TestSalesReads(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")

	openSalesPage, err := service.ListPage(ctx, openFY, ListOptions{Limit: 1000})
	if err != nil {
		t.Fatalf("list open: %v", err)
	}
	openSales := openSalesPage.Items
	found := map[string]bool{}
	for _, s := range openSales {
		if s.FinancialYearID != openFY {
			t.Fatal("scoped list must only contain the scoped year's sales")
		}
		if s.Party == nil || s.Party.Name == "" {
			t.Fatalf("sale %s must embed its party", s.BillNumber)
		}
		if s.Date == "" || s.ProformaID != nil && *s.ProformaID == "" {
			t.Fatalf("sale %s shape", s.BillNumber)
		}
		found[s.BillNumber] = true
	}
	if !found["SAL-2026-27-0001"] {
		t.Fatalf("open-year list must contain the seeded sales: %v", found)
	}
	// Newest-first ordering.
	for i := 1; i < len(openSales); i++ {
		if openSales[i].Date > openSales[i-1].Date {
			t.Fatal("list must be newest-date-first")
		}
	}
	closedSalesPage, err := service.ListPage(ctx, closedFY, ListOptions{Limit: 1000})
	if err != nil {
		t.Fatalf("list closed: %v", err)
	}
	closedSales := closedSalesPage.Items
	found = map[string]bool{}
	for _, s := range closedSales {
		found[s.BillNumber] = true
	}
	if !found["SAL-2025-26-0001"] || !found["SAL-2025-26-0003"] {
		t.Fatalf("closed-year list must contain the seeded sales incl. the cancelled one: %v", found)
	}

	// Optional party_id scope (the party detail tabs): only that
	// party's rows, still FY-scoped, exact count, same ordering.
	var scopedParty string
	if err := pool.QueryRow(ctx, `
                SELECT party_id FROM public.sales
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
                SELECT count(*) FROM public.sales
                 WHERE financial_year_id = $1 AND party_id = $2`, openFY, scopedParty).
		Scan(&scopedCount); err != nil {
		t.Fatalf("count scoped: %v", err)
	}
	if len(scoped) != scopedCount || scopedCount == 0 {
		t.Fatalf("party-scoped list count = %d, want %d", len(scoped), scopedCount)
	}
	for _, s := range scoped {
		if s.PartyID != scopedParty || s.FinancialYearID != openFY {
			t.Fatalf("party-scoped list leaked a row: %+v", s)
		}
		if s.Party == nil || s.Party.Name == "" {
			t.Fatalf("scoped sale %s must still embed its party", s.BillNumber)
		}
	}

	// Detail: items with nested devices + the store row, on a seeded sale
	// that carries trade-ins.
	saleWithTI := firstID(t, pool, `
                SELECT s.id FROM public.sales s
                 WHERE EXISTS (SELECT 1 FROM public.trade_ins t WHERE t.sale_id = s.id)
                 ORDER BY s.date DESC LIMIT 1`)
	detail, err := service.View(ctx, saleWithTI)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if detail.Sale == nil || detail.Sale.ID != saleWithTI {
		t.Fatal("detail sale mismatch")
	}
	if detail.Counts.Items == 0 {
		t.Fatal("detail must carry the line-item count")
	}
	if detail.Counts.TradeIns == 0 {
		t.Fatal("detail must carry the trade-in count")
	}
	if detail.FY.ID != detail.Sale.FinancialYearID || detail.FY.ReadOnly != (detail.FY.Status != "open") {
		t.Fatalf("detail must echo the record's own FY context: %+v", detail.FY)
	}
	if !detail.Actions.Edit || !detail.Actions.Cancel {
		t.Fatal("an active open-year sale must be editable/cancellable")
	}
	// The editable representation (Edit route only) carries the full
	// arrays with their device embeds.
	edit, err := service.EditView(ctx, saleWithTI)
	if err != nil {
		t.Fatalf("edit view: %v", err)
	}
	if len(edit.Items) == 0 || len(edit.TradeIns) == 0 {
		t.Fatal("edit view must carry the full arrays")
	}
	for _, it := range edit.Items {
		if it.InventoryItem == nil || it.InventoryItem.Imei == "" {
			t.Fatal("each edit-view item must embed its device")
		}
	}
	for _, ti := range edit.TradeIns {
		if ti.InventoryItem == nil || ti.InventoryItem.Imei == "" || ti.InventoryItem.ID == "" {
			t.Fatal("each edit-view trade-in must embed its device")
		}
	}
	if edit.Sale.Party == nil || edit.Sale.Party.Address == nil {
		t.Fatal("edit-view party embed must include the address")
	}

	// 404s.
	_, err = service.View(ctx, "00000000-0000-4000-8000-000000000000")
	wantCode(t, err, "SALE_NOT_FOUND")
	_, err = service.View(ctx, "not-a-uuid")
	wantCode(t, err, "SALE_NOT_FOUND")

	// Proformas: list + detail on the seeded quotations.
	proformasPage, err := service.ListProformasPage(ctx, openFY, "", 1000, "")
	if err != nil {
		t.Fatalf("list proformas: %v", err)
	}
	proformas := proformasPage.Items
	if len(proformas) == 0 {
		t.Fatal("open year must list its seeded quotation")
	}
	for _, p := range proformas {
		if p.FinancialYearID != openFY || p.Party == nil || p.Party.Name == "" {
			t.Fatalf("proforma list shape: %+v", p)
		}
	}
	pfDetail, err := service.ViewProforma(ctx, proformas[0].ID)
	if err != nil {
		t.Fatalf("get proforma: %v", err)
	}
	if pfDetail.Proforma == nil || pfDetail.Proforma.BillNumber != proformas[0].BillNumber {
		t.Fatal("proforma detail mismatch")
	}
	if pfDetail.Counts.Items == 0 {
		t.Fatal("proforma view must carry its line count")
	}
	pfEdit, err := service.EditProformaView(ctx, proformas[0].ID)
	if err != nil {
		t.Fatalf("edit proforma view: %v", err)
	}
	for _, it := range pfEdit.Items {
		if it.InventoryItem == nil || it.InventoryItem.Imei == "" || it.InventoryItem.ID == "" {
			t.Fatal("each edit-view quoted line must embed its device")
		}
	}
	if pfDetail.Proforma.Party == nil || pfDetail.Proforma.Party.ID == "" ||
		pfDetail.Proforma.Party.Address == nil {
		t.Fatal("proforma detail party embed must include id and address")
	}
	// The converted-sale lifecycle link rides the detail response (§43):
	// these unconverted quotations carry none; the conversion flow's own
	// coverage re-reads the detail and expects the embed.
	if pfDetail.ConvertedSale != nil {
		t.Fatal("an unconverted quotation must carry no converted_sale")
	}
	_, err = service.ViewProforma(ctx, "00000000-0000-4000-8000-000000000000")
	wantCode(t, err, "PROFORMA_NOT_FOUND")
	_, err = service.ViewProforma(ctx, "not-a-uuid")
	wantCode(t, err, "PROFORMA_NOT_FOUND")

	// Closed-year proforma list contains the seeded PI-2025-26-0001.
	closedProformasPage, err := service.ListProformasPage(ctx, closedFY, "", 1000, "")
	if err != nil {
		t.Fatalf("list closed proformas: %v", err)
	}
	foundPF := false
	for _, p := range closedProformasPage.Items {
		if p.BillNumber == "PI-2025-26-0001" {
			foundPF = true
		}
	}
	if !foundPF {
		t.Fatal("closed-year proforma list must contain PI-2025-26-0001")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Proformas lifecycle (create / update / void)
// ─────────────────────────────────────────────────────────────────────────────

func TestProformasLifecycle(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		// This test's side-effect assertions query through the admin pool
		// (an independent verification oracle) — without the credential it
		// cannot run as designed.
		t.Skip("proforma lifecycle verification requires the DB-admin credential (unavailable in this environment)")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")
	upcomingFY := yearIDByStatus(t, pool, "upcoming")
	snap := snapshotFY(t, pool, openFY)
	openStart, openEnd := yearBounds(t, pool, openFY)
	today := istToday().Format("2006-01-02")

	// ── A. Create: numbering, header totals, line + trade-in shapes ──────────
	device1 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device1.ID) })
	device2 := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device2.ID) })
	base := func() CreateProformaInput {
		return CreateProformaInput{
			FinancialYearID: openFY,
			PartyID:         firstID(t, pool, `SELECT id FROM public.parties ORDER BY name LIMIT 1`),
			Date:            today,
			Discount:        f64(250),
			Items: []ProformaItemInput{
				{InventoryItemID: device1.ID, Rate: f64(15500)},
				{InventoryItemID: device2.ID, Rate: f64(4500.5)},
			},
			TradeIns: []ProformaTradeInInput{
				{Description: "Old phone", Qty: iPtr(2), Rate: f64(500)},
			},
		}
	}
	pf, err := service.CreateProforma(ctx, ownerID, base())
	if err != nil {
		t.Fatalf("create proforma: %v", err)
	}
	if pf.BillNumber != fmt.Sprintf("PI-2026-27-%04d", snap.proforma+1) {
		t.Fatalf("proforma bill number: %s", pf.BillNumber)
	}
	if fyCounter(t, pool, openFY, "proforma_counter") != snap.proforma+1 {
		t.Fatal("the proforma counter must be consumed")
	}
	t.Cleanup(func() { cleanupProformas(t, admin, snap, pf.ProformaID) })

	// Header totals: total 20000.5, discount 250, credit 1000 → final 18750.5.
	var total, discount, credit, finalTotal float64
	var status, date, partyID string
	if err := pool.QueryRow(ctx, `
                SELECT total, discount, trade_in_credit, final_total, status, date::text
                  FROM public.proforma_invoices WHERE id = $1`, pf.ProformaID).
		Scan(&total, &discount, &credit, &finalTotal, &status, &date); err != nil {
		t.Fatal(err)
	}
	if total != 20000.5 || discount != 250 || credit != 1000 || finalTotal != 18750.5 ||
		status != "active" || date != today {
		t.Fatalf("proforma header: total=%v disc=%v credit=%v final=%v status=%s date=%s",
			total, discount, credit, finalTotal, status, date)
	}
	// Line shapes: qty 1, discount 0, value = rate, NULL description.
	// (Ordered by value, not id: the line ids are random UUIDs, so id
	// order does not track the insertion order.)
	type line struct {
		Qty, Discount, Value, Rate float64
		Description                *string
	}
	lines := make([]line, 0)
	rows, err := pool.Query(ctx, `
                SELECT qty, discount, value, rate, description
                  FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1
                 ORDER BY value DESC`, pf.ProformaID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var l line
		if err := rows.Scan(&l.Qty, &l.Discount, &l.Value, &l.Rate, &l.Description); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		lines = append(lines, l)
	}
	rows.Close()
	if len(lines) != 2 || lines[0].Qty != 1 || lines[0].Discount != 0 ||
		lines[0].Value != 15500 || lines[0].Rate != 15500 || lines[0].Description != nil ||
		lines[1].Value != 4500.5 {
		t.Fatalf("quoted lines: %+v", lines)
	}
	// Trade-in shape: qty 2, value 1000.
	var tiQty, tiValue float64
	if err := pool.QueryRow(ctx, `
                SELECT qty, value FROM public.proforma_trade_ins WHERE proforma_invoice_id = $1`,
		pf.ProformaID).Scan(&tiQty, &tiValue); err != nil {
		t.Fatal(err)
	}
	if tiQty != 2 || tiValue != 1000 {
		t.Fatalf("proforma trade-in: qty=%v value=%v", tiQty, tiValue)
	}
	// Auto-send off by default.
	if n := queryCount(t, admin,
		`SELECT count(*) FROM public.message_jobs WHERE proforma_id = $1`, pf.ProformaID); n != 0 {
		t.Fatalf("auto-send off by default: %d", n)
	}

	// The detail surface (compact view + the editable representation).
	detail, err := service.ViewProforma(ctx, pf.ProformaID)
	if err != nil {
		t.Fatalf("get proforma: %v", err)
	}
	edit, err := service.EditProformaView(ctx, pf.ProformaID)
	if err != nil {
		t.Fatalf("edit proforma: %v", err)
	}
	if len(edit.Items) != 2 || len(edit.TradeIns) != 1 || edit.TradeIns[0].Qty == nil ||
		*edit.TradeIns[0].Qty != 2 || edit.TradeIns[0].Value != 1000 {
		t.Fatalf("proforma detail: items=%d tradeIns=%+v", len(edit.Items), edit.TradeIns)
	}
	if detail.Counts.Items != 2 || detail.Counts.TradeIns != 1 {
		t.Fatalf("proforma view counts: %+v", detail.Counts)
	}
	if !detail.Actions.Edit || !detail.Actions.Convert || !detail.Actions.Void {
		t.Fatalf("an active open-year quotation must carry its actions: %+v", detail.Actions)
	}

	// ── B. Update: wholesale lines + recompute ───────────────────────────────
	otherParty := firstID(t, pool, `SELECT id FROM public.parties ORDER BY name OFFSET 1 LIMIT 1`)
	err = service.UpdateProforma(ctx, ownerID, UpdateProformaInput{
		ProformaID: pf.ProformaID,
		PartyID:    otherParty,
		Date:       istToday().AddDate(0, 0, 1).Format("2006-01-02"),
		Discount:   f64(500),
		Items: []ProformaItemInput{
			{InventoryItemID: device2.ID, Rate: f64(5000)}, // device1 dropped wholesale
		},
		TradeIns: []ProformaTradeInInput{
			{Description: "Two old phones", Qty: iPtr(2), Rate: f64(750)},
		},
	})
	if err != nil {
		t.Fatalf("update proforma: %v", err)
	}
	if err := pool.QueryRow(ctx, `
                SELECT total, discount, trade_in_credit, final_total, party_id::text
                  FROM public.proforma_invoices WHERE id = $1`, pf.ProformaID).
		Scan(&total, &discount, &credit, &finalTotal, &partyID); err != nil {
		t.Fatal(err)
	}
	if total != 5000 || discount != 500 || credit != 1500 || finalTotal != 3000 || partyID != otherParty {
		t.Fatalf("updated proforma: total=%v disc=%v credit=%v final=%v party=%s",
			total, discount, credit, finalTotal, partyID)
	}
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, pf.ProformaID); n != 1 {
		t.Fatalf("lines must be replaced wholesale: %d", n)
	}
	if n := queryCount(t, pool,
		`SELECT count(*) FROM public.proforma_trade_ins WHERE proforma_invoice_id = $1`, pf.ProformaID); n != 1 {
		t.Fatalf("trade-ins must be replaced wholesale: %d", n)
	}

	// ── C. Update guards (exact texts, exact ordering) ───────────────────────
	update := func(mutate func(in *UpdateProformaInput)) error {
		in := UpdateProformaInput{
			ProformaID: pf.ProformaID,
			PartyID:    otherParty,
			Date:       today,
			Items:      []ProformaItemInput{{InventoryItemID: device2.ID, Rate: f64(5000)}},
		}
		mutate(&in)
		return service.UpdateProforma(ctx, ownerID, in)
	}
	// A not-in-stock device on UPDATE surfaces the availability text (the
	// combined check — NOT the create flow's rate text).
	soldDevice := firstID(t, pool, `SELECT id FROM public.inventory_items WHERE status = 'sold' LIMIT 1`)
	err = update(func(in *UpdateProformaInput) {
		in.Items = []ProformaItemInput{{InventoryItemID: soldDevice, Rate: f64(100)}}
	})
	wantProformaRejected(t, err, "One or more quoted items are no longer available in stock.")
	// A negative rate on UPDATE also surfaces the availability text (the
	// reference's combined single check).
	err = update(func(in *UpdateProformaInput) {
		in.Items = []ProformaItemInput{{InventoryItemID: device2.ID, Rate: f64(-1)}}
	})
	wantProformaRejected(t, err, "One or more quoted items are no longer available in stock.")
	err = update(func(in *UpdateProformaInput) {
		in.Items = []ProformaItemInput{
			{InventoryItemID: device2.ID, Rate: f64(1)},
			{InventoryItemID: device2.ID, Rate: f64(2)},
		}
	})
	wantProformaRejected(t, err, "The same device cannot be quoted twice")
	err = update(func(in *UpdateProformaInput) { in.Items = nil })
	wantProformaRejected(t, err, "A quotation needs at least one item")
	err = update(func(in *UpdateProformaInput) { in.PartyID = "00000000-0000-4000-8000-000000000000" })
	wantProformaRejected(t, err, "Customer not found")
	err = update(func(in *UpdateProformaInput) { in.Discount = f64(-1) })
	wantProformaRejected(t, err, "Discount cannot be negative")
	err = update(func(in *UpdateProformaInput) { in.Date = openStart.AddDate(0, 0, -1).Format("2006-01-02") })
	wantProformaRejected(t, err, fmt.Sprintf("Date must be within the financial year (%s to %s)",
		openStart.Format("2006-01-02"), openEnd.Format("2006-01-02")))
	err = update(func(in *UpdateProformaInput) {
		in.TradeIns = []ProformaTradeInInput{{Description: "  "}}
	})
	wantProformaRejected(t, err, "Trade-in description is required")
	err = update(func(in *UpdateProformaInput) {
		in.TradeIns = []ProformaTradeInInput{{Description: "x", Rate: f64(-1)}}
	})
	wantProformaRejected(t, err, "Trade-in rate cannot be negative")
	err = update(func(in *UpdateProformaInput) {
		in.TradeIns = []ProformaTradeInInput{{Description: "x", Qty: iPtr(0)}}
	})
	wantProformaRejected(t, err, "Trade-in quantity must be a whole number of at least 1")
	err = service.UpdateProforma(ctx, ownerID, UpdateProformaInput{
		ProformaID: "00000000-0000-4000-8000-000000000000",
		PartyID:    otherParty, Date: today,
	})
	wantProformaRejected(t, err, "Proforma not found")
	closedPF := firstID(t, pool,
		`SELECT id FROM public.proforma_invoices WHERE bill_number = 'PI-2025-26-0001'`)
	err = service.UpdateProforma(ctx, ownerID, UpdateProformaInput{
		ProformaID: closedPF, PartyID: otherParty, Date: "2025-06-01",
	})
	wantProformaRejected(t, err, "Cannot edit a proforma in a closed financial year")

	// ── D. Void + guards ─────────────────────────────────────────────────────
	if err := service.VoidProforma(ctx, ownerID, pf.ProformaID); err != nil {
		t.Fatalf("void: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`SELECT status FROM public.proforma_invoices WHERE id = $1`, pf.ProformaID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "void" {
		t.Fatalf("void status: %s", status)
	}
	err = service.VoidProforma(ctx, ownerID, pf.ProformaID)
	wantProformaRejected(t, err, "Only an active proforma can be voided (current status: void)")
	err = service.UpdateProforma(ctx, ownerID, UpdateProformaInput{
		ProformaID: pf.ProformaID, PartyID: otherParty, Date: today,
		Items: []ProformaItemInput{{InventoryItemID: device2.ID, Rate: f64(1)}},
	})
	wantProformaRejected(t, err, "Only an active proforma can be edited (current status: void)")
	err = service.VoidProforma(ctx, ownerID, closedPF)
	wantProformaRejected(t, err, "Cannot void a proforma in a closed financial year")
	err = service.VoidProforma(ctx, ownerID, "00000000-0000-4000-8000-000000000000")
	wantProformaRejected(t, err, "Proforma not found")
	err = service.VoidProforma(ctx, ownerID, "not-a-uuid")
	wantCode(t, err, "PROFORMA_NOT_FOUND")

	// ── E. Create guards (exact texts) ───────────────────────────────────────
	rejectPF := func(name string, mutate func(in *CreateProformaInput), message string) {
		t.Helper()
		in := base()
		mutate(&in)
		_, err := service.CreateProforma(ctx, ownerID, in)
		wantProformaRejected(t, err, message)
	}
	rejectPF("closed FY", func(in *CreateProformaInput) {
		in.FinancialYearID = closedFY
		in.Date = "2025-06-01"
	}, "Cannot operate on a closed financial year")
	rejectPF("upcoming FY", func(in *CreateProformaInput) {
		in.FinancialYearID = upcomingFY
		in.Date = "2027-06-01"
	}, "This financial year has not been opened yet")
	rejectPF("date before FY", func(in *CreateProformaInput) {
		in.Date = openStart.AddDate(0, 0, -1).Format("2006-01-02")
	}, fmt.Sprintf("Date must be within the financial year (%s to %s)",
		openStart.Format("2006-01-02"), openEnd.Format("2006-01-02")))
	rejectPF("date after FY", func(in *CreateProformaInput) {
		in.Date = openEnd.AddDate(0, 0, 1).Format("2006-01-02")
	}, fmt.Sprintf("Date must be within the financial year (%s to %s)",
		openStart.Format("2006-01-02"), openEnd.Format("2006-01-02")))
	rejectPF("unknown party", func(in *CreateProformaInput) {
		in.PartyID = "00000000-0000-4000-8000-000000000000"
	}, "Customer not found")
	rejectPF("negative discount", func(in *CreateProformaInput) { in.Discount = f64(-1) },
		"Discount cannot be negative")
	rejectPF("empty items", func(in *CreateProformaInput) { in.Items = nil },
		"A quotation needs at least one item")
	rejectPF("negative rate", func(in *CreateProformaInput) {
		in.Items = []ProformaItemInput{{InventoryItemID: device1.ID, Rate: f64(-1)}}
	}, "Each quoted item needs an inventory item and a non-negative rate")
	rejectPF("sold device", func(in *CreateProformaInput) {
		in.Items = []ProformaItemInput{{InventoryItemID: soldDevice, Rate: f64(100)}}
	}, "One or more quoted items are no longer available in stock.")
	rejectPF("quoted twice", func(in *CreateProformaInput) {
		in.Items = []ProformaItemInput{
			{InventoryItemID: device1.ID, Rate: f64(1)},
			{InventoryItemID: device1.ID, Rate: f64(2)},
		}
	}, "The same device cannot be quoted twice")
	rejectPF("trade-in description", func(in *CreateProformaInput) {
		in.TradeIns = []ProformaTradeInInput{{Description: " "}}
	}, "Trade-in description is required")
	rejectPF("trade-in rate", func(in *CreateProformaInput) {
		in.TradeIns = []ProformaTradeInInput{{Description: "x", Rate: f64(-1)}}
	}, "Trade-in rate cannot be negative")
	rejectPF("trade-in qty", func(in *CreateProformaInput) {
		in.TradeIns = []ProformaTradeInInput{{Description: "x", Qty: iPtr(0)}}
	}, "Trade-in quantity must be a whole number of at least 1")
}

// ─────────────────────────────────────────────────────────────────────────────
// The cents-boundary regression (the independent financial review's B-1):
// an EXACT-TOTAL payment at the parsed-vs-computed float seam.
// ─────────────────────────────────────────────────────────────────────────────

// TestSalesCreateExactTotalPayment: total 100.10 − discount 0.20 with the
// customer paying EXACTLY the displayed 99.90. This is the PROBED pre-fix
// defect case: the unrounded computed final total (99.89999999999999147349)
// sat below the parsed payment (99.90000000000000568434) and the
// `paid > finalTotal` boundary spuriously rejected a legitimate full
// payment. The sale must now be created with final_total 99.90, due 0.
func TestSalesCreateExactTotalPayment(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	_ = admin
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	snap := snapshotFY(t, pool, openFY)

	device := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device.ID) })
	input := saleBase(t, pool, device.ID)
	input.Items[0].SoldPrice = f64(100.10)
	input.Discount = f64(0.20)
	input.Paid = f64(99.90)

	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("an exact-total payment must be accepted (the B-1 regression): %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, result.SaleID, snap) })

	var finalTotal, paid, due float64
	if err := pool.QueryRow(ctx, `
                SELECT final_total, paid, due FROM public.sales WHERE id = $1`,
		result.SaleID).Scan(&finalTotal, &paid, &due); err != nil {
		t.Fatal(err)
	}
	// The authoritative cents values (numeric(12,2) — exact in SQL).
	if fmt.Sprintf("%.2f", finalTotal) != "99.90" || fmt.Sprintf("%.2f", paid) != "99.90" || due != 0 {
		t.Fatalf("final=%v paid=%v due=%v — the exact-total sale must carry final_total 99.90, paid 99.90, due 0",
			finalTotal, paid, due)
	}
}
