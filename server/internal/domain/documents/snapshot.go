// Copyright (c) 2026 developerasaad
// All rights reserved.

// Consolidated document snapshots — the P5 (Phase 3a) loading layer: ONE
// round trip per document composition. Each loader is a single SQL
// statement that returns the whole canonical snapshot as one jsonb value
// (header + party + line items + trade-ins + linked-invoice context where
// relevant + payments where relevant + the store branding row), built from
// the same tables and columns the previous per-table loaders read, with
// deterministic primary-key ordering so a snapshot is a pure function of
// business state (a prerequisite for the canonical version).
//
// pgx multi-query Batch was evaluated and rejected: a batch coalesces the
// round trips but each statement takes its own READ COMMITTED snapshot, so
// a concurrent commit between statements could mix states across the
// header/items/payments of one document (mandate §16 forbids exactly that),
// and it depends on extended-protocol pipelining behavior of the pooler. A
// single statement gets one snapshot for the whole document by PostgreSQL
// guarantee, one round trip through the remote TEST pooler, and one
// projection definition that can never drift from the version digest.
//
// The version is derived in Go from the EXACT snapshot text —
// documentVersion(RendererRevision, kind, id, text) — so it changes if and
// only if any loaded render-affecting fact changes (or the renderer
// revision is bumped). Resolving the version never renders the PDF.
//
// PostgreSQL authorization semantics are unchanged: the statements run on
// the same pool, same least-privilege role, same RLS posture, same
// public.-schema tables as the previous per-table queries; single-statement
// READ COMMITTED gives every document one consistent snapshot without
// holding any transaction open through rendering.
package documents

import (
	"context"
	"encoding/json"
	"time"
)

// sqlStoreSnapshot is the store branding block shared by every document
// snapshot (the singleton row's render-affecting columns; NULL object when
// the store is not configured — mapped to STORE_NOT_CONFIGURED like the
// previous loadStoreRow).
const sqlStoreSnapshot = `
      (SELECT jsonb_build_object(
         'name', st.name, 'address', st.address, 'phone', st.phone,
         'email', st.email, 'website', st.website, 'gstin', st.gstin,
         'logo_url', st.logo_url, 'signature_url', st.signature_url,
         'logo_key', st.logo_key, 'signature_key', st.signature_key)
       FROM public.store st WHERE st.singleton = 1)`

const sqlSaleSnapshot = `
SELECT COALESCE((
  SELECT jsonb_build_object(
    'sale', jsonb_build_object(
      'bill_number', s.bill_number,
      'date', s.date::text,
      'discount', s.discount,
      'trade_in_credit', s.trade_in_credit,
      'final_total', s.final_total,
      'paid', s.paid,
      'due', s.due,
      'party', jsonb_build_object(
        'name', p.name, 'number', p.number, 'address', p.address)),
    'items', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'sold_price', si.sold_price,
        'inventory', jsonb_build_object(
          'brand', ii.brand, 'model', ii.model, 'imei', ii.imei,
          'ram_rom', ii.ram_rom, 'color', ii.color,
          'base_selling_price', ii.base_selling_price))
      ), '[]'::jsonb)
      FROM public.sale_items si
      LEFT JOIN public.inventory_items ii ON ii.id = si.inventory_item_id
      WHERE si.sale_id = s.id),
    'trade_ins', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'credit_value', t.credit_value, 'mrp', t.mrp,
        'inventory', jsonb_build_object(
          'brand', ii.brand, 'model', ii.model, 'imei', ii.imei,
          'ram_rom', ii.ram_rom, 'color', ii.color))
      ), '[]'::jsonb)
      FROM public.trade_ins t
      LEFT JOIN public.inventory_items ii ON ii.id = t.inventory_item_id
      WHERE t.sale_id = s.id),
    'store', ` + sqlStoreSnapshot + `
  )::text
  FROM public.sales s
  LEFT JOIN public.parties p ON p.id = s.party_id
  WHERE s.id = $1
), '')`

const sqlPurchaseSnapshot = `
SELECT COALESCE((
  SELECT jsonb_build_object(
    'purchase', jsonb_build_object(
      'bill_number', pu.bill_number,
      'date', pu.date::text,
      'total', pu.total,
      'paid', pu.paid,
      'due', pu.due,
      'party', jsonb_build_object(
        'name', p.name, 'number', p.number, 'address', p.address)),
    'items', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'item_cost', pi.item_cost,
        'inventory', jsonb_build_object(
          'brand', ii.brand, 'model', ii.model, 'imei', ii.imei,
          'ram_rom', ii.ram_rom, 'color', ii.color,
          'purchase_price', ii.purchase_price))
      ), '[]'::jsonb)
      FROM public.purchase_items pi
      LEFT JOIN public.inventory_items ii ON ii.id = pi.inventory_item_id
      WHERE pi.purchase_id = pu.id),
    'store', ` + sqlStoreSnapshot + `
  )::text
  FROM public.purchases pu
  LEFT JOIN public.parties p ON p.id = pu.party_id
  WHERE pu.id = $1
), '')`

const sqlProformaSnapshot = `
SELECT COALESCE((
  SELECT jsonb_build_object(
    'proforma', jsonb_build_object(
      'bill_number', pr.bill_number,
      'date', pr.date::text,
      'total', pr.total,
      'discount', pr.discount,
      'trade_in_credit', pr.trade_in_credit,
      'final_total', pr.final_total,
      'party', jsonb_build_object(
        'name', p.name, 'number', p.number, 'address', p.address)),
    'items', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'description', pi.description, 'qty', pi.qty, 'rate', pi.rate,
        'discount', pi.discount, 'value', pi.value,
        'inventory_item_id', pi.inventory_item_id,
        'inventory', jsonb_build_object(
          'brand', ii.brand, 'model', ii.model, 'imei', ii.imei,
          'ram_rom', ii.ram_rom, 'color', ii.color))
      ), '[]'::jsonb)
      FROM public.proforma_invoice_items pi
      LEFT JOIN public.inventory_items ii ON ii.id = pi.inventory_item_id
      WHERE pi.proforma_invoice_id = pr.id),
    'trade_ins', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'description', pt.description, 'qty', pt.qty,
        'rate', pt.rate, 'value', pt.value)
      ), '[]'::jsonb)
      FROM public.proforma_trade_ins pt
      WHERE pt.proforma_invoice_id = pr.id),
    'store', ` + sqlStoreSnapshot + `
  )::text
  FROM public.proforma_invoices pr
  LEFT JOIN public.parties p ON p.id = pr.party_id
  WHERE pr.id = $1
), '')`

// sqlReceiptSnapshot builds the receipt statement for one direction: the
// payment row with its party/bank-account/payment-mode embeds, the linked
// invoice context (NULL when unbound or the linked row is gone — the
// previous loader tolerated both), and the store block.
func sqlReceiptSnapshot(direction PaymentDirection) string {
	table, refColumn := "payments_in", "sale_id"
	linked := `
      (SELECT jsonb_build_object(
         'bill_number', s.bill_number, 'date', s.date::text,
         'final_total', s.final_total, 'paid', s.paid, 'due', s.due)
       FROM public.sales s WHERE s.id = pin.sale_id)`
	if direction == PaymentOut {
		table, refColumn = "payments_out", "purchase_id"
		linked = `
      (SELECT jsonb_build_object(
         'bill_number', pu.bill_number, 'date', pu.date::text,
         'total', pu.total, 'paid', pu.paid, 'due', pu.due)
       FROM public.purchases pu WHERE pu.id = pin.purchase_id)`
	}
	return `
SELECT COALESCE((
  SELECT jsonb_build_object(
    'payment', jsonb_build_object(
      'id', pin.id, 'amount', pin.amount, 'date', pin.date::text,
      '` + refColumn + `', pin.` + refColumn + `,
      'party', jsonb_build_object(
        'name', p.name, 'number', p.number, 'address', p.address),
      'bank_account', ba.name,
      'payment_mode', pm.name),
    'invoice', ` + linked + `,
    'store', ` + sqlStoreSnapshot + `
  )::text
  FROM public.` + table + ` pin
  LEFT JOIN public.parties p ON p.id = pin.party_id
  LEFT JOIN public.bank_accounts ba ON ba.id = pin.bank_account_id
  LEFT JOIN public.payment_modes pm ON pm.id = pin.payment_mode_id
  WHERE pin.id = $1
), '')`
}

// sqlStatementSnapshot builds the statement statement for one direction:
// the invoice/bill header (purchases keep the evident-intent mapping
// final_total = total, matching the previous loader), the ordered payment
// history (date ASC, created_at ASC — the previous loader's exact order),
// and the store block.
func sqlStatementSnapshot(direction PaymentDirection) string {
	if direction == PaymentIn {
		return `
SELECT COALESCE((
  SELECT jsonb_build_object(
    'invoice', jsonb_build_object(
      'id', s.id, 'bill_number', s.bill_number, 'date', s.date::text,
      'final_total', s.final_total, 'total', s.total, 'paid', s.paid, 'due', s.due,
      'party', jsonb_build_object(
        'name', p.name, 'number', p.number, 'address', p.address)),
    'payments', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'date', pin.date::text, 'amount', pin.amount, 'payment_mode', pm.name)
        ORDER BY pin.date ASC, pin.created_at ASC), '[]'::jsonb)
      FROM public.payments_in pin
      LEFT JOIN public.payment_modes pm ON pm.id = pin.payment_mode_id
      WHERE pin.sale_id = s.id),
    'store', ` + sqlStoreSnapshot + `
  )::text
  FROM public.sales s
  LEFT JOIN public.parties p ON p.id = s.party_id
  WHERE s.id = $1
), '')`
	}
	return `
SELECT COALESCE((
  SELECT jsonb_build_object(
    'invoice', jsonb_build_object(
      'id', pu.id, 'bill_number', pu.bill_number, 'date', pu.date::text,
      'final_total', pu.total, 'total', pu.total, 'paid', pu.paid, 'due', pu.due,
      'party', jsonb_build_object(
        'name', p.name, 'number', p.number, 'address', p.address)),
    'payments', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'date', pout.date::text, 'amount', pout.amount, 'payment_mode', pm.name)
        ORDER BY pout.date ASC, pout.created_at ASC), '[]'::jsonb)
      FROM public.payments_out pout
      LEFT JOIN public.payment_modes pm ON pm.id = pout.payment_mode_id
      WHERE pout.purchase_id = pu.id),
    'store', ` + sqlStoreSnapshot + `
  )::text
  FROM public.purchases pu
  LEFT JOIN public.parties p ON p.id = pu.party_id
  WHERE pu.id = $1
), '')`
}

// ── Snapshot envelopes (the JSON row shapes mirror the previous loaders'
// scans one-for-one; the row types themselves live in service.go/types.go) ──

type saleSnapshotEnvelope struct {
	Sale     *saleRow      `json:"sale"`
	Items    []saleItemRow `json:"items"`
	TradeIns []tradeInRow  `json:"trade_ins"`
	Store    *Store        `json:"store"`
}

type purchaseSnapshotEnvelope struct {
	Purchase *purchaseRow      `json:"purchase"`
	Items    []purchaseItemRow `json:"items"`
	Store    *Store            `json:"store"`
}

type proformaSnapshotEnvelope struct {
	Proforma *proformaRow         `json:"proforma"`
	Items    []proformaItemRow    `json:"items"`
	TradeIns []proformaTradeInRow `json:"trade_ins"`
	Store    *Store               `json:"store"`
}

type receiptSnapshotEnvelope struct {
	Payment *paymentRow            `json:"payment"`
	Invoice *receiptInvoiceContext `json:"invoice"`
	Store   *Store                 `json:"store"`
}

type statementSnapshotEnvelope struct {
	Invoice  statementInvoiceRow     `json:"invoice"`
	Payments []StatementPaymentEntry `json:"payments"`
	Store    *Store                  `json:"store"`
}

// fetchSnapshot runs one snapshot statement and returns the canonical
// snapshot text ("" → the document's primary row is gone → the caller maps
// its not-found error). The whole window — round trip + decode — is the
// composition's dbLoad stage.
func (s *Service) fetchSnapshot(ctx context.Context, t *stageTimings, sql, id string) (string, error) {
	dbStart := time.Now()
	defer func() { t.addDBLoad(time.Since(dbStart)) }()
	var text string
	if err := s.pool.QueryRow(ctx, sql, id).Scan(&text); err != nil {
		return "", internal(err)
	}
	if text == "" {
		return "", nil
	}
	return text, nil
}

// decodeSnapshot unmarshals the canonical snapshot text. The text is the
// version input, so decode failures are hard internal errors.
func decodeSnapshot(text string, env any) error {
	if err := json.Unmarshal([]byte(text), env); err != nil {
		return internal(err)
	}
	return nil
}

// ── The five consolidated composition loaders ──────────────────────────────

// loadSaleComposition loads the full sale invoice input set (header, items,
// trade-ins, store) in ONE round trip and issues the canonical version.
// Shared by the HTTP render path and the messaging compose path.
func (s *Service) loadSaleComposition(ctx context.Context, t *stageTimings, saleID string) (saleRow, []saleItemRow, []tradeInRow, *Store, string, error) {
	text, err := s.fetchSnapshot(ctx, t, sqlSaleSnapshot, saleID)
	if err != nil {
		return saleRow{}, nil, nil, nil, "", err
	}
	if text == "" {
		return saleRow{}, nil, nil, nil, "", invoiceNotFound()
	}
	version := documentVersion(RendererRevision, "sale_invoice", saleID, text)
	var env saleSnapshotEnvelope
	if err := decodeSnapshot(text, &env); err != nil {
		return saleRow{}, nil, nil, nil, "", err
	}
	if env.Sale == nil {
		return saleRow{}, nil, nil, nil, "", invoiceNotFound()
	}
	if env.Store == nil {
		return saleRow{}, nil, nil, nil, "", storeNotConfigured()
	}
	return *env.Sale, env.Items, env.TradeIns, env.Store, version, nil
}

// loadPurchaseComposition loads the full purchase bill input set in ONE
// round trip and issues the canonical version.
func (s *Service) loadPurchaseComposition(ctx context.Context, t *stageTimings, purchaseID string) (purchaseRow, []purchaseItemRow, *Store, string, error) {
	text, err := s.fetchSnapshot(ctx, t, sqlPurchaseSnapshot, purchaseID)
	if err != nil {
		return purchaseRow{}, nil, nil, "", err
	}
	if text == "" {
		return purchaseRow{}, nil, nil, "", invoiceNotFound()
	}
	version := documentVersion(RendererRevision, "purchase_bill", purchaseID, text)
	var env purchaseSnapshotEnvelope
	if err := decodeSnapshot(text, &env); err != nil {
		return purchaseRow{}, nil, nil, "", err
	}
	if env.Purchase == nil {
		return purchaseRow{}, nil, nil, "", invoiceNotFound()
	}
	if env.Store == nil {
		return purchaseRow{}, nil, nil, "", storeNotConfigured()
	}
	return *env.Purchase, env.Items, env.Store, version, nil
}

// loadProformaComposition loads the full proforma quotation input set in
// ONE round trip and issues the canonical version.
func (s *Service) loadProformaComposition(ctx context.Context, t *stageTimings, proformaID string) (proformaRow, []proformaItemRow, []proformaTradeInRow, *Store, string, error) {
	text, err := s.fetchSnapshot(ctx, t, sqlProformaSnapshot, proformaID)
	if err != nil {
		return proformaRow{}, nil, nil, nil, "", err
	}
	if text == "" {
		return proformaRow{}, nil, nil, nil, "", invoiceNotFound()
	}
	version := documentVersion(RendererRevision, "proforma_quotation", proformaID, text)
	var env proformaSnapshotEnvelope
	if err := decodeSnapshot(text, &env); err != nil {
		return proformaRow{}, nil, nil, nil, "", err
	}
	if env.Proforma == nil {
		return proformaRow{}, nil, nil, nil, "", invoiceNotFound()
	}
	if env.Store == nil {
		return proformaRow{}, nil, nil, nil, "", storeNotConfigured()
	}
	return *env.Proforma, env.Items, env.TradeIns, env.Store, version, nil
}

// loadReceiptComposition loads a payment row (with embeds) plus its linked
// invoice context (nil when unbound or the linked row is gone) plus the
// store, in ONE round trip, and issues the canonical version.
func (s *Service) loadReceiptComposition(ctx context.Context, t *stageTimings, paymentID string, direction PaymentDirection) (paymentRow, *receiptInvoiceContext, *Store, string, error) {
	kind := "payment_receipt_in"
	if direction == PaymentOut {
		kind = "payment_receipt_out"
	}
	text, err := s.fetchSnapshot(ctx, t, sqlReceiptSnapshot(direction), paymentID)
	if err != nil {
		return paymentRow{}, nil, nil, "", err
	}
	if text == "" {
		return paymentRow{}, nil, nil, "", paymentNotFound()
	}
	version := documentVersion(RendererRevision, kind, paymentID, text)
	var env receiptSnapshotEnvelope
	if err := decodeSnapshot(text, &env); err != nil {
		return paymentRow{}, nil, nil, "", err
	}
	if env.Payment == nil {
		return paymentRow{}, nil, nil, "", paymentNotFound()
	}
	if env.Store == nil {
		return paymentRow{}, nil, nil, "", storeNotConfigured()
	}
	return *env.Payment, env.Invoice, env.Store, version, nil
}

// loadStatementComposition loads the invoice header, the ordered payment
// history, and the store in ONE round trip, and issues the canonical
// version. The statement's composition date (today) participates in the
// version — a statement rendered on a later day is a different document —
// and the SAME today is returned for the model build, so the version and
// the render can never disagree.
func (s *Service) loadStatementComposition(ctx context.Context, t *stageTimings, invoiceID string, direction PaymentDirection) (statementInvoiceRow, []StatementPaymentEntry, *Store, string, string, error) {
	kind := "payment_statement_in"
	if direction == PaymentOut {
		kind = "payment_statement_out"
	}
	text, err := s.fetchSnapshot(ctx, t, sqlStatementSnapshot(direction), invoiceID)
	if err != nil {
		return statementInvoiceRow{}, nil, nil, "", "", err
	}
	if text == "" {
		return statementInvoiceRow{}, nil, nil, "", "", invoiceNotFound()
	}
	today := s.now()
	version := documentVersion(RendererRevision, kind, invoiceID, text, today)
	var env statementSnapshotEnvelope
	if err := decodeSnapshot(text, &env); err != nil {
		return statementInvoiceRow{}, nil, nil, "", "", err
	}
	if env.Invoice.ID == "" {
		return statementInvoiceRow{}, nil, nil, "", "", invoiceNotFound()
	}
	if env.Store == nil {
		return statementInvoiceRow{}, nil, nil, "", "", storeNotConfigured()
	}
	return env.Invoice, env.Payments, env.Store, today, version, nil
}
