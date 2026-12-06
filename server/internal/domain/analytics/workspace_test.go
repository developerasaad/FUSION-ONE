// The R6 workspace payload tests — no database required: a stub db
// serves canned analytics_workspace() /
// financial_year_closing_snapshot() payloads, and the tests verify the
// payload splitting, the null shapes, and the in-Go derivations the
// rewired loaders perform (the FY stamp, the virtual-acquisition rule,
// the outstanding totals, the no-closing-record nil).
package analytics

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5"
)

// stubRow serves one canned RPC result the way pgx serves jsonb: NULL
// scans to a nil json.RawMessage, a value scans to a copy of the bytes.
type stubRow struct {
	raw json.RawMessage
	err error
}

func (r stubRow) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	if len(dest) != 1 {
		return fmt.Errorf("stubRow: expected one destination, got %d", len(dest))
	}
	target, ok := dest[0].(*json.RawMessage)
	if !ok {
		return fmt.Errorf("stubRow: unsupported destination %T", dest[0])
	}
	if r.raw == nil {
		*target = nil
		return nil
	}
	*target = append(json.RawMessage(nil), r.raw...)
	return nil
}

// stubDB records the last RPC and serves stubRow from QueryRow.
type stubDB struct {
	query string
	args  []any
	row   stubRow
}

func (d *stubDB) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	return nil, fmt.Errorf("stubDB: Query is not expected in the RPC paths")
}

func (d *stubDB) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	d.query = sql
	d.args = args
	return d.row
}

const workspacePayloadFixture = `{
  "fy": {"id": "f1", "start_date": "2026-04-01", "end_date": "2027-03-31", "status": "open"},
  "sales": [
    {"id": "s1", "bill_number": "SAL-1", "date": "2026-04-05", "party_id": "p1",
     "party_name": null, "total": 100.5, "discount": 0, "trade_in_credit": 0,
     "final_total": 100.5, "paid": 50, "due": 50.5, "status": "active",
     "created_at": "2026-04-05 10:00:00", "proforma_id": null}
  ],
  "saleItems": [
    {"sale_id": "s1", "sold_price": 90,
     "inventory_items": {"id": "i1", "brand": "B", "model": "M", "imei": "111",
       "ram_rom": null, "color": null, "base_selling_price": 95,
       "purchase_price": 80, "status": "in_stock", "source": "purchase"}}
  ],
  "tradeIns": null,
  "purchases": [
    {"id": "pu1", "bill_number": "PUR-TRD-1", "date": "2026-04-02", "party_id": "p1",
     "party_name": "Aditya", "total": 10, "paid": 10, "due": 0, "status": "active",
     "created_at": "2026-04-02 09:00:00"},
    {"id": "pu2", "bill_number": "PUR-2", "date": "2026-04-03", "party_id": "p1",
     "party_name": null, "total": 20, "paid": 0, "due": 20, "status": "active",
     "created_at": "2026-04-03 09:00:00"},
    {"id": "pu3", "bill_number": "PUR-3", "date": "2026-04-04", "party_id": "p1",
     "party_name": null, "total": 30, "paid": 0, "due": 30, "status": "cancelled",
     "created_at": "2026-04-04 09:00:00"}
  ],
  "purchaseItems": [
    {"purchase_id": "pu2", "item_cost": 15.5,
     "inventory_items": {"id": "i2", "brand": "B", "model": "M2", "imei": "222",
       "ram_rom": "8/256", "color": null, "purchase_price": 15, "source": "trade_in"}},
    {"purchase_id": "pu2", "item_cost": 4.5,
     "inventory_items": {"id": "i3", "brand": "C", "model": "M3", "imei": "333",
       "ram_rom": null, "color": "Black", "purchase_price": 4, "source": "trade_in"}}
  ],
  "paymentsIn": [
    {"id": "pi1", "sale_id": null, "party_id": "p1", "party_name": null,
     "amount": 50, "date": "2026-04-06", "created_at": "2026-04-06 08:00:00",
     "bank_account_id": "ba1", "payment_mode_id": null, "sale_bill_number": null,
     "bank_name": "Cash", "bank_is_cash": true, "mode_name": null}
  ],
  "paymentsOut": null,
  "accountTransactions": null,
  "inventory": [
    {"id": "i1", "brand": "B", "model": "M", "imei": "111", "ram_rom": null,
     "color": null, "purchase_price": 80, "base_selling_price": 95,
     "status": "in_stock", "source": "purchase", "created_at": "2026-04-01 09:00:00",
     "financial_year_id": "f1"}
  ],
  "proformas": null,
  "bankAccounts": [{"id": "ba1", "name": "Cash", "is_cash": true}],
  "paymentModes": null,
  "parties": [{"id": "p1", "name": "Aditya", "number": null}],
  "outstandingReceivables": [
    {"sale_id": "s1", "bill_number": "SAL-1", "party_id": "p1", "party_name": null,
     "date": "2026-04-05", "financial_year_id": "f1", "final_total": 100.5,
     "paid": 50, "due": 50.5}
  ],
  "outstandingPayables": [
    {"purchase_id": "pu2", "bill_number": "PUR-2", "party_id": "p1", "party_name": null,
     "date": "2026-04-03", "financial_year_id": "f1", "total": 20, "paid": 0, "due": 20},
    {"purchase_id": "pu3", "bill_number": "PUR-3", "party_id": "p1", "party_name": null,
     "date": "2026-04-04", "financial_year_id": "f1", "total": 30, "paid": 0, "due": 30}
  ]
}`

// TestLoadFoldSplitsAndDerives covers the fold side of the payload split:
// the FY stamp, the null shapes (nil slices and nil pointers), the
// embedded inventory objects, and the virtual-acquisition rule over the
// decoded purchase items.
func TestLoadFoldSplitsAndDerives(t *testing.T) {
	d := &stubDB{row: stubRow{raw: json.RawMessage(workspacePayloadFixture)}}
	fold, err := LoadFold(context.Background(), d, "f1")
	if err != nil {
		t.Fatal(err)
	}
	if d.query != "SELECT public.analytics_workspace($1)" {
		t.Fatalf("RPC: %q", d.query)
	}
	if len(d.args) != 1 || d.args[0] != "f1" {
		t.Fatalf("args: %v", d.args)
	}
	if fold.FYID != "f1" {
		t.Fatalf("FYID stamp: %q", fold.FYID)
	}
	if len(fold.Sales) != 1 || fold.Sales[0].PartyName != nil || fold.Sales[0].ProformaID != nil {
		t.Fatalf("sales: %+v", fold.Sales)
	}
	if len(fold.SaleItems) != 1 || fold.SaleItems[0].Inventory == nil ||
		fold.SaleItems[0].Inventory.RAMROM != nil || fold.SaleItems[0].Inventory.Status != "in_stock" {
		t.Fatalf("saleItems: %+v", fold.SaleItems)
	}
	// Zero-row aggregations arrived as JSON null: nil slices, like the
	// pre-RPC loader's empty collections.
	if fold.TradeIns != nil || fold.PaymentsOut != nil || fold.AccountTransactions != nil ||
		fold.Proformas != nil || fold.PaymentModes != nil {
		t.Fatalf("empty collections must decode to nil slices")
	}
	if fold.PaymentsIn[0].SaleID != nil || fold.PaymentsIn[0].BankIsCash == nil || !*fold.PaymentsIn[0].BankIsCash {
		t.Fatalf("paymentsIn null shapes: %+v", fold.PaymentsIn)
	}
	if fold.PurchaseItems[0].ItemCost == nil || *fold.PurchaseItems[0].ItemCost != 15.5 ||
		fold.PurchaseItems[1].Inventory.Color == nil || *fold.PurchaseItems[1].Inventory.Color != "Black" {
		t.Fatalf("purchaseItems: %+v", fold.PurchaseItems)
	}
	if fold.Parties[0].Number != nil || fold.Parties[0].Name != "Aditya" {
		t.Fatalf("parties: %+v", fold.Parties)
	}
	// The shared virtual-acquisition rule, derived once per bill.
	if !fold.Purchases[0].IsVirtual {
		t.Fatal("PUR-TRD- bill must be virtual")
	}
	if !fold.Purchases[1].IsVirtual {
		t.Fatal("all-trade-in bill must be virtual")
	}
	if fold.Purchases[2].IsVirtual {
		t.Fatal("itemless bill must not be virtual")
	}
	// The re-marshaled fold keeps the null shape (parity: fold.json).
	b, err := json.Marshal(fold)
	if err != nil {
		t.Fatal(err)
	}
	var back map[string]json.RawMessage
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	if string(back["tradeIns"]) != "null" || string(back["paymentModes"]) != "null" {
		t.Fatalf("re-marshal null shape: tradeIns=%s paymentModes=%s", back["tradeIns"], back["paymentModes"])
	}
	var puRows []map[string]any
	if err := json.Unmarshal(back["purchases"], &puRows); err != nil {
		t.Fatal(err)
	}
	if puRows[0]["is_virtual"] != true || puRows[2]["is_virtual"] != false {
		t.Fatalf("is_virtual marshal: %+v", puRows)
	}
}

// TestLoadOutstandingSumsDecodedRows covers the outstanding side of the
// payload split: the collections plus the Go totals over the decoded
// rows (the FY-independent call passes fy NULL).
func TestLoadOutstandingSumsDecodedRows(t *testing.T) {
	d := &stubDB{row: stubRow{raw: json.RawMessage(workspacePayloadFixture)}}
	out, err := LoadOutstanding(context.Background(), d)
	if err != nil {
		t.Fatal(err)
	}
	if d.query != "SELECT public.analytics_workspace($1)" {
		t.Fatalf("RPC: %q", d.query)
	}
	if len(d.args) != 1 || d.args[0] != nil {
		t.Fatalf("args: %v", d.args)
	}
	if len(out.Receivables) != 1 || out.Receivables[0].PartyName != nil || out.Receivables[0].Due != 50.5 {
		t.Fatalf("receivables: %+v", out.Receivables)
	}
	if out.ReceivablesTotal != 50.5 || out.PayablesTotal != 50 {
		t.Fatalf("totals: %+v", out)
	}
	if out.Payables[0].Total != 20 || out.Payables[1].Due != 30 {
		t.Fatalf("payables: %+v", out.Payables)
	}
}

// TestWorkspacePayloadFYNull covers the FY row's null shape: the caller
// maps a nil FY (JSON null) to its FY-not-found error.
func TestWorkspacePayloadFYNull(t *testing.T) {
	d := &stubDB{row: stubRow{raw: json.RawMessage(`{"fy": null, "parties": null}`)}}
	p, err := loadWorkspacePayload(context.Background(), d, "missing")
	if err != nil {
		t.Fatal(err)
	}
	if p.FY != nil {
		t.Fatalf("fy: %+v", p.FY)
	}
	if p.Parties != nil {
		t.Fatal("parties must be nil")
	}
}

const closingSnapshotFixture = `{
  "header": {"id": "c1", "financial_year_id": "f1", "closed_at": "2026-04-01 00:05:00",
    "closed_by": null, "total_receivables": 32998, "total_payables": 54500,
    "closing_inventory_count": 3, "closing_inventory_value": 40300,
    "blocking_error_count": 0, "warning_count": 0, "info_count": 0,
    "sale_counter": 3, "purchase_counter": 2, "proforma_counter": 0, "synthesized": false},
  "accountBalances": [
    {"bank_account_id": "ba1", "balance": 57899},
    {"bank_account_id": "ba2", "balance": 65500}
  ],
  "receivables": [
    {"sale_id": "s1", "party_id": "p1", "bill_number": "SAL-1",
     "sale_date": "2026-03-20", "amount": 5000}
  ],
  "payables": null,
  "inventory": [
    {"inventory_item_id": "i1", "brand": "Samsung", "model": "Galaxy S22",
     "imei": "111", "ram_rom": null, "color": null, "purchase_price": 20000,
     "snapshot_value": 19000, "source": "purchase", "status": "in_stock",
     "acquisition_fy_id": null}
  ]
}`

// TestLoadClosingSnapshotSplits covers the closing payload split,
// including the no-closing-record NULL (a nil snapshot, not an error).
func TestLoadClosingSnapshotSplits(t *testing.T) {
	d := &stubDB{row: stubRow{raw: json.RawMessage(closingSnapshotFixture)}}
	snap, err := LoadClosingSnapshot(context.Background(), d, "f1")
	if err != nil {
		t.Fatal(err)
	}
	if d.query != "SELECT public.financial_year_closing_snapshot($1)" {
		t.Fatalf("RPC: %q", d.query)
	}
	if snap == nil {
		t.Fatal("snapshot must decode")
	}
	if snap.Header.ID != "c1" || snap.Header.ClosedBy != nil || snap.Header.Synthesized != false {
		t.Fatalf("header: %+v", snap.Header)
	}
	if snap.Header.ClosingInventoryCount != 3 || snap.Header.TotalPayables != 54500 {
		t.Fatalf("header counts: %+v", snap.Header)
	}
	if len(snap.AccountBalances) != 2 || snap.AccountBalances[1].Balance != 65500 {
		t.Fatalf("accountBalances: %+v", snap.AccountBalances)
	}
	if len(snap.Receivables) != 1 || snap.Receivables[0].SaleDate != "2026-03-20" {
		t.Fatalf("receivables: %+v", snap.Receivables)
	}
	if snap.Payables != nil {
		t.Fatal("payables must be nil")
	}
	if len(snap.Inventory) != 1 || snap.Inventory[0].AcquisitionFYID != nil ||
		snap.Inventory[0].SnapshotValue != 19000 {
		t.Fatalf("inventory: %+v", snap.Inventory)
	}

	// No closing record: SQL NULL scans to a nil payload → nil snapshot.
	d2 := &stubDB{row: stubRow{}}
	snap2, err := LoadClosingSnapshot(context.Background(), d2, "f1")
	if err != nil {
		t.Fatal(err)
	}
	if snap2 != nil {
		t.Fatalf("no closing record must be a nil snapshot, got %+v", snap2)
	}
}
