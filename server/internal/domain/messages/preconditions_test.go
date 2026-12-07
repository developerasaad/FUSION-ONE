// Copyright (c) 2026 developerasaad
// All rights reserved.

package messages

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"testing"
	"time"

	"fusionone.com/server/internal/domain/documents"
	"fusionone.com/server/internal/integrations/meta"
	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/database"
)

// ─── Runtime template behavior without the DB registry (Phase 6, mandate
// §39): Meta is the template authority — sends submit with the canonical
// manifest's configured template and Meta's response decides. ────────────────

// phasesCapture records the structured log lines of one service so tests
// can assert which execution phases actually ran.
type phasesCapture struct {
	mu      sync.Mutex
	records []slog.Record
}

func (c *phasesCapture) Handle(_ context.Context, r slog.Record) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.records = append(c.records, r.Clone())
	return nil
}

func (c *phasesCapture) Enabled(_ context.Context, _ slog.Level) bool { return true }

func (c *phasesCapture) WithAttrs(_ []slog.Attr) slog.Handler { return c }

func (c *phasesCapture) WithGroup(_ string) slog.Handler { return c }

// phaseMap returns the phases map of the LAST "Message job execution
// phases" line (nil when none was emitted yet).
func (c *phasesCapture) phaseMap() map[string]int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := len(c.records) - 1; i >= 0; i-- {
		if c.records[i].Message != "Message job execution phases" {
			continue
		}
		out := map[string]int64{}
		c.records[i].Attrs(func(a slog.Attr) bool {
			if a.Key == "phases" {
				if m, ok := a.Value.Any().(map[string]int64); ok {
					for k, v := range m {
						out[k] = v
					}
				}
			}
			return true
		})
		return out
	}
	return nil
}

// insertPurchaseFixtureForGate inserts a minimal active purchase bill with
// one line item (cleaned up per-test).
func insertPurchaseFixtureForGate(t *testing.T, admin *database.Pool) (purchaseID, partyID string) {
	t.Helper()
	ctx := context.Background()
	phone := uniquePhone()
	bill := "PUR-GATE" + fmt.Sprintf("%d", time.Now().UnixNano()%100000)
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.parties (name, number) VALUES ('Gate Test Party', $1) RETURNING id::text`,
		phone).Scan(&partyID); err != nil {
		t.Fatalf("party insert: %v", err)
	}
	var fyID, bankID string
	if err := admin.QueryRow(ctx, `SELECT id::text FROM public.financial_years WHERE status='open' LIMIT 1`).Scan(&fyID); err != nil {
		t.Fatalf("open fy: %v", err)
	}
	if err := admin.QueryRow(ctx, `SELECT id::text FROM public.bank_accounts LIMIT 1`).Scan(&bankID); err != nil {
		t.Fatalf("bank: %v", err)
	}
	var itemID string
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.inventory_items (brand, model, imei, ram_rom, color,
			purchase_price, base_selling_price, status, source, financial_year_id)
		VALUES ('GateFixture', 'Device', $1, '8/128', 'Black', 9000, 18500, 'in_stock', 'purchase', $2)
		RETURNING id::text`, nextFixtureImei(), fyID).Scan(&itemID); err != nil {
		t.Fatalf("device insert: %v", err)
	}
	if err := admin.QueryRow(ctx, `
		INSERT INTO public.purchases (bill_number, party_id, total, paid, due,
			bank_account_id, date, financial_year_id, status)
		VALUES ($1, $2, 18500, 0, 18500, $3, now(), $4, 'active')
		RETURNING id::text`, bill, partyID, bankID, fyID).Scan(&purchaseID); err != nil {
		t.Fatalf("purchase insert: %v", err)
	}
	if _, err := admin.Exec(ctx, `
		INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
		VALUES ($1, $2, 18500)`, purchaseID, itemID); err != nil {
		t.Fatalf("purchase item insert: %v", err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, `DELETE FROM public.purchase_items WHERE purchase_id = $1`, purchaseID)
		_, _ = admin.Exec(ctx, `DELETE FROM public.purchases WHERE id = $1`, purchaseID)
		_, _ = admin.Exec(ctx, `DELETE FROM public.inventory_items WHERE id = $1`, itemID)
		_, _ = admin.Exec(ctx, `DELETE FROM public.parties WHERE id = $1`, partyID)
	})
	return purchaseID, partyID
}

// runOneJob inserts, claims, and runs one job, returning the outcome.
func runOneJob(t *testing.T, pool *database.Pool, svc *Service, fields map[string]any) RunClaimedJobResult {
	t.Helper()
	result, err := svc.insertJob(context.Background(), fields)
	if err != nil || !result.Created {
		t.Fatalf("insert job: created=%v err=%v", result.Created, err)
	}
	claimed, err := svc.claimExactJob(context.Background(), result.Job.ID)
	if err != nil || claimed == nil {
		t.Fatalf("claim: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_deliveries WHERE job_id = $1`, result.Job.ID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_jobs WHERE id = $1`, result.Job.ID)
	})
	return svc.RunClaimedJob(claimed, LaneStandard, -1)
}

// TestSendNeedsNoLocalTemplateApproval: with the runtime registry GONE,
// a business-document send needs NO local approval state — the template
// name comes from the canonical manifest and the job submits straight
// through (Meta's response is the only authority on availability). This
// pins the "no runtime template-registry dependency" contract on the
// golden path (sale + purchase families).
func TestSendNeedsNoLocalTemplateApproval(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	capture := &phasesCapture{}
	client := testMetaClient(sim.baseURL())
	svc := NewService(pool, documents.NewService(pool, nil, nil), client, meta.NewSender(client, "phone-1"), nil, objectstorage.Location{Bucket: "payment-qr"}, fastTuning(), slog.New(capture))

	// Sale family (variant selection from business state) submits.
	fixture := insertSaleFixture(t, admin, 0, "active")
	outcome := runOneJob(t, pool, svc, map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	if outcome.Outcome != OutcomeSubmitted {
		t.Fatalf("sale send must submit without any local template approval, got %+v", outcome)
	}
	phases := capture.phaseMap()
	if phases == nil {
		t.Fatal("no phases line emitted")
	}
	if _, pre := phases["templatePrecheckMs"]; !pre {
		t.Fatalf("the contract precheck pass must be recorded, got %v", phases)
	}
	if _, composed := phases["composeStatePdfMs"]; !composed {
		t.Fatalf("the composition must run, got %v", phases)
	}
	if media, _ := sim.captured(); media != 1 {
		t.Fatalf("exactly one media upload expected, got %d", media)
	}
	// The submitted payload used the manifest's configured Meta name.
	rec := sim.lastMessage()
	tpl, _ := rec.Body["template"].(map[string]any)
	sentName, _ := tpl["name"].(string)
	if sentName != TemplateManifest[KeySaleInvoice].MetaTemplateName {
		t.Fatalf("send used template %q, want the canonical manifest name %q",
			sentName, TemplateManifest[KeySaleInvoice].MetaTemplateName)
	}

	// Purchase family (deterministic key) submits too.
	purchaseID, _ := insertPurchaseFixtureForGate(t, admin)
	outcome = runOneJob(t, pool, svc, map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "purchase_id": purchaseID})
	if outcome.Outcome != OutcomeSubmitted {
		t.Fatalf("purchase send must submit without any local template approval, got %+v", outcome)
	}
	rec = sim.lastMessage()
	tpl, _ = rec.Body["template"].(map[string]any)
	sentName, _ = tpl["name"].(string)
	if sentName != TemplateManifest[KeyPurchaseBill].MetaTemplateName {
		t.Fatalf("purchase send used template %q, want %q",
			sentName, TemplateManifest[KeyPurchaseBill].MetaTemplateName)
	}
}

// TestMetaTemplateUnavailableFailsTerminally: Meta's response is the
// template authority (mandate §39) — a definitive template-unavailable
// provider rejection (132000 family) fails the job TERMINALLY with the
// template_configuration category (never a blind retry), and the durable
// row keeps the raw provider facts for operators.
func TestMetaTemplateUnavailableFailsTerminally(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	sim.mu.Lock()
	sim.messagesScript = func(rec capturedMessage) (int, string) {
		return 400, `{"error":{"code":132000,"type":"OAuthException","message":"Template name does not exist in the translation list","error_data":{"messaging_product":"whatsapp","details":"Template fusionone_sale_invoice_v1 does not exist"},"fbtrace_id":"FB-132000"}}`
	}
	sim.mu.Unlock()
	t.Cleanup(func() {
		sim.mu.Lock()
		sim.messagesScript = nil
		sim.mu.Unlock()
	})
	client := testMetaClient(sim.baseURL())
	svc := NewService(pool, documents.NewService(pool, nil, nil), client, meta.NewSender(client, "phone-1"), nil, objectstorage.Location{Bucket: "payment-qr"}, fastTuning(), nil)

	fixture := insertSaleFixture(t, admin, 7500, "active")
	outcome := runOneJob(t, pool, svc, map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	if outcome.Outcome != OutcomeFail || outcome.Error == nil {
		t.Fatalf("template-unavailable must fail the job, got %+v", outcome)
	}
	if outcome.Error.Category != "template_configuration" {
		t.Fatalf("category = %q, want template_configuration", outcome.Error.Category)
	}
	if outcome.Error.Code != "132000" {
		t.Fatalf("code = %q, want Meta's 132000 preserved for operators", outcome.Error.Code)
	}
	if outcome.Status != "failed" {
		t.Fatalf("job must end failed (terminal, no retry), got %q", outcome.Status)
	}
	// The failed row's product-level projection is the safe unavailable
	// wording — raw provider detail stays on the durable row only.
	if pe := productErrorFromFacts(outcome.Status, &outcome.Error.Category, &outcome.Error.Code, &outcome.Error.Message); pe == nil ||
		pe.Code != ProductCodeTemplateUnavailable {
		t.Fatalf("product error = %+v, want %s", pe, ProductCodeTemplateUnavailable)
	}
}
