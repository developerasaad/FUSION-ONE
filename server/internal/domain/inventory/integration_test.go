// Copyright (c) 2026 developerasaad
// All rights reserved.

package inventory

import (
	"context"
	"errors"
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

const (
	ownerEmail = "owner.e2e@fusionone.test"
	staffEmail = "staff.e2e@fusionone.test"
)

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

func userIDByEmail(t *testing.T, pool *database.Pool, emailAddr string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE email = $1`, emailAddr).Scan(&id); err != nil {
		t.Fatalf("load user %s: %v", emailAddr, err)
	}
	return id
}

// fixtureAdmin connects the DB-admin credential (database/tools/.env) used
// only for test-fixture setup and cleanup through the documented
// maintenance path (the runtime role has no DELETE/purchases-write by
// design). Returns nil when the admin credential is unavailable; every
// use degrades gracefully.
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

// withMaintenance runs fn inside one transaction carrying the
// transaction-local maintenance override (fusionone.maintenance='on').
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

// imeiCounter generates distinct 15-digit test IMEIs (990 000000 …).
var imeiCounter int64

// imeiSeed gives every test PROCESS a distinct IMEI range, so fixture
// accumulation (degraded cleanup in environments without the admin
// credential) can never collide with a later run.
var imeiSeed = time.Now().UnixNano() % 10_000_000

func nextImei() string {
	n := atomic.AddInt64(&imeiCounter, 1)
	return fmt.Sprintf("99%07d%06d", imeiSeed, n)
}

// openYearID returns the currently open financial year's id (the manual
// entry target).
func openYearID(t *testing.T, pool *database.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.financial_years WHERE status = 'open'`).Scan(&id); err != nil {
		t.Fatalf("open year lookup: %v", err)
	}
	return id
}

func closedYearID(t *testing.T, pool *database.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.financial_years WHERE status = 'closed'`).Scan(&id); err != nil {
		t.Fatalf("closed year lookup: %v", err)
	}
	return id
}

// cleanupDevices removes test device fixtures through the maintenance
// path, purchase link rows first (the FK order).
func cleanupDevices(t *testing.T, admin *database.Pool, ids ...string) {
	t.Helper()
	if admin == nil || len(ids) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		for _, id := range ids {
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.purchase_items WHERE inventory_item_id = $1`, id); err != nil {
				return err
			}
		}
		for _, id := range ids {
			if _, err := tx.Exec(ctx, `DELETE FROM public.inventory_items WHERE id = $1`, id); err != nil {
				return err
			}
			// Alert maintenance (0067): the deleted fixtures' aging conditions
			// resolve with their sources (resolve_alert is a no-op when closed).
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
		t.Errorf("fixture cleanup failed: %v", err)
	}
}

func floatPtr(v float64) *float64 { return &v }

// trackDevice registers ONE device fixture for maintenance-path cleanup.
// Per-item registration keeps every device independently accounted for,
// and cleanupDevices fails the test on any cleanup error (a suppressed
// log line let a transient cleanup failure leak four devices during the
// M14 full-suite run — the baseline quiescence of the read-only suites
// caught it).
func trackDevice(t *testing.T, admin *database.Pool, r Record) Record {
	t.Helper()
	t.Cleanup(func() { cleanupDevices(t, admin, r.ID) })
	return r
}

// ─────────────────────────────────────────────────────────────────────────────
// Manual entry, edits, and the database guards
// ─────────────────────────────────────────────────────────────────────────────

// TestInventoryManualEntryAndEdits covers the Add Item path, the edit
// patch semantics, the friendly validation errors, and the sold-identity
// freeze — mirroring the validation-search-tests.ts §A contracts.
func TestInventoryManualEntryAndEdits(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := openYearID(t, pool)
	closedFY := closedYearID(t, pool)

	track := func(r Record) Record { return trackDevice(t, admin, r) }

	// 1. Valid manual entry: trimming, open-year target, source/status.
	imei1 := nextImei()
	item1 := track(mustCreate(t, service, ownerID, CreateInput{
		Brand: " GoTest ", Model: " One 7 ", Imei: "  " + imei1 + " ",
		RamRom: strPtr("  12/256  "), Color: "  Black  ",
		PurchasePrice: floatPtr(10000.5), BaseSellingPrice: floatPtr(14999.99),
	}))
	if item1.Brand != "GoTest" || item1.Model != "One 7" || item1.Imei != imei1 {
		t.Fatalf("identity fields must be trimmed: %+v", item1)
	}
	if item1.RamRom == nil || *item1.RamRom != "12/256" {
		t.Fatalf("ram_rom must be trimmed to 12/256: %+v", item1.RamRom)
	}
	if item1.Color == nil || *item1.Color != "Black" {
		t.Fatalf("color must be trimmed: %+v", item1.Color)
	}
	if item1.Status != "in_stock" || item1.Source != "purchase" {
		t.Fatalf("manual entry is in_stock/purchase: %+v", item1)
	}
	if item1.FinancialYearID != openFY {
		t.Fatalf("manual entry must target the open year: got %s want %s", item1.FinancialYearID, openFY)
	}

	// 2. Blank RAM/ROM clears to NULL (the trigger's empty→NULL rule).
	imei2 := nextImei()
	item2 := track(mustCreate(t, service, ownerID, CreateInput{
		Brand: "GoTest", Model: "Two 8", Imei: imei2, RamRom: strPtr("   "), Color: "White",
		PurchasePrice: floatPtr(8000), BaseSellingPrice: floatPtr(9999),
	}))
	if item2.RamRom != nil {
		t.Fatalf("blank RAM/ROM must store NULL: %+v", item2.RamRom)
	}

	// 3. Friendly validation errors (no write consumed).
	dup := CreateInput{Brand: "GoTest", Model: "Dup", Imei: imei1, Color: "Red",
		PurchasePrice: floatPtr(1), BaseSellingPrice: floatPtr(2)}
	if _, err := service.Create(ctx, ownerID, dup); !apperrors.Is(err, "INVENTORY_IMEI_ALREADY_IN_STOCK") {
		t.Fatalf("duplicate in-stock IMEI must be INVENTORY_IMEI_ALREADY_IN_STOCK, got %v", err)
	}
	for _, bad := range []string{"1234", "12345678901234", "1234567890123456", "abcdefghijklmno", "12345678901234a"} {
		dup.Imei = bad
		if _, err := service.Create(ctx, ownerID, dup); !apperrors.Is(err, "INVENTORY_IMEI_INVALID") {
			t.Fatalf("IMEI %q must be INVENTORY_IMEI_INVALID, got %v", bad, err)
		}
	}
	dup.Imei = nextImei()
	for _, bad := range []string{"12 GB/256 GB", "12-256", "/256", "12/", "12 / 256"} {
		dup.RamRom = strPtr(bad)
		if _, err := service.Create(ctx, ownerID, dup); !apperrors.Is(err, "INVENTORY_RAM_ROM_INVALID") {
			t.Fatalf("RAM/ROM %q must be INVENTORY_RAM_ROM_INVALID, got %v", bad, err)
		}
	}
	dup.RamRom = nil
	dup.Brand = "  "
	if _, err := service.Create(ctx, ownerID, dup); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("blank brand must be API_REQUEST_INVALID, got %v", err)
	}
	dup.Brand = "GoTest"
	dup.PurchasePrice = nil
	if _, err := service.Create(ctx, ownerID, dup); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("missing price must be API_REQUEST_INVALID, got %v", err)
	}
	dup.PurchasePrice = floatPtr(-5)
	if _, err := service.Create(ctx, ownerID, dup); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("negative price must be API_REQUEST_INVALID, got %v", err)
	}
	dup.PurchasePrice = floatPtr(5)
	dup.Color = ""
	if _, err := service.Create(ctx, ownerID, dup); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("blank color must be API_REQUEST_INVALID, got %v", err)
	}
	// Nothing above was written: exactly two devices exist so far.
	if rows := countDevices(t, pool, "GoTest"); rows != 2 {
		t.Fatalf("rejected creates must consume nothing: %d GoTest rows", rows)
	}

	// 4. Reads: List (global + scoped) and Get.
	allPage, err := service.ListPage(ctx, "", "", 1000, "")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	all := allPage.Items
	if allPage.Page.HasMore {
		t.Fatal("a large-limit page must not report more pages")
	}
	if !containsRecord(all, item1.ID) || !containsRecord(all, item2.ID) {
		t.Fatal("global list must contain the fixtures")
	}
	openPage, err := service.ListPage(ctx, openFY, "", 1000, "")
	if err != nil {
		t.Fatalf("List open: %v", err)
	}
	openList := openPage.Items
	if openPage.Filter == nil || openPage.Filter.ID != openFY {
		t.Fatal("the filtered list must echo its acquisition-year filter")
	}
	if !containsRecord(openList, item1.ID) {
		t.Fatal("open-year list must contain the fixtures")
	}
	closedPage, err := service.ListPage(ctx, closedFY, "", 1000, "")
	if err != nil {
		t.Fatalf("List closed: %v", err)
	}
	closedList := closedPage.Items
	if containsRecord(closedList, item1.ID) {
		t.Fatal("closed-year list must exclude the open-year fixtures")
	}
	if got, err := service.Get(ctx, item1.ID); err != nil || got.ID != item1.ID {
		t.Fatalf("Get: %v %+v", err, got)
	}
	if _, err := service.Get(ctx, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "INVENTORY_NOT_FOUND") {
		t.Fatalf("Get missing must be INVENTORY_NOT_FOUND, got %v", err)
	}

	// 5. Edits: full identity+price patch, duplicate pre-check, no-op, 404.
	patched, err := service.Update(ctx, ownerID, item1.ID, UpdateInput{
		Model: strPtr("One 7 Pro"), RamRom: strPtr("8/256"),
		PurchasePrice: floatPtr(10500), BaseSellingPrice: floatPtr(15999),
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if patched.Model != "One 7 Pro" || patched.PurchasePrice != 10500 || patched.BaseSellingPrice != 15999 {
		t.Fatalf("patch not applied: %+v", patched)
	}
	if patched.RamRom == nil || *patched.RamRom != "8/256" {
		t.Fatalf("ram_rom patch not applied: %+v", patched.RamRom)
	}
	if _, err := service.Update(ctx, ownerID, item2.ID, UpdateInput{Imei: strPtr(imei1)}); !apperrors.Is(err, "INVENTORY_IMEI_ALREADY_IN_STOCK") {
		t.Fatalf("update to a taken in-stock IMEI must be INVENTORY_IMEI_ALREADY_IN_STOCK, got %v", err)
	}
	if _, err := service.Update(ctx, ownerID, item2.ID, UpdateInput{Imei: strPtr("1234")}); !apperrors.Is(err, "INVENTORY_IMEI_INVALID") {
		t.Fatalf("update to an invalid IMEI must be INVENTORY_IMEI_INVALID, got %v", err)
	}
	// Clearing RAM/ROM to NULL on an in-stock device.
	cleared, err := service.Update(ctx, ownerID, item2.ID, UpdateInput{RamRom: strPtr("")})
	if err != nil || cleared.RamRom != nil {
		t.Fatalf("clear-to-NULL ram_rom: %v %+v", err, cleared.RamRom)
	}
	// No-op patch returns the current row.
	same, err := service.Update(ctx, ownerID, item2.ID, UpdateInput{})
	if err != nil || same.ID != item2.ID || same.PurchasePrice != item2.PurchasePrice {
		t.Fatalf("no-op patch must return the current row: %v %+v", err, same)
	}
	if _, err := service.Update(ctx, ownerID, "00000000-0000-0000-0000-000000000000", UpdateInput{Model: strPtr("X")}); !apperrors.Is(err, "INVENTORY_NOT_FOUND") {
		t.Fatalf("update missing must be INVENTORY_NOT_FOUND, got %v", err)
	}

	// 6. Sold-device identity freeze (a sold fixture inserted directly).
	imei3 := nextImei()
	var soldItem Record
	err = pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		r, err := scanRecord(tx.QueryRow(ctx, `
                        INSERT INTO public.inventory_items
                               (brand, model, imei, ram_rom, color, purchase_price,
                                base_selling_price, status, source, financial_year_id)
                        VALUES ('GoTest', 'Sold 9', $1, '8/256', 'Grey', 5000, 6999, 'sold', 'purchase', $2)
                        RETURNING `+recordColumns, imei3, openFY))
		if err != nil {
			return err
		}
		soldItem = r
		return nil
	})
	if err != nil {
		t.Fatalf("sold fixture insert: %v", err)
	}
	track(soldItem)

	if _, err := service.Update(ctx, ownerID, soldItem.ID, UpdateInput{Model: strPtr("Sold 9X")}); !apperrors.Is(err, "INVENTORY_SOLD_IDENTITY_LOCKED") {
		t.Fatalf("sold identity change must be INVENTORY_SOLD_IDENTITY_LOCKED, got %v", err)
	}
	if _, err := service.Update(ctx, ownerID, soldItem.ID, UpdateInput{RamRom: strPtr("")}); !apperrors.Is(err, "INVENTORY_SOLD_IDENTITY_LOCKED) ") && !apperrors.Is(err, "INVENTORY_SOLD_IDENTITY_LOCKED") {
		t.Fatalf("clearing a sold device's ram_rom is an identity change: %v", err)
	}
	// Prices remain editable on a sold device.
	soldPriced, err := service.Update(ctx, ownerID, soldItem.ID, UpdateInput{
		PurchasePrice: floatPtr(5200), BaseSellingPrice: floatPtr(7199),
	})
	if err != nil || soldPriced.PurchasePrice != 5200 {
		t.Fatalf("sold device prices must stay editable: %v %+v", err, soldPriced)
	}

	// 7. Taking a SOLD device's IMEI on an in-stock device is legal (the
	// in-stock uniqueness index does not see sold rows — buyback semantics).
	imei4 := nextImei()
	item4 := track(mustCreate(t, service, ownerID, CreateInput{
		Brand: "GoTest", Model: "Four 10", Imei: imei4, RamRom: strPtr("6/128"), Color: "Blue",
		PurchasePrice: floatPtr(3000), BaseSellingPrice: floatPtr(3999),
	}))
	reassigned, err := service.Update(ctx, ownerID, item4.ID, UpdateInput{Imei: strPtr(imei3)})
	if err != nil || reassigned.Imei != imei3 {
		t.Fatalf("re-taking a sold device's IMEI must be allowed: %v %+v", err, reassigned)
	}
}

func mustCreate(t *testing.T, service *Service, actor string, input CreateInput) Record {
	t.Helper()
	record, err := service.Create(context.Background(), actor, input)
	if err != nil {
		t.Fatalf("create %q: %v", input.Model, err)
	}
	return record
}

func containsRecord(records []Record, id string) bool {
	for _, r := range records {
		if r.ID == id {
			return true
		}
	}
	return false
}

func countDevices(t *testing.T, pool *database.Pool, brand string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*)::int FROM public.inventory_items WHERE brand = $1`, brand).Scan(&n); err != nil {
		t.Fatalf("count: %v", err)
	}
	return n
}

// ─────────────────────────────────────────────────────────────────────────────
// The ranked search port (validation-search-tests.ts §B)
// ─────────────────────────────────────────────────────────────────────────────

// TestInventorySearchPort covers the tiered ranking, status scoping,
// exclusions, pagination determinism, browse mode, and the pinned parity
// battery — the exact per-query result sequences (ids, order, ranks) the
// live search_inventory RPC verified during the M7 parity runs before
// it was retired with the legacy RPCs at M16 (migration 0054 dropped
// them once the Go ports were complete).
func TestInventorySearchPort(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)

	// The ranking universe is exactly the fixture set: exclude every
	// pre-existing device id.
	exclude := existingDeviceIDs(t, pool)

	type dev struct{ brand, model, ram, color string }
	devs := []dev{
		{"OnePlus", "12R", "8/256", "Black"},
		{"OnePlus", "13", "12/256", "Silver"},
		{"OnePlus", "Nord CE4", "8/128", "Blue"},
		{"Apple", "iPhone 15 Pro Max", "8/256", "Titanium"},
		{"Apple", "iPhone 14", "6/128", "Blue"},
		{"Samsung", "Galaxy S24", "8/256", "Violet"},
		{"Xiaomi", "Redmi Note 13", "6/128", "Phantom Black"},
	}
	imeiOf := map[string]string{}
	idOf := map[string]string{}
	for _, d := range devs {
		imei := nextImei()
		imeiOf[d.model] = imei
		r := mustCreate(t, service, ownerID, CreateInput{
			Brand: d.brand, Model: d.model, Imei: imei, RamRom: strPtr(d.ram), Color: d.color,
			PurchasePrice: floatPtr(1000), BaseSellingPrice: floatPtr(1500),
		})
		idOf[d.model] = r.ID
		trackDevice(t, admin, r)
	}
	// A SOLD OnePlus 12 — search must respect the status scope.
	soldImei := nextImei()
	var soldID string
	err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
                        INSERT INTO public.inventory_items
                               (brand, model, imei, ram_rom, color, purchase_price,
                                base_selling_price, status, source, financial_year_id)
                        VALUES ('OnePlus', '12', $1, '8/256', 'Green', 1000, 1500, 'sold', 'purchase',
                                (SELECT id FROM public.financial_years WHERE status = 'open'))
                        RETURNING id`, soldImei).Scan(&soldID)
	})
	if err != nil {
		t.Fatalf("sold fixture: %v", err)
	}
	t.Cleanup(func() { cleanupDevices(t, admin, soldID) })

	search := func(query, status string, limit, offset int) []SearchRow {
		t.Helper()
		rows, err := service.Search(ctx, SearchScope{
			Query: query, Status: status, ExcludeIDs: exclude,
		}, limit, offset)
		if err != nil {
			t.Fatalf("search %q: %v", query, err)
		}
		return rows
	}
	labels := func(rows []SearchRow) string {
		out := ""
		for _, r := range rows {
			out += fmt.Sprintf("%s %s(%d) ", r.Brand, r.Model, r.Rank)
		}
		return out
	}

	// B1. "onep" returns ONLY OnePlus devices, prefix tier (≥ 800).
	rows := search("onep", "in_stock", 20, 0)
	if len(rows) == 0 || !allBrand(rows, "OnePlus") {
		t.Fatalf(`"onep" must return only OnePlus devices: %s`, labels(rows))
	}
	for _, r := range rows {
		if r.Rank < 800 {
			t.Fatalf(`"onep" OnePlus results must be prefix-tier: %s`, labels(rows))
		}
	}
	// "one" still finds OnePlus mid-typing.
	if rows = search("one", "in_stock", 20, 0); !allBrand(rows, "OnePlus") && !anyBrand(rows, "OnePlus") {
		t.Fatalf(`"one" must find OnePlus: %s`, labels(rows))
	}

	// B2. Space normalization across query spellings.
	for _, q := range []string{"one plus", "oneplus", "oneplus12r", "one plus 12r"} {
		if rows = search(q, "in_stock", 20, 0); !hasModel(rows, "12R") {
			t.Fatalf(`query %q must find OnePlus 12R: %s`, q, labels(rows))
		}
	}
	if rows = search("oneplus 12r", "in_stock", 20, 0); rows[0].Model != "12R" {
		t.Fatalf(`"oneplus 12r" must rank OnePlus 12R first: %s`, labels(rows))
	}

	// B3. iPhone side.
	for _, q := range []string{"iphone", "i phone"} {
		if rows = search(q, "in_stock", 20, 0); len(rows) == 0 || !allBrand(rows, "Apple") {
			t.Fatalf(`query %q must find iPhones: %s`, q, labels(rows))
		}
	}
	if rows = search("iphone15", "in_stock", 20, 0); len(rows) < 1 || rows[0].Model != "iPhone 15 Pro Max" || rows[0].Rank < 800 {
		t.Fatalf(`"iphone15" must rank iPhone 15 Pro Max first (prefix tier): %s`, labels(rows))
	}
	for i := 1; i < len(rows); i++ {
		if rows[i].Rank > rows[0].Rank {
			t.Fatalf(`"iphone15" fuzzy matches must rank below the prefix match: %s`, labels(rows))
		}
	}
	if rows = search("15 pro max", "in_stock", 20, 0); len(rows) < 1 || rows[0].Model != "iPhone 15 Pro Max" {
		t.Fatalf(`"15 pro max" multi-token must find iPhone 15 Pro Max first: %s`, labels(rows))
	}

	// B4. Samsung prefix.
	for _, q := range []string{"samsung", "sams"} {
		if rows = search(q, "in_stock", 20, 0); len(rows) != 1 || rows[0].Brand != "Samsung" {
			t.Fatalf(`query %q must find exactly the Samsung fixture: %s`, q, labels(rows))
		}
	}
	if rows = search("galaxy s24", "in_stock", 20, 0); len(rows) != 1 || rows[0].Model != "Galaxy S24" {
		t.Fatalf(`"galaxy s24" token-prefix must find Galaxy S24: %s`, labels(rows))
	}

	// B5. IMEI tiers: exact 1000, prefix 950. The tiered search admits the
	// weak-fuzzy tier (>= 0.22 trigram similarity — IMEIs share digit
	// trigrams) BENEATH the exact/prefix match; the invariant pinned here
	// is that the exact device ranks FIRST at exactly 1000 (weak fuzzy can
	// never outrank the obvious match).
	if rows = search(imeiOf["12R"], "in_stock", 20, 0); len(rows) == 0 || rows[0].Imei != imeiOf["12R"] || rows[0].Rank != 1000 {
		t.Fatalf("exact IMEI search must rank the exact device first at rank 1000: %s", labels(rows))
	}
	if rows = search(imeiOf["12R"][:8], "in_stock", 20, 0); !hasImei(rows, imeiOf["12R"]) {
		t.Fatalf("IMEI prefix search must find the device: %s", labels(rows))
	} else if r := findImei(rows, imeiOf["12R"]); r.Rank != 950 {
		t.Fatalf("IMEI prefix must be rank 950: %s", labels(rows))
	}

	// B6. RAM/ROM domain awareness.
	if rows = search("256", "in_stock", 20, 0); len(rows) == 0 {
		t.Fatal(`"256" must find /256 devices`)
	}
	for _, r := range rows {
		if r.RamRom == nil || !endsWith(*r.RamRom, "/256") {
			t.Fatalf(`"256" must return only /256 devices: %s`, labels(rows))
		}
	}
	if rows = search("12256", "in_stock", 20, 0); len(rows) == 0 {
		t.Fatal(`"12256" must find 12/256 devices`)
	}
	for _, r := range rows {
		if r.Rank >= 400 && (r.RamRom == nil || *r.RamRom != "12/256") {
			t.Fatalf(`"12256": every strong match must be a 12/256 device: %s`, labels(rows))
		}
	}

	// B7. Status scope + exclusions + pagination determinism.
	if rows = search("oneplus", "in_stock", 20, 0); hasID(rows, soldID) {
		t.Fatal("default in_stock scope must exclude the sold OnePlus 12")
	}
	if rows = search("oneplus", "sold", 20, 0); len(rows) != 1 || !hasID(rows, soldID) {
		t.Fatalf("sold scope must return only the sold device: %s", labels(rows))
	}
	if rows = search("oneplus", "all", 20, 0); !hasID(rows, soldID) {
		t.Fatalf("all-status scope must include the sold device: %s", labels(rows))
	}
	withExclusion := append(append([]string{}, exclude...), firstIDByModel(rows, ""))
	_ = withExclusion // (exclusions are already global here; see scope test below)
	if rows = search("one", "in_stock", 2, 0); len(rows) != 2 {
		t.Fatalf("page 1 must have exactly 2 rows: %s", labels(rows))
	}
	page1 := rows
	if rows = search("one", "in_stock", 2, 2); overlap(page1, rows) {
		t.Fatalf("pages must not overlap: %s / %s", labels(page1), labels(rows))
	}
	again := search("oneplus", "in_stock", 20, 0)
	repeat := search("oneplus", "in_stock", 20, 0)
	if idsString(again) != idsString(repeat) {
		t.Fatal("ranking must be deterministic across identical queries")
	}

	// B8. Search never modifies stored values.
	var brand, ram string
	var ramNull bool
	if err := pool.QueryRow(ctx,
		`SELECT brand, coalesce(ram_rom, ''), ram_rom IS NULL FROM public.inventory_items WHERE imei = $1`,
		imeiOf["12R"]).Scan(&brand, &ram, &ramNull); err != nil {
		t.Fatalf("verify stored row: %v", err)
	}
	if brand != "OnePlus" || ram != "8/256" || ramNull {
		t.Fatalf("stored values must be unchanged by searching: %q %q %v", brand, ram, ramNull)
	}

	// B9. Browse mode: empty query, recent-first, rank 0.
	if rows = search("", "in_stock", 20, 0); len(rows) == 0 {
		t.Fatal("browse mode must return rows")
	}
	for _, r := range rows {
		if r.Rank != 0 {
			t.Fatalf("browse mode must be rank 0: %s", labels(rows))
		}
	}
	for i := 1; i < len(rows); i++ {
		if rows[i-1].CreatedAt.Before(rows[i].CreatedAt) {
			t.Fatalf("browse mode must be recent-first: %s", labels(rows))
		}
	}

	// B10. Bounds: the RPC's limit/offset contract as friendly errors.
	if _, err := service.Search(ctx, SearchScope{Query: "x"}, 0, 0); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("limit 0 must be API_REQUEST_INVALID, got %v", err)
	}
	if _, err := service.Search(ctx, SearchScope{Query: "x"}, 201, 0); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("limit 201 must be API_REQUEST_INVALID, got %v", err)
	}
	if _, err := service.Search(ctx, SearchScope{Query: "x"}, 20, -1); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("offset -1 must be API_REQUEST_INVALID, got %v", err)
	}

	// B11. Pinned parity battery: the exact per-query result sequences
	// (ids, order, ranks) the live search_inventory RPC returned while
	// the M7 parity runs verified the Go port row-for-row against it.
	// The oracle RPC was retired with the legacy functions at M16
	// (migration 0054); these static expectations freeze its verified
	// behavior. The ranking universe is exactly the fixture set (every
	// pre-existing device id is excluded), so the pinned ids are the
	// fixture ids this test created — the same identity the oracle
	// compared. Tiers: exact IMEI 1000, IMEI prefix 950, brand/model
	// exact 900, brand/model prefix 800, search prefix 700, every-token
	// prefix 600, substring 500, every-token substring 400, fuzzy bands
	// 300/200, browse mode rank 0.
	pinnedQueries := []struct {
		query  string
		status string
		want   []pinnedSearchRow
	}{
		{"onep", "in_stock", []pinnedSearchRow{
			{id: idOf["12R"], rank: 800}, {id: idOf["13"], rank: 800}, {id: idOf["Nord CE4"], rank: 800},
		}},
		{"one", "in_stock", []pinnedSearchRow{
			{id: idOf["12R"], rank: 800}, {id: idOf["13"], rank: 800}, {id: idOf["Nord CE4"], rank: 800},
			{id: idOf["iPhone 14"], rank: 500}, {id: idOf["iPhone 15 Pro Max"], rank: 500},
		}},
		{"oneplus 12r", "in_stock", []pinnedSearchRow{
			{id: idOf["12R"], rank: 700}, {id: idOf["13"], rank: 300}, {id: idOf["Nord CE4"], rank: 300},
		}},
		{"iphone15", "in_stock", []pinnedSearchRow{
			{id: idOf["iPhone 15 Pro Max"], rank: 800}, {id: idOf["iPhone 14"], rank: 300},
		}},
		{"15 pro max", "in_stock", []pinnedSearchRow{
			{id: idOf["iPhone 15 Pro Max"], rank: 600},
		}},
		{"samsung", "in_stock", []pinnedSearchRow{
			{id: idOf["Galaxy S24"], rank: 900},
		}},
		{"galaxy s24", "in_stock", []pinnedSearchRow{
			{id: idOf["Galaxy S24"], rank: 900},
		}},
		{"256", "in_stock", []pinnedSearchRow{
			{id: idOf["12R"], rank: 600}, {id: idOf["13"], rank: 600},
			{id: idOf["Galaxy S24"], rank: 600}, {id: idOf["iPhone 15 Pro Max"], rank: 600},
		}},
		{"12256", "in_stock", []pinnedSearchRow{
			{id: idOf["13"], rank: 500}, {id: idOf["12R"], rank: 200},
		}},
		{"oneplus", "sold", []pinnedSearchRow{
			{id: soldID, rank: 900},
		}},
		{"oneplus", "all", []pinnedSearchRow{
			{id: soldID, rank: 900}, {id: idOf["12R"], rank: 900},
			{id: idOf["13"], rank: 900}, {id: idOf["Nord CE4"], rank: 900},
		}},
		{"", "in_stock", []pinnedSearchRow{
			{id: idOf["Redmi Note 13"], rank: 0}, {id: idOf["Galaxy S24"], rank: 0},
			{id: idOf["iPhone 14"], rank: 0}, {id: idOf["iPhone 15 Pro Max"], rank: 0},
			{id: idOf["Nord CE4"], rank: 0}, {id: idOf["13"], rank: 0},
			{id: idOf["12R"], rank: 0},
		}},
		{"zzz-no-match", "in_stock", nil},
	}
	for _, pq := range pinnedQueries {
		assertPinnedSearch(t, fmt.Sprintf("pinned battery query=%q status=%q", pq.query, pq.status),
			search(pq.query, pq.status, 20, 0), pq.want...)
	}

	// The IMEI-prefix tier asserts set-wise, NOT in pinned order. Every
	// fixture imei shares the per-process IMEI-seed prefix, so the 8-char
	// prefix query matches ALL in-stock fixture devices at rank 950 — but
	// pinning the total order INSIDE that tie is unsound: the ranked
	// search's ORDER BY tie-break is a pg_trgm similarity computed against
	// THIS query, and the query is a per-process random digit string whose
	// trigrams can randomly overlap the devices' fixed text columns (models
	// like "12R"/"13"/"S24", ram strings like "8/256"), flipping the
	// relative order of equally-ranked rows between seeds — observed in CI
	// (iPhone 14 ↔ Nord CE4). Tier membership and every rank ARE
	// deterministic and stay asserted; the text-query batteries above keep
	// their full-order pins (their queries are fixed strings).
	prefixWant := map[string]int{
		idOf["12R"]: 950, idOf["13"]: 950, idOf["iPhone 14"]: 950,
		idOf["Nord CE4"]: 950, idOf["Galaxy S24"]: 950,
		idOf["iPhone 15 Pro Max"]: 950, idOf["Redmi Note 13"]: 950,
	}
	prefixRows := search(imeiOf["12R"][:8], "in_stock", 20, 0)
	if len(prefixRows) != len(prefixWant) {
		t.Fatalf("imei-prefix battery: got %d rows, want %d\ngot = %s",
			len(prefixRows), len(prefixWant), searchIDs(prefixRows))
	}
	prefixSeen := make(map[string]bool, len(prefixWant))
	for _, r := range prefixRows {
		wantRank, ok := prefixWant[r.ID]
		if !ok {
			t.Fatalf("imei-prefix battery: unexpected id=%s %s %s rank=%d\ngot = %s",
				r.ID, r.Brand, r.Model, r.Rank, searchIDs(prefixRows))
		}
		if r.Rank != wantRank {
			t.Fatalf("imei-prefix battery: id=%s %s %s rank=%d, want rank=%d\ngot = %s",
				r.ID, r.Brand, r.Model, r.Rank, wantRank, searchIDs(prefixRows))
		}
		prefixSeen[r.ID] = true
	}
	if len(prefixSeen) != len(prefixWant) {
		t.Fatalf("imei-prefix battery: duplicate ids in the result\ngot = %s", searchIDs(prefixRows))
	}
}

func existingDeviceIDs(t *testing.T, pool *database.Pool) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `SELECT id FROM public.inventory_items`)
	if err != nil {
		t.Fatalf("snapshot devices: %v", err)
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

// pinnedSearchRow is one row of a statically pinned search outcome — the
// frozen form of the retired search_inventory oracle. Through M15 the
// suite compared the Go port row-for-row (ids, order, ranks) against the
// live public.search_inventory RPC; migration 0054 dropped that RPC with
// the completed Go ports, so the outcomes it verified during the M7
// parity runs are pinned here as static expectations instead. A fixture
// row pins the runtime id (the test created the device, so the id is
// known exactly — the same identity the oracle compared); a baseline row
// pins the deterministic brand/model/imei tuple from the seeded
// manifest.
type pinnedSearchRow struct {
	id    string
	brand string
	model string
	imei  string
	rank  int
}

// assertPinnedSearch requires the exact pinned sequence: row count, row
// order, row identity (id for fixtures, brand/model/imei for baseline
// devices) and every rank.
func assertPinnedSearch(t *testing.T, label string, rows []SearchRow, want ...pinnedSearchRow) {
	t.Helper()
	if len(rows) != len(want) {
		t.Fatalf("%s: got %d rows, want %d\ngot = %s\nwant = %s",
			label, len(rows), len(want), searchIDs(rows), pinnedSearchRows(want))
	}
	for i, w := range want {
		r := rows[i]
		if (w.id != "" && r.ID != w.id) ||
			(w.brand != "" && r.Brand != w.brand) ||
			(w.model != "" && r.Model != w.model) ||
			(w.imei != "" && r.Imei != w.imei) ||
			r.Rank != w.rank {
			t.Fatalf("%s row %d: got id=%s %s %s imei=%s rank=%d, want id=%s %s %s imei=%s rank=%d\ngot = %s\nwant = %s",
				label, i, r.ID, r.Brand, r.Model, r.Imei, r.Rank,
				w.id, w.brand, w.model, w.imei, w.rank,
				searchIDs(rows), pinnedSearchRows(want))
		}
	}
}

// pinnedSearchRows renders a pinned expectation for failure messages.
func pinnedSearchRows(want []pinnedSearchRow) string {
	out := ""
	for _, w := range want {
		if w.id != "" {
			out += fmt.Sprintf("id=%s rank=%d; ", w.id, w.rank)
			continue
		}
		out += fmt.Sprintf("%s %s imei=%s rank=%d; ", w.brand, w.model, w.imei, w.rank)
	}
	return out
}

func allBrand(rows []SearchRow, brand string) bool {
	for _, r := range rows {
		if r.Brand != brand {
			return false
		}
	}
	return true
}

func anyBrand(rows []SearchRow, brand string) bool {
	for _, r := range rows {
		if r.Brand == brand {
			return true
		}
	}
	return false
}

func hasModel(rows []SearchRow, model string) bool {
	for _, r := range rows {
		if r.Model == model {
			return true
		}
	}
	return false
}

func hasImei(rows []SearchRow, imei string) bool {
	for _, r := range rows {
		if r.Imei == imei {
			return true
		}
	}
	return false
}

func findImei(rows []SearchRow, imei string) SearchRow {
	for _, r := range rows {
		if r.Imei == imei {
			return r
		}
	}
	return SearchRow{}
}

func hasID(rows []SearchRow, id string) bool {
	for _, r := range rows {
		if r.ID == id {
			return true
		}
	}
	return false
}

func firstIDByModel(rows []SearchRow, model string) string {
	for _, r := range rows {
		return r.ID
	}
	return ""
}

func overlap(a, b []SearchRow) bool {
	for _, x := range a {
		for _, y := range b {
			if x.ID == y.ID {
				return true
			}
		}
	}
	return false
}

func idsString(rows []SearchRow) string {
	out := ""
	for _, r := range rows {
		out += r.ID + " "
	}
	return out
}

func searchIDs(rows []SearchRow) string {
	out := ""
	for _, r := range rows {
		out += fmt.Sprintf("%s/%s/%d ", r.Brand, r.Model, r.Rank)
	}
	return out
}

func endsWith(value, suffix string) bool {
	return len(value) >= len(suffix) && value[len(value)-len(suffix):] == suffix
}

// ─────────────────────────────────────────────────────────────────────────────
// The purchase-eligibility port (inventory-purchase-linkage-tests.ts)
// ─────────────────────────────────────────────────────────────────────────────

// TestPurchaseEligibilityPort covers the eligible-device contract: manual
// in-stock and sold devices eligible; bill-backed and trade-in devices
// not; documented devices disappear; global vs scoped lists; plus the
// pinned global-list expectation frozen from the retired
// list_purchase_eligible_items oracle (dropped with the legacy RPCs at
// M16, migration 0054; pinned from the verified M7 parity runs).
func TestPurchaseEligibilityPort(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("eligibility fixture setup requires the admin credential")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := openYearID(t, pool)
	closedFY := closedYearID(t, pool)

	var fixtures []string
	var purchaseID string
	t.Cleanup(func() {
		cleanupDevices(t, admin, fixtures...)
		if purchaseID != "" {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
				if _, err := tx.Exec(cleanupCtx, `DELETE FROM public.purchase_items WHERE purchase_id = $1`, purchaseID); err != nil {
					return err
				}
				_, err := tx.Exec(cleanupCtx, `DELETE FROM public.purchases WHERE id = $1`, purchaseID)
				return err
			})
			if err != nil {
				t.Logf("purchase fixture cleanup failed: %v", err)
			}
		}
	})

	eligibleIDs := func(fy string) map[string]bool {
		t.Helper()
		items, err := service.ListPurchaseEligible(ctx, fy)
		if err != nil {
			t.Fatalf("ListPurchaseEligible: %v", err)
		}
		set := make(map[string]bool)
		for _, i := range items {
			set[i.ID] = true
		}
		return set
	}

	// 1. Manual in-stock device: eligible.
	inStock := mustCreate(t, service, ownerID, CreateInput{
		Brand: "EligTest", Model: "InStock", Imei: nextImei(), RamRom: strPtr("8/128"), Color: "Red",
		PurchasePrice: floatPtr(9000), BaseSellingPrice: floatPtr(11999),
	})
	fixtures = append(fixtures, inStock.ID)

	// 2. Manual SOLD device (acquisition recorded, device since sold):
	// still eligible — sold is a legal linkage state.
	var soldID string
	err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
                        INSERT INTO public.inventory_items
                               (brand, model, imei, ram_rom, color, purchase_price,
                                base_selling_price, status, source, financial_year_id)
                        VALUES ('EligTest', 'SoldDevice', $1, '8/128', 'Red', 9500, 12500, 'sold', 'purchase', $2)
                        RETURNING id`, nextImei(), openFY).Scan(&soldID)
	})
	if err != nil {
		t.Fatalf("sold fixture: %v", err)
	}
	fixtures = append(fixtures, soldID)

	// 3. A trade-in device: never eligible.
	var tradeInID string
	err = pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
                        INSERT INTO public.inventory_items
                               (brand, model, imei, ram_rom, color, purchase_price,
                                base_selling_price, status, source, financial_year_id)
                        VALUES ('EligTest', 'TradeIn', $1, '4/64', 'Blue', 2000, 2999, 'in_stock', 'trade_in', $2)
                        RETURNING id`, nextImei(), openFY).Scan(&tradeInID)
	})
	if err != nil {
		t.Fatalf("trade-in fixture: %v", err)
	}
	fixtures = append(fixtures, tradeInID)

	// 4. A bill-backed device: create the manual device first (eligible),
	// then document its acquisition with a supplier bill row — it must
	// disappear from the eligible list (the linked-devices rule).
	billBacked := mustCreate(t, service, ownerID, CreateInput{
		Brand: "EligTest", Model: "BillBacked", Imei: nextImei(), RamRom: strPtr("8/256"), Color: "Grey",
		PurchasePrice: floatPtr(12000), BaseSellingPrice: floatPtr(15999),
	})
	fixtures = append(fixtures, billBacked.ID)

	before := eligibleIDs("")
	if !before[inStock.ID] || !before[soldID] {
		t.Fatal("manual in-stock and manual sold devices must be eligible")
	}
	if !before[billBacked.ID] {
		t.Fatal("the soon-to-be bill-backed device must start eligible (sanity)")
	}
	if before[tradeInID] {
		t.Fatal("trade-in devices must never be eligible")
	}

	// Document the acquisition: a supplier bill + line referencing the
	// device (fixture setup through the maintenance path; M8 owns the
	// product create_purchase port).
	if admin == nil {
		t.Skip("the bill-backed fixture requires the DB-admin maintenance path (admin credential unavailable in this environment)")
	}
	setupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	err = withMaintenance(setupCtx, admin, func(tx pgx.Tx) error {
		var partyID, bankID string
		if err := tx.QueryRow(setupCtx,
			`SELECT id FROM public.parties ORDER BY name LIMIT 1`).Scan(&partyID); err != nil {
			return err
		}
		if err := tx.QueryRow(setupCtx,
			`SELECT id FROM public.bank_accounts ORDER BY created_at LIMIT 1`).Scan(&bankID); err != nil {
			return err
		}
		return tx.QueryRow(setupCtx, `
                        INSERT INTO public.purchases
                               (bill_number, party_id, total, paid, due, bank_account_id,
                                payment_mode_id, date, financial_year_id, status)
                        VALUES ('PUR-GOTEST-0001', $1, 12000, 0, 12000, $2, NULL, current_date, $3, 'active')
                        RETURNING id`, partyID, bankID, openFY).Scan(&purchaseID)
	})
	if err != nil {
		t.Fatalf("purchase fixture: %v", err)
	}
	_, err = admin.Exec(ctx,
		`INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
                 VALUES ($1, $2, 12000)`, purchaseID, billBacked.ID)
	if err != nil {
		t.Fatalf("purchase_items fixture: %v", err)
	}

	after := eligibleIDs("")
	if after[billBacked.ID] {
		t.Fatal("a documented device must disappear from the eligible list")
	}
	if !after[inStock.ID] || !after[soldID] {
		t.Fatal("linking one device must not affect the others")
	}
	if after[tradeInID] {
		t.Fatal("trade-in devices must still never be eligible")
	}

	// 5. Scoped lists: the closed-year scope excludes the open-year
	// fixtures; every closed-year baseline device is documented, so the
	// scoped list is empty.
	if scoped := eligibleIDs(closedFY); scoped[inStock.ID] || scoped[soldID] || scoped[billBacked.ID] {
		t.Fatal("closed-year scope must exclude the open-year fixtures")
	}
	if scoped := eligibleIDs(closedFY); len(scoped) != 0 {
		t.Fatalf("closed-year scope: every baseline closed-year device is documented, want empty, got %d", len(scoped))
	}
	// The open-year scope contains exactly the still-eligible fixtures.
	scopedOpen := eligibleIDs(openFY)
	if !scopedOpen[inStock.ID] || !scopedOpen[soldID] || scopedOpen[billBacked.ID] || scopedOpen[tradeInID] {
		t.Fatal("open-year scope must contain exactly the eligible fixtures")
	}

	// 6. Global search crosses years (0022): an exact-IMEI query finds
	// the closed-year Narzo 70 first at rank 1000. Baseline devices
	// share sequential IMEIs (…456–…483), so the other in-stock
	// baseline devices legitimately fuzzy-match at rank 200 — the
	// reference suite excludes them via p_exclude_ids; here the full
	// result sequences are pinned instead (the exact outcomes the live
	// search_inventory RPC verified during the M7 parity runs, before
	// the oracle was retired at M16). The in-stock baseline manifest:
	// Narzo 70 …459 and Nord CE4 …460 (closed FY 2025–26), Galaxy M14
	// …480 and iPhone 11 …483 (open FY 2026–27).
	rows, err := service.Search(ctx, SearchScope{Query: "356789010123459", Status: "in_stock"}, 20, 0)
	if err != nil || len(rows) == 0 || rows[0].Imei != "356789010123459" || rows[0].Rank != 1000 {
		t.Fatalf("global search must rank the closed-year Narzo 70 first at rank 1000: %v %s", err, searchIDs(rows))
	}
	for _, r := range rows[1:] {
		if r.Rank >= 1000 {
			t.Fatalf("exact-IMEI match must be the unique rank-1000 row: %s", searchIDs(rows))
		}
	}
	assertPinnedSearch(t, `pinned "356789010123459" global`, rows,
		pinnedSearchRow{brand: "Realme", model: "Narzo 70", imei: "356789010123459", rank: 1000},
		pinnedSearchRow{brand: "Apple", model: "iPhone 11", imei: "356789010123483", rank: 200},
		pinnedSearchRow{brand: "OnePlus", model: "Nord CE4", imei: "356789010123460", rank: 200},
		pinnedSearchRow{brand: "Samsung", model: "Galaxy M14", imei: "356789010123480", rank: 200},
	)
	// The closed-year scope still finds it; the open-year scope never
	// does (scoped search cannot cross years).
	rows, err = service.Search(ctx, SearchScope{Query: "356789010123459", Status: "in_stock", FinancialYearID: closedFY}, 20, 0)
	if err != nil || !hasImei(rows, "356789010123459") {
		t.Fatalf("closed-year-scoped search must find it too: %v %s", err, searchIDs(rows))
	}
	assertPinnedSearch(t, `pinned "356789010123459" closed-year scope`, rows,
		pinnedSearchRow{brand: "Realme", model: "Narzo 70", imei: "356789010123459", rank: 1000},
		pinnedSearchRow{brand: "OnePlus", model: "Nord CE4", imei: "356789010123460", rank: 200},
	)
	rows, err = service.Search(ctx, SearchScope{Query: "356789010123459", Status: "in_stock", FinancialYearID: openFY}, 20, 0)
	if err != nil || hasImei(rows, "356789010123459") {
		t.Fatalf("open-year-scoped search must NOT find a closed-year device: %v %s", err, searchIDs(rows))
	}
	assertPinnedSearch(t, `pinned "356789010123459" open-year scope`, rows,
		pinnedSearchRow{brand: "Apple", model: "iPhone 11", imei: "356789010123483", rank: 200},
		pinnedSearchRow{brand: "Samsung", model: "Galaxy M14", imei: "356789010123480", rank: 200},
	)

	// 7. Pinned global eligibility list: the exact id sequence the live
	// list_purchase_eligible_items(NULL) oracle returned during the M7
	// parity runs (the RPC was retired at M16 with the completed Go
	// ports). Every baseline device is excluded by the contract — all
	// twelve seeded devices are bill-backed acquisitions (each carries
	// purchase_items rows) or trade-ins — so the global list is exactly
	// the two still-eligible fixtures, newest acquisition first.
	goItems, err := service.ListPurchaseEligible(ctx, "")
	if err != nil {
		t.Fatalf("go eligibility: %v", err)
	}
	wantIDs := []string{soldID, inStock.ID}
	if len(goItems) != len(wantIDs) {
		t.Fatalf("pinned eligibility: got %d items, want %d (the two eligible fixtures — every baseline device is documented)\ngot =%v\nwant ids=%v",
			len(goItems), len(wantIDs), eligibleIDList(goItems), wantIDs)
	}
	for i := range goItems {
		if goItems[i].ID != wantIDs[i] {
			t.Fatalf("pinned eligibility row %d: got %s, want %s\ngot =%v\nwant ids=%v",
				i, goItems[i].ID, wantIDs[i], eligibleIDList(goItems), wantIDs)
		}
	}
}

func eligibleIDList(items []EligibleRow) []string {
	ids := make([]string, 0, len(items))
	for _, i := range items {
		ids = append(ids, i.ID)
	}
	return ids
}

// ─────────────────────────────────────────────────────────────────────────────
// Guard backstops (RLS fail-closed, open-year guard, trigger grants)
// ─────────────────────────────────────────────────────────────────────────────

// TestInventoryGuardBackstops verifies the database-side guards: the RLS
// write policies fail closed without an app user context, the open-year
// guard rejects closed-year targets, and the trigger EXECUTE grants let
// fusion_app writes pass (0046).
func TestInventoryGuardBackstops(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := openYearID(t, pool)
	closedFY := closedYearID(t, pool)
	admin := fixtureAdmin(t)

	// 1. No app user context → the RLS insert policy fails closed.
	_, err := pool.Exec(ctx, `
                INSERT INTO public.inventory_items
                       (brand, model, imei, ram_rom, color, purchase_price,
                        base_selling_price, status, source, financial_year_id)
                VALUES ('GuardTest', 'NoContext', $1, '8/128', 'Red', 1, 2, 'in_stock', 'purchase', $2)`,
		nextImei(), openFY)
	if err == nil {
		t.Fatal("context-free insert must be rejected by the RLS policy")
	}
	if !errors.Is(err, err) || err.Error() == "" {
		t.Logf("context-free insert rejected: %v", err)
	}

	// 2. Closed-year target → the open-year guard fires (also proves the
	// trigger EXECUTE grant for fusion_app).
	txErr := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
                        INSERT INTO public.inventory_items
                               (brand, model, imei, ram_rom, color, purchase_price,
                                base_selling_price, status, source, financial_year_id)
                        VALUES ('GuardTest', 'ClosedYear', $1, '8/128', 'Red', 1, 2, 'in_stock', 'purchase', $2)`,
			nextImei(), closedFY)
		return err
	})
	if txErr == nil {
		t.Fatal("closed-year insert must be rejected by the open-year guard")
	}
	if mapped := mapInventoryError(txErr); !apperrors.Is(mapped, "INVENTORY_NO_OPEN_YEAR") {
		t.Fatalf("closed-year insert must map to INVENTORY_NO_OPEN_YEAR, got %v", mapped)
	}

	// 3. Staff (user role) shares the inventory permissions — the second
	// challenge must PASS for writes (the shared-business-data model).
	staffID := userIDByEmail(t, pool, staffEmail)
	service := NewService(pool, financialyear.NewResolver(pool))
	staffItem, err := service.Create(ctx, staffID, CreateInput{
		Brand: "GuardTest", Model: "StaffWrite", Imei: nextImei(), RamRom: strPtr("8/128"), Color: "Red",
		PurchasePrice: floatPtr(100), BaseSellingPrice: floatPtr(200),
	})
	if err != nil {
		t.Fatalf("staff manual entry must be allowed: %v", err)
	}
	if admin != nil {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := withMaintenance(cleanupCtx, admin, func(tx pgx.Tx) error {
			if _, err := tx.Exec(cleanupCtx, `DELETE FROM public.inventory_items WHERE id = $1`, staffItem.ID); err != nil {
				return err
			}
			// Alert maintenance (0067): resolve the deleted fixture's aging
			// conditions (a no-op when already closed).
			_, err := tx.Exec(cleanupCtx, `SELECT private.resolve_alert($1, 'fixture_deleted')`, "old_inventory:"+staffItem.ID)
			if err != nil {
				return err
			}
			_, err = tx.Exec(cleanupCtx, `SELECT private.resolve_alert($1, 'fixture_deleted')`, "aging_trade_in_stock:"+staffItem.ID)
			return err
		}); err != nil {
			t.Logf("staff fixture cleanup failed: %v", err)
		}
	}
}
