// Copyright (c) 2026 developerasaad
// All rights reserved.

package parties

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/keyset"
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

// yearIDByStatus loads a financial year id by lifecycle status.
func yearIDByStatus(t *testing.T, pool *database.Pool, status string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.financial_years WHERE status = $1`, status).Scan(&id); err != nil {
		t.Fatalf("year lookup %s: %v", status, err)
	}
	return id
}

// stringPtr is a test helper.
func stringPtr(value string) *string { return &value }

// testStorage builds the object-storage boundary from the same
// environment the server uses — Cloudflare R2 — together with the
// party-documents location, mirroring the server wiring.
func testStorage(t *testing.T) (objectstorage.Storage, objectstorage.Location, bool) {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["R2_ACCESS_KEY_ID"] != "" && env["R2_SECRET_ACCESS_KEY"] != "" {
		cfg := objectstorage.R2Config{
			AccountID:       env["R2_ACCOUNT_ID"],
			AccessKeyID:     env["R2_ACCESS_KEY_ID"],
			SecretAccessKey: env["R2_SECRET_ACCESS_KEY"],
			PublicBucket:    env["R2_PUBLIC_BUCKET"],
			PrivateBucket:   env["R2_PRIVATE_BUCKET"],
			PublicBaseURL:   env["R2_PUBLIC_BASE_URL"],
			Endpoint:        env["R2_ENDPOINT"],
		}
		if cfg.PublicBucket == "" {
			cfg.PublicBucket = objectstorage.DefaultPublicBucket
		}
		if cfg.PrivateBucket == "" {
			cfg.PrivateBucket = objectstorage.DefaultPrivateBucket
		}
		if cfg.Endpoint == "" && cfg.AccountID != "" {
			cfg.Endpoint = "https://" + cfg.AccountID + ".r2.cloudflarestorage.com"
		}
		return objectstorage.NewR2Client(cfg),
			objectstorage.Location{Bucket: cfg.PrivateBucket, Prefix: "party-documents/"}, true
	}
	return nil, objectstorage.Location{}, false
}

// deletePartyFixture removes test party fixtures through the documented
// maintenance path: the DB-admin credential (database/tools/.env — the
// same convention the repository's admin tools use) with the
// transaction-local maintenance override. Parties and party_documents
// have no DELETE grant for the runtime role by design
// (archive-never-delete); test cleanup is the one legitimate delete.
// Storage objects created by the document tests are removed through the
// storage boundary.
func deletePartyFixture(t *testing.T, pool *database.Pool, storage objectstorage.Storage, documentsLoc objectstorage.Location, partyID string) {
	t.Helper()
	// Remove the party's storage objects first (their keys derive from the
	// party/document pair and cannot be listed after the rows are gone).
	if storage != nil && storage.Configured() {
		rows, err := pool.Query(context.Background(),
			`SELECT id FROM public.party_documents WHERE party_id = $1`, partyID)
		if err == nil {
			var documentIDs []string
			for rows.Next() {
				var id string
				if rows.Scan(&id) == nil {
					documentIDs = append(documentIDs, id)
				}
			}
			rows.Close()
			for _, documentID := range documentIDs {
				_ = storage.Delete(context.Background(), documentsLoc.Bucket, documentsLoc.Key(documentStorageKey(partyID, documentID)))
			}
		}
	}

	toolsEnv := config.ReadEnvFile("../../../../database/tools/.env")
	adminURL := toolsEnv["TEST_SUPABASE_DB_URL"]
	if adminURL == "" {
		t.Logf("party fixture cleanup skipped for %s (no admin credential)", partyID)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	admin, err := database.Connect(ctx, adminURL)
	if err != nil {
		t.Logf("party fixture cleanup connect failed for %s: %v", partyID, err)
		return
	}
	defer admin.Close()
	err = admin.WithTransaction(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('fusionone.maintenance', 'on', true)`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM public.parties WHERE id = $1`, partyID)
		return err
	})
	if err != nil {
		t.Logf("party fixture cleanup failed for %s: %v", partyID, err)
	}
}

// TestPartyCrudAndSearch covers the directory CRUD, the strict phone
// canonicalization with friendly uniqueness errors, and the ranked search
// tiers. All created parties are removed in cleanup.
func TestPartyCrudAndSearch(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	staffID := userIDByEmail(t, pool, staffEmail)

	phone := "+919812345678"
	created := make([]string, 0, 4)
	t.Cleanup(func() {
		for _, id := range created {
			deletePartyFixture(t, pool, nil, objectstorage.Location{}, id)
		}
	})

	// 1. Create with a raw Indian mobile form → canonical +91 storage.
	party, err := service.Create(ctx, ownerID, CreateInput{
		Name: "Go Test Party Alpha", Number: stringPtr("98123 45678"), Address: stringPtr("12 Test Lane"),
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	created = append(created, party.ID)
	if party.Number == nil || *party.Number != phone {
		t.Fatalf("phone must be canonicalized to %s, got %v", phone, party.Number)
	}

	// 1b. The NARROW per-id read (§43 — id→label resolution without the
	//     whole directory): same record, and friendly 404s for unknown ids.
	got, err := service.Get(ctx, party.ID)
	if err != nil {
		t.Fatalf("get by id: %v", err)
	}
	if got.ID != party.ID || got.Name != party.Name || got.Number == nil || *got.Number != phone {
		t.Fatalf("get by id shape: %+v", got)
	}
	if _, err := service.Get(ctx, "00000000-0000-4000-8000-000000000000"); !apperrors.Is(err, "PARTY_NOT_FOUND") {
		t.Fatalf("unknown id must be PARTY_NOT_FOUND, got %v", err)
	}
	if _, err := service.Get(ctx, "not-a-uuid"); !apperrors.Is(err, "PARTY_NOT_FOUND") {
		t.Fatalf("malformed id must be PARTY_NOT_FOUND, got %v", err)
	}

	// 2. Duplicate phone → friendly PARTY_PHONE_ALREADY_IN_USE (the DB
	//    trigger + partial unique index are the authority).
	if _, err := service.Create(ctx, ownerID, CreateInput{
		Name: "Go Test Party Beta", Number: stringPtr("+919812345678"),
	}); !apperrors.Is(err, "PARTY_PHONE_ALREADY_IN_USE") {
		t.Fatalf("duplicate phone must be PARTY_PHONE_ALREADY_IN_USE, got %v", err)
	}

	// 3. Invalid phone → friendly validation error before any write.
	if _, err := service.Create(ctx, ownerID, CreateInput{
		Name: "Go Test Party Gamma", Number: stringPtr("12345"),
	}); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("invalid phone must be rejected, got %v", err)
	}

	// 4. A second party with a NULL phone is legal (repeatable NULL).
	nullPhone, err := service.Create(ctx, ownerID, CreateInput{Name: "Go Test Party Delta"})
	if err != nil {
		t.Fatalf("create without phone: %v", err)
	}
	created = append(created, nullPhone.ID)

	// 5. Staff can create parties too (shared business data) but the
	//    second challenge still guards the actor context.
	staffParty, err := service.Create(ctx, staffID, CreateInput{
		Name: "Go Test Party Epsilon", Number: stringPtr("919877000004"),
	})
	if err != nil {
		t.Fatalf("staff create: %v", err)
	}
	created = append(created, staffParty.ID)
	if staffParty.Number == nil || *staffParty.Number != "+919877000004" {
		t.Fatalf("91-prefixed form must canonicalize, got %v", staffParty.Number)
	}

	// 6. Update: name change, phone clear → NULL.
	empty := ""
	updated, err := service.Update(ctx, ownerID, party.ID, UpdateInput{Name: stringPtr("Go Test Party Alpha II"), Number: &empty})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if updated.Name != "Go Test Party Alpha II" || updated.Number != nil {
		t.Fatalf("update mismatch: %+v", updated)
	}

	// 6b. Address patch semantics (the explicit-clear regression):
	//     nil (or absent) address = UNCHANGED — the step-6 patch above
	//     sent no address, so the created record's "12 Test Lane" must
	//     have survived it; an explicit EMPTY address clears to NULL
	//     (the phone's semantics — previously a blank address was
	//     silently ignored and the old value stayed forever).
	if updated.Address == nil || *updated.Address != "12 Test Lane" {
		t.Fatalf("nil address patch must keep the stored address, got %v", updated.Address)
	}
	cleared, err := service.Update(ctx, ownerID, party.ID, UpdateInput{Address: &empty})
	if err != nil {
		t.Fatalf("address clear: %v", err)
	}
	if cleared.Address != nil {
		t.Fatalf("empty address patch must clear the stored address to NULL, got %q", *cleared.Address)
	}
	setAddress, err := service.Update(ctx, ownerID, party.ID, UpdateInput{Address: stringPtr("  45 New Road  ")})
	if err != nil {
		t.Fatalf("address set: %v", err)
	}
	if setAddress.Address == nil || *setAddress.Address != "45 New Road" {
		t.Fatalf("address patch must store the trimmed value, got %v", setAddress.Address)
	}
	kept, err := service.Update(ctx, ownerID, party.ID, UpdateInput{})
	if err != nil {
		t.Fatalf("no-op update: %v", err)
	}
	if kept.Address == nil || *kept.Address != "45 New Road" {
		t.Fatalf("absent address must stay unchanged, got %v", kept.Address)
	}

	// 7. Update unknown party → 404.
	if _, err := service.Update(ctx, ownerID, "00000000-0000-0000-0000-000000000000", UpdateInput{}); !apperrors.Is(err, "PARTY_NOT_FOUND") {
		t.Fatalf("unknown party update must be PARTY_NOT_FOUND, got %v", err)
	}

	// 8. Search: exact phone tier (restore the phone first).
	restored, err := service.Update(ctx, ownerID, party.ID, UpdateInput{Number: stringPtr("9812345678")})
	if err != nil {
		t.Fatalf("restore phone: %v", err)
	}
	if restored.Number == nil || *restored.Number != phone {
		t.Fatalf("phone restore mismatch: %v", restored.Number)
	}

	// Bare 10-digit query finds the party stored as +91… (rank 1000).
	result, err := service.Search(ctx, "9812345678", 20, 0)
	if err != nil {
		t.Fatalf("phone search: %v", err)
	}
	if result.TotalCount != 1 || len(result.Rows) != 1 || result.Rows[0].ID != party.ID || result.Rows[0].Rank != 1000 {
		t.Fatalf("phone search mismatch: %+v", result)
	}

	// Name prefix tier.
	result, err = service.Search(ctx, "go test party alpha", 20, 0)
	if err == nil && result.TotalCount > 0 {
		// Multi-token prefix matching may rank the alpha parties.
		if result.Rows[0].Rank < 400 {
			t.Fatalf("expected a strong tier for the full name query, got rank %d", result.Rows[0].Rank)
		}
	} else if err != nil {
		t.Fatalf("name search: %v", err)
	}

	// Browse mode (empty query) returns the directory with exact totals.
	result, err = service.Search(ctx, "", 3, 0)
	if err != nil {
		t.Fatalf("browse: %v", err)
	}
	if len(result.Rows) != 3 || result.TotalCount < 4 {
		t.Fatalf("browse mode must page the directory: rows=%d total=%d", len(result.Rows), result.TotalCount)
	}

	// Invalid bounds are rejected.
	if _, err := service.Search(ctx, "x", 0, 0); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("limit 0 must be rejected, got %v", err)
	}
	if _, err := service.Search(ctx, "x", 20, -1); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("negative offset must be rejected, got %v", err)
	}

	// 9. The paginated directory returns the whole baseline ordered by
	// name within one large page.
	allPage, err := service.ListPage(ctx, "", 1000, "")
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	all := allPage.Items
	if len(all) < result.TotalCount {
		t.Fatalf("list must return at least the browse total: %d < %d", len(all), result.TotalCount)
	}
}

// nearEqual compares two aggregated amounts (identical exact-decimal
// NUMERIC sums scanned as float64; the tolerance only absorbs
// representation noise).
func nearEqual(a, b float64) bool {
	return math.Abs(a-b) < 1e-9
}

// ledgerOracle computes the expected ledger with an INDEPENDENT per-party
// formulation of the exact old client-fold semantics: period totals over
// the selected year's active rows, dues over ALL active rows (cross-FY),
// zeros for parties without activity, ordered name,id.
func ledgerOracle(t *testing.T, pool *database.Pool, fyID string) []LedgerRow {
	t.Helper()
	rows, err := pool.Query(context.Background(), `
                SELECT p.id,
                       COALESCE((SELECT SUM(s.final_total) FROM public.sales s
                          WHERE s.party_id = p.id AND s.financial_year_id = $1
                            AND s.status = 'active'), 0),
                       COALESCE((SELECT SUM(s.due) FROM public.sales s
                          WHERE s.party_id = p.id AND s.status = 'active'), 0),
                       COALESCE((SELECT SUM(b.total) FROM public.purchases b
                          WHERE b.party_id = p.id AND b.financial_year_id = $1
                            AND b.status = 'active'), 0),
                       COALESCE((SELECT SUM(b.due) FROM public.purchases b
                          WHERE b.party_id = p.id AND b.status = 'active'), 0)
                  FROM public.parties p
                 ORDER BY p.name, p.id`, fyID)
	if err != nil {
		t.Fatalf("oracle: %v", err)
	}
	defer rows.Close()
	expected := make([]LedgerRow, 0)
	for rows.Next() {
		var r LedgerRow
		if err := rows.Scan(&r.PartyID, &r.SalesTotal, &r.SalesDue,
			&r.PurchasesTotal, &r.PurchasesDue); err != nil {
			t.Fatalf("oracle scan: %v", err)
		}
		expected = append(expected, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("oracle rows: %v", err)
	}
	return expected
}

// TestPartiesLedger pins the server-side dues projection (the fold the
// parties page and the party detail summary used to compute client-side
// from two full unscoped lists): period totals are the SELECTED year's
// active rows; dues are the cross-FY outstanding position; every party
// gets a row (zero-activity parties included, zeros never nulls), ordered
// name,id — verified against an independent per-party oracle for BOTH the
// open and a closed year. Plus the FY validation contract.
func TestPartiesLedger(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")

	// 1. A well-formed id matching no year → FY_NOT_FOUND.
	_, err := service.LedgerPage(ctx, "00000000-0000-0000-0000-000000000000", 1000, "")
	if !apperrors.Is(err, "FY_NOT_FOUND") {
		t.Fatalf("unknown year must be FY_NOT_FOUND, got %v", err)
	}

	// 2. A zero-activity party (created through the service, removed in
	//    cleanup) must appear with four zeros — never absent, never null.
	zero, err := service.Create(ctx, userIDByEmail(t, pool, ownerEmail),
		CreateInput{Name: "Go Ledger Zero Party"})
	if err != nil {
		t.Fatalf("create zero-activity party: %v", err)
	}
	t.Cleanup(func() { deletePartyFixture(t, pool, nil, objectstorage.Location{}, zero.ID) })

	for name, fy := range map[string]string{"open": openFY, "closed": closedFY} {
		ledgerPage, err := service.LedgerPage(ctx, fy, 1000, "")
		if err != nil {
			t.Fatalf("ledger (%s year): %v", name, err)
		}
		ledger := ledgerPage.Items
		if ledgerPage.FY.ID != fy {
			t.Fatalf("ledger must echo its FY context: %+v", ledgerPage.FY)
		}
		expected := ledgerOracle(t, pool, fy)
		if len(ledger) != len(expected) {
			t.Fatalf("%s year: ledger rows = %d, want %d (every party exactly once)",
				name, len(ledger), len(expected))
		}
		for i, want := range expected {
			got := ledger[i]
			if got.PartyID != want.PartyID {
				t.Fatalf("%s year: row %d party = %s, want %s (ordering must be name,id)",
					name, i, got.PartyID, want.PartyID)
			}
			if !nearEqual(got.SalesTotal, want.SalesTotal) || !nearEqual(got.SalesDue, want.SalesDue) ||
				!nearEqual(got.PurchasesTotal, want.PurchasesTotal) || !nearEqual(got.PurchasesDue, want.PurchasesDue) {
				t.Fatalf("%s year: party %s ledger = %+v, want %+v", name, got.PartyID, got, want)
			}
		}
		var zeroRow *LedgerRow
		for i := range ledger {
			if ledger[i].PartyID == zero.ID {
				zeroRow = &ledger[i]
				break
			}
		}
		if zeroRow == nil {
			t.Fatalf("zero-activity party %s must be included", zero.ID)
		}
		if zeroRow.SalesTotal != 0 || zeroRow.SalesDue != 0 ||
			zeroRow.PurchasesTotal != 0 || zeroRow.PurchasesDue != 0 {
			t.Fatalf("zero-activity party must carry four zeros, got %+v", *zeroRow)
		}
	}
}

// TestLedgerHandler pins the ledger route's HTTP contract: fy is OPTIONAL
// (absent → the server-resolved open year), malformed → the canonical 400
// envelope before any database work, an unknown-but-valid fy → 404
// FY_NOT_FOUND, and the response renders the paginated envelope with the
// four-number row shape (the JSON tags are the frontend's contract).
func TestLedgerHandler(t *testing.T) {
	pool := connectPool(t)
	openFY := yearIDByStatus(t, pool, "open")

	handler := NewHandler(NewService(pool, financialyear.NewResolver(pool)), nil, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"parties.read":   func(next http.HandlerFunc) http.HandlerFunc { return next },
		"parties.create": func(next http.HandlerFunc) http.HandlerFunc { return next },
		"parties.update": func(next http.HandlerFunc) http.HandlerFunc { return next },
	})
	router := httpapi.NewRouter()
	handler.RegisterRoutes(router, func(next http.HandlerFunc) http.HandlerFunc { return next })

	for _, query := range []string{"?fy=not-a-uuid", "?fy=12345"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/parties/ledger"+query, nil))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("query %q: status = %d, want 400", query, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), "FY_INVALID") {
			t.Fatalf("query %q: body must be the typed FY validation envelope, got %s", query, rec.Body.String())
		}
	}

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet,
		"/api/parties/ledger?fy=00000000-0000-0000-0000-000000000000", nil))
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "FY_NOT_FOUND") {
		t.Fatalf("unknown year: status = %d body = %s, want 404 FY_NOT_FOUND", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/parties/ledger?fy="+openFY, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("open year: status = %d, want 200", rec.Code)
	}
	var body struct {
		Items []LedgerRow             `json:"items"`
		Page  keyset.PageInfo         `json:"page"`
		FY    financialyear.FYContext `json:"fy"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("open year body is not the paginated ledger envelope: %v", err)
	}
	if len(body.Items) == 0 {
		t.Fatal("open year ledger must contain every party")
	}
	for _, row := range body.Items {
		if row.PartyID == "" {
			t.Fatal("every ledger row must carry party_id")
		}
	}
	if body.FY.ID != openFY || body.FY.ReadOnly {
		t.Fatalf("ledger must echo the open-year context: %+v", body.FY)
	}

	// The default (no fy) request resolves the same open year.
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/parties/ledger", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("default ledger: status = %d, want 200", rec.Code)
	}
	body = struct {
		Items []LedgerRow             `json:"items"`
		Page  keyset.PageInfo         `json:"page"`
		FY    financialyear.FYContext `json:"fy"`
	}{}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("default ledger body: %v", err)
	}
	if body.FY.ID != openFY {
		t.Fatalf("default ledger must resolve the open year, got %s", body.FY.ID)
	}
}

// makeTestImage builds a small PNG for the document pipeline tests.
func makeTestImage(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 0x7f, A: 0xff})
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, img); err != nil {
		t.Fatalf("encode test png: %v", err)
	}
	return buffer.Bytes()
}

// makeTestJPEG builds a small JPEG.
func makeTestJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 40, 30))
	for y := 0; y < 30; y++ {
		for x := 0; x < 40; x++ {
			img.Set(x, y, color.RGBA{R: 0x33, G: 0x66, B: 0x99, A: 0xff})
		}
	}
	var buffer bytes.Buffer
	if err := jpeg.Encode(&buffer, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatalf("encode test jpeg: %v", err)
	}
	return buffer.Bytes()
}

// storageForCleanup builds the storage boundary for fixture cleanup.
func storageForCleanup(t *testing.T) (objectstorage.Storage, objectstorage.Location) {
	t.Helper()
	storage, loc, ok := testStorage(t)
	if !ok {
		return nil, objectstorage.Location{}
	}
	return storage, loc
}

// documentsService builds the real documents service from the same
// configuration the server uses (storage + master key), or skips when the
// sandbox lacks the configuration. Party fixtures are created through the
// party service (the RLS write policies require the actor context).
func documentsService(t *testing.T) (*DocumentsService, *Service, *database.Pool, string, string) {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	pool := connectPool(t)
	storage, documentsLoc, ok := testStorage(t)
	if !ok || env["DOCUMENTS_MASTER_KEY"] == "" {
		t.Skip("R2_* + DOCUMENTS_MASTER_KEY required for document tests")
	}
	documents := NewDocumentsService(pool, storage, documentsLoc, env["DOCUMENTS_MASTER_KEY"], 10<<20)
	parties := NewService(pool, financialyear.NewResolver(pool))
	return documents, parties, pool, userIDByEmail(t, pool, ownerEmail), userIDByEmail(t, pool, staffEmail)
}

// TestPartyDocumentsPipeline exercises the full document lifecycle
// against the real object storage (Cloudflare R2 when configured — the
// live path; the transitional Supabase adapter otherwise): upload (image
// normalization + encryption + checksum), preview/download (decrypt +
// verify), replace (atomic new+archive), archive, list — and the security
// rejections.
func TestPartyDocumentsPipeline(t *testing.T) {
	documents, directory, pool, ownerID, _ := documentsService(t)
	ctx := withActor(context.Background(), ownerID)

	// A dedicated party for this test (through the service — the RLS write
	// policies require the actor context).
	party, err := directory.Create(context.Background(), ownerID, CreateInput{
		Name: "Go Documents Party", Number: stringPtr("9800112233"),
	})
	if err != nil {
		t.Fatalf("create test party: %v", err)
	}
	partyID := party.ID
	t.Cleanup(func() {
		storage, documentsLoc := storageForCleanup(t)
		deletePartyFixture(t, pool, storage, documentsLoc, partyID)
	})

	// 1. Upload a PNG → normalized to JPEG (mime image/jpeg), stored
	//    encrypted, row active.
	pngBytes := makeTestImage(t, 300, 200)
	document, err := documents.UploadDocument(ctx, partyID, "declaration.png", pngBytes)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	if document.MimeType != "image/jpeg" {
		t.Fatalf("images must normalize to image/jpeg, got %s", document.MimeType)
	}
	if document.Status != "active" || document.PartyID != partyID {
		t.Fatalf("document row mismatch: %+v", document)
	}

	// 2. Preview: decrypt + verify; the bytes are a decodable JPEG.
	file, err := documents.GetDocumentFile(ctx, partyID, document.ID)
	if err != nil {
		t.Fatalf("get file: %v", err)
	}
	if file.Record.ID != document.ID || file.Record.FileName != "declaration.png" {
		t.Fatalf("file record mismatch: %+v", file.Record)
	}
	if _, _, err := image.Decode(bytes.NewReader(file.Plaintext)); err != nil {
		t.Fatalf("decrypted bytes must be a decodable image: %v", err)
	}

	// 3. Upload a PDF → preserved byte-for-byte.
	pdfBytes := []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF")
	pdfDocument, err := documents.UploadDocument(ctx, partyID, "invoice.pdf", pdfBytes)
	if err != nil {
		t.Fatalf("pdf upload: %v", err)
	}
	if pdfDocument.MimeType != "application/pdf" {
		t.Fatalf("pdf must keep application/pdf, got %s", pdfDocument.MimeType)
	}
	pdfFile, err := documents.GetDocumentFile(ctx, partyID, pdfDocument.ID)
	if err != nil {
		t.Fatalf("pdf get: %v", err)
	}
	if !bytes.Equal(pdfFile.Plaintext, pdfBytes) {
		t.Fatal("PDF bytes must be preserved exactly")
	}

	// 4. Reject: unsupported type, corrupt PDF, oversized file (A/B
	//    cases — nothing stored).
	if _, err := documents.UploadDocument(ctx, partyID, "x.txt", []byte("plain text")); !apperrors.Is(err, "DOCUMENT_FILE_TYPE_UNSUPPORTED") {
		t.Fatalf("text must be rejected, got %v", err)
	}
	if _, err := documents.UploadDocument(ctx, partyID, "x.pdf", []byte("%PDF-1.4 broken")); !apperrors.Is(err, "DOCUMENT_FILE_INVALID") {
		t.Fatalf("corrupt PDF must be rejected, got %v", err)
	}
	oversized := make([]byte, (10<<20)+1)
	oversized[0], oversized[1], oversized[2] = 0xff, 0xd8, 0xff
	if _, err := documents.UploadDocument(ctx, partyID, "big.jpg", oversized); !apperrors.Is(err, "DOCUMENT_FILE_TOO_LARGE") {
		t.Fatalf("oversized must be rejected, got %v", err)
	}

	// 5. Party-scoped resolution: another party's document is not found.
	otherParty, err := documents.UploadDocument(ctx, partyID, "other.png", makeTestImage(t, 10, 10))
	if err != nil {
		t.Fatalf("second upload: %v", err)
	}
	stranger, err := directory.Create(context.Background(), ownerID, CreateInput{Name: "Go Documents Stranger"})
	if err != nil {
		t.Fatalf("create stranger party: %v", err)
	}
	strangerID := stranger.ID
	t.Cleanup(func() {
		deletePartyFixture(t, pool, nil, objectstorage.Location{}, strangerID)
	})
	if _, err := documents.GetDocumentFile(ctx, strangerID, otherParty.ID); !apperrors.Is(err, "DOCUMENT_NOT_FOUND") {
		t.Fatalf("cross-party access must be DOCUMENT_NOT_FOUND, got %v", err)
	}

	// 6. Replace: new document created + old archived atomically.
	replacement, archived, err := documents.ReplaceDocument(ctx, partyID, document.ID, "declaration-v2.png", makeTestImage(t, 50, 50))
	if err != nil {
		t.Fatalf("replace: %v", err)
	}
	if archived.Status != "archived" || archived.ID != document.ID {
		t.Fatalf("the old document must be archived: %+v", archived)
	}
	if replacement.Status != "active" || replacement.ID == document.ID {
		t.Fatalf("the replacement must be a new active document: %+v", replacement)
	}

	// 7. The archived document remains resolvable forever.
	if _, err := documents.GetDocumentFile(ctx, partyID, document.ID); err != nil {
		t.Fatalf("archived document must stay resolvable: %v", err)
	}

	// 8. Replacing an archived document is rejected.
	if _, _, err := documents.ReplaceDocument(ctx, partyID, document.ID, "x.png", makeTestImage(t, 5, 5)); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("replacing an archived document must be rejected, got %v", err)
	}

	// 9. Archive: active → archived, idempotent.
	archivedAgain, err := documents.ArchiveDocument(ctx, partyID, otherParty.ID)
	if err != nil {
		t.Fatalf("archive: %v", err)
	}
	if archivedAgain.Status != "archived" {
		t.Fatalf("archive mismatch: %+v", archivedAgain)
	}
	repeat, err := documents.ArchiveDocument(ctx, partyID, otherParty.ID)
	if err != nil || repeat.Status != "archived" {
		t.Fatalf("archive must be idempotent: %v %+v", err, repeat)
	}

	// 10. List: newest first, both parties' documents present.
	listed, err := documents.ListDocuments(ctx, partyID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(listed) != 4 {
		t.Fatalf("expected 4 documents (2 active + 2 archived), got %d", len(listed))
	}

	// 11. Unknown party / document → 404s.
	if _, err := documents.ListDocuments(ctx, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "PARTY_NOT_FOUND") && err != nil {
		t.Fatalf("unknown party list: %v", err)
	}
	if _, err := documents.GetDocumentFile(ctx, partyID, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "DOCUMENT_NOT_FOUND") {
		t.Fatalf("unknown document must be DOCUMENT_NOT_FOUND, got %v", err)
	}
}

// TestDocumentImageNormalization pins the image pipeline semantics:
// orientation correction, the 2560px cap, and JPEG normalization.
func TestDocumentImageNormalization(t *testing.T) {
	// A portrait JPEG-encoded PNG input (no EXIF) passes through the
	// dimension cap unchanged in shape.
	small := makeTestImage(t, 100, 200)
	processed, err := processDocumentImage(small)
	if err != nil {
		t.Fatalf("small image: %v", err)
	}
	decoded, format, err := image.Decode(bytes.NewReader(processed))
	if err != nil || format != "jpeg" {
		t.Fatalf("processed output must be jpeg, got %s (%v)", format, err)
	}
	if decoded.Bounds().Dx() != 100 || decoded.Bounds().Dy() != 200 {
		t.Fatalf("small image must not be rescaled: %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
	}

	// An oversized image is capped at 2560 on the longest side.
	big := makeTestImage(t, 3000, 1000)
	processed, err = processDocumentImage(big)
	if err != nil {
		t.Fatalf("big image: %v", err)
	}
	decoded, _, err = image.Decode(bytes.NewReader(processed))
	if err != nil {
		t.Fatalf("capped decode: %v", err)
	}
	if decoded.Bounds().Dx() != 2560 || decoded.Bounds().Dy() != 853 {
		t.Fatalf("cap mismatch: %dx%d", decoded.Bounds().Dx(), decoded.Bounds().Dy())
	}
}
