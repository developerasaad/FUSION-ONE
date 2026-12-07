// Copyright (c) 2026 developerasaad
// All rights reserved.

package documents

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
)

// Version-semantics tests: determinism, renderer-revision participation,
// snapshot-sensitivity (business facts, store facts, the statement
// composition date), and the detail-response resolvers. The mutation tests
// use the documented maintenance path (admin transaction + the
// fusionone.maintenance GUC) exactly like the payments suite's fixtures,
// with guaranteed cleanup.

func fixtureAdmin(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../../database/tools/.env")
	if env["TEST_SUPABASE_DB_URL"] == "" {
		t.Log("no admin credential — fixture mutation tests degrade")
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
		t.Fatalf("firstID: %v", err)
	}
	return id
}

// ── Unit semantics (no database) ────────────────────────────────────────────

func TestDocumentVersionDeterminism(t *testing.T) {
	text := `{"sale":{"bill_number":"SAL-1","paid":100,"due":0},"items":[]}`
	v1 := documentVersion(RendererRevision, "sale_invoice", "id-1", text)
	v2 := documentVersion(RendererRevision, "sale_invoice", "id-1", text)
	if v1 != v2 {
		t.Fatalf("same inputs produced different tokens: %q vs %q", v1, v2)
	}
	if len(v1) != 22 {
		t.Errorf("token shape: %q (len %d)", v1, len(v1))
	}
	for _, r := range v1 {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
		default:
			t.Fatalf("non-base64url token %q", v1)
		}
	}
	// Each version input is sensitivity-relevant: snapshot text, id, kind.
	if documentVersion(RendererRevision, "sale_invoice", "id-1", text+" ") == v1 {
		t.Error("snapshot text change did not change the token")
	}
	if documentVersion(RendererRevision, "sale_invoice", "id-2", text) == v1 {
		t.Error("id change did not change the token")
	}
	if documentVersion(RendererRevision, "purchase_bill", "id-1", text) == v1 {
		t.Error("kind change did not change the token")
	}
}

func TestRendererRevisionInvalidatesVersions(t *testing.T) {
	text := `{"sale":{"paid":100}}`
	withRev := documentVersion("2026-11-03.1", "sale_invoice", "id-1", text)
	otherRev := documentVersion("2099-01-01.9", "sale_invoice", "id-1", text)
	if withRev == otherRev {
		t.Fatal("a renderer-revision change must produce a different version for identical business data")
	}
}

// ── Integration semantics (TEST baseline) ───────────────────────────────────

func TestVersionStableAcrossRepeatedLoads(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0003")

	doc1, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	// A second load — fresh composition, byte-identical snapshot digest.
	doc2, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	if doc1.Version != doc2.Version {
		t.Fatalf("unstable version across loads: %q vs %q", doc1.Version, doc2.Version)
	}
	// A fresh service instance (no shared state) — same digest.
	fresh := NewService(pool, nil, nil)
	doc3, _, err := fresh.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	if doc3.Version != doc1.Version {
		t.Fatalf("version depends on process state: %q vs %q", doc3.Version, doc1.Version)
	}
	// Different documents never share a version token by accident: the
	// digest includes the id, so a different sale's version differs.
	otherID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0004")
	doc4, _, err := svc.LoadSaleInvoice(ctx, otherID, "")
	if err != nil {
		t.Fatal(err)
	}
	if doc4.Version == doc1.Version {
		t.Fatal("two different documents share a version token")
	}
}

func TestVersionSensitiveToHeaderFacts(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("fixture mutation requires the admin credential")
	}
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	// A fixture sale on the open FY (the maintenance path — no bill counter
	// consumed, no inventory effects).
	openFY := yearIDByStatus(t, pool, "open")
	partyID := firstID(t, pool, `SELECT id FROM public.parties ORDER BY name LIMIT 1`)
	bankID := firstID(t, pool, `SELECT id FROM public.bank_accounts WHERE is_cash ORDER BY created_at LIMIT 1`)
	var saleID string
	if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
                        INSERT INTO public.sales
                               (bill_number, party_id, total, discount, trade_in_credit, final_total,
                                paid, due, bank_account_id, date, financial_year_id, status)
                        VALUES ('SAL-VERTEST-0001', $1, 20000, 0, 0, 20000, 0, 20000, $2, CURRENT_DATE, $3, 'active')
                        RETURNING id`, partyID, bankID, openFY).Scan(&saleID)
	}); err != nil {
		t.Fatalf("fixture sale: %v", err)
	}
	t.Cleanup(func() {
		if err := withMaintenance(context.Background(), admin, func(tx pgx.Tx) error {
			_, err := tx.Exec(context.Background(), `DELETE FROM public.sales WHERE id = $1`, saleID)
			return err
		}); err != nil {
			t.Errorf("fixture sale cleanup failed: %v", err)
		}
	})

	before, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}

	// The payment flow's effect on the header facts (paid/due) — through the
	// maintenance path (the real mutation revalidates through the payment
	// service; here the version semantics are under test, not the ledger).
	if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
                        UPDATE public.sales SET paid = 20000, due = 0 WHERE id = $1`, saleID)
		return err
	}); err != nil {
		t.Fatalf("fixture mutation: %v", err)
	}

	after, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	if after.Version == before.Version {
		t.Fatal("paid/due change did not change the version")
	}
	// The rendered artifacts genuinely differ (the version is truthful).
	if string(before.PDF) == string(after.PDF) {
		t.Fatal("version changed but the rendered bytes did not")
	}

	// Restoring the facts restores the version (digest reversibility).
	if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
                        UPDATE public.sales SET paid = 0, due = 20000 WHERE id = $1`, saleID)
		return err
	}); err != nil {
		t.Fatalf("fixture restore: %v", err)
	}
	restored, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	if restored.Version != before.Version {
		t.Fatal("restoring the facts did not restore the version")
	}
}

func TestVersionSensitiveToStoreFacts(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("fixture mutation requires the admin credential")
	}
	svc := NewService(pool, nil, nil)
	ctx := context.Background()
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0003")

	var phone string
	if err := pool.QueryRow(ctx, `SELECT phone FROM public.store WHERE singleton = 1`).Scan(&phone); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := withMaintenance(context.Background(), admin, func(tx pgx.Tx) error {
			_, err := tx.Exec(context.Background(), `UPDATE public.store SET phone = $1 WHERE singleton = 1`, phone)
			return err
		}); err != nil {
			t.Errorf("store phone restore failed: %v", err)
		}
	})

	before, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := withMaintenance(ctx, admin, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE public.store SET phone = '919999999999' WHERE singleton = 1`)
		return err
	}); err != nil {
		t.Fatalf("store mutation: %v", err)
	}
	after, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	if after.Version == before.Version {
		t.Fatal("a store-fact change did not change the version")
	}
}

func TestStatementVersionIncludesCompositionDate(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0002")

	// Same invoice + same date → same version.
	svc.now = func() string { return "2026-11-03" }
	_, _, _, _, a, err := svc.loadStatementComposition(ctx, nil, saleID, PaymentIn)
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, _, b, err := svc.loadStatementComposition(ctx, nil, saleID, PaymentIn)
	if err != nil {
		t.Fatal(err)
	}
	if a != b {
		t.Fatalf("statement version unstable across loads: %q vs %q", a, b)
	}

	// The composition date participates: a later day is a different document.
	svc.now = func() string { return "2026-11-04" }
	_, _, _, _, c, err := svc.loadStatementComposition(ctx, nil, saleID, PaymentIn)
	if err != nil {
		t.Fatal(err)
	}
	if c == a {
		t.Fatal("composition-date change did not change the statement version")
	}
	// The version and the render use the SAME date (the returned today is
	// the version input): assert the returned date matches the injected one.
	_, _, _, today, _, err := svc.loadStatementComposition(ctx, nil, saleID, PaymentIn)
	if err != nil {
		t.Fatal(err)
	}
	if today != "2026-11-04" {
		t.Fatalf("returned today = %q, want the version input date", today)
	}
}

func TestDetailVersionResolvers(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	// The resolver issues the SAME version the composition path issues.
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0003")
	resolved, err := svc.SaleDocumentVersion(ctx, saleID)
	if err != nil {
		t.Fatal(err)
	}
	if resolved == nil {
		t.Fatal("resolver returned nil for a renderable sale")
	}
	_, _, _, _, compositionVersion, err := svc.loadSaleComposition(ctx, nil, saleID)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.Version != compositionVersion {
		t.Fatalf("resolver version %q != composition version %q", resolved.Version, compositionVersion)
	}

	purchaseID := idByBillNumber(t, pool, "purchases", "PUR-2025-26-0001")
	pv, err := svc.PurchaseDocumentVersion(ctx, purchaseID)
	if err != nil || pv == nil {
		t.Fatalf("purchase resolver = (%v, %v)", pv, err)
	}
	proformaID := idByBillNumber(t, pool, "proforma_invoices", "PI-2026-27-0001")
	prv, err := svc.ProformaDocumentVersion(ctx, proformaID)
	if err != nil || prv == nil {
		t.Fatalf("proforma resolver = (%v, %v)", prv, err)
	}
	// Versions never collide across kinds (the digest includes kind + id).
	if resolved.Version == pv.Version || resolved.Version == prv.Version {
		t.Fatal("version token collision across documents")
	}
	// Opaque: no internal input appears in the token.
	for _, internal := range []string{"sale_invoice", "Fusion Gadgets", "SAL-2025-26-0003", RendererRevision} {
		if strings.Contains(resolved.Version, internal) {
			t.Fatalf("version token leaks the internal input %q", internal)
		}
	}
	// A malformed id is a request error, not a nil document.
	if v, err := svc.SaleDocumentVersion(ctx, "not-a-uuid"); err == nil || v != nil {
		t.Errorf("malformed id = (%v, %v)", v, err)
	}
}
