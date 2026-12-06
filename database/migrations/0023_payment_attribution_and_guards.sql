-- ─────────────────────────────────────────────────────────────────────────────
-- 0023 — Payment attribution and write guards.
--
-- Third migration of the financial-year/accounting refactor (target design:
-- docs/analysis/FY_REFACTOR_TARGET_ARCHITECTURE.md §2 and §3).
--
-- WHAT CHANGES
--   1. Payment-date attribution: receive_payment / pay_purchase now record
--      every payment (and its ledger row) in the financial year of the
--      PAYMENT DATE, not the bill's year. The payment stays linked to its
--      original bill while belonging to its own accounting period — the
--      mandatory cross-year collection behavior:
--        * an old invoice remains an invoice of its own year permanently;
--        * a later payment belongs to the payment's year;
--        * the bill's live paid/due (current outstanding) still decreases;
--        * the closed year's closing snapshot is never rewritten.
--   2. Full payment guard set (every check fires BEFORE any write, so a
--      refused call is side-effect free):
--        * amount must be positive (0014 invariant, preserved);
--        * the bill must exist, be ACTIVE, and is locked FOR UPDATE;
--        * amount ≤ remaining due under that lock (no overpayment);
--        * the payment date resolves to an existing, OPEN financial year;
--        * payment date ≥ bill date;
--        * payment date ≤ business date (no future-dated payments);
--        * payment + ledger rows are inserted in the payment's year;
--        * the automatic-receipt hook is preserved atomically.
--   3. add_funds / transfer_funds: the financial-year row is now locked
--      FOR UPDATE before any check (closes the close-vs-funds interleave)
--      and must be exactly OPEN (upcoming years are rejected too, not just
--      closed ones).
--   4. Status guards converted to the 3-state lifecycle: cancel_sale,
--      delete_sale, update_sale, create_proforma, update_proforma and
--      void_proforma checked the legacy 2-state `status <> 'active'`,
--      which after 0021 would reject EVERY call. They now require exactly
--      `open`, with distinct closed/upcoming messages (0022 convention).
--   5. cancel_sale derives its reversal dates from private.business_date()
--      (the one authoritative business date) instead of current_date.
--   6. create_proforma / update_proforma quote devices from the WHOLE
--      current stock (canonical devices — the acquisition-year restriction
--      is removed, matching create_sale / search_inventory in 0022).
--
-- WHAT DOES NOT CHANGE
--   Closed-year write triggers and grant hardening arrive in 0024.
--
-- NO PRODUCTION STEP: this migration is applied to TEST only (canonical
-- runner). Production promotion is a separately authorized operation.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1. receive_payment: payment-year attribution + full guard set ──────────

CREATE OR REPLACE FUNCTION public.receive_payment(
  p_sale_id uuid,
  p_amount numeric,
  p_date date,
  p_bank_account_id uuid,
  p_payment_mode_id uuid DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  s record;
  fy public.financial_years;
  pi_id uuid;
BEGIN
  -- Payment-amount invariant at the trust boundary (0014): a payment must
  -- be a positive amount, rejected before any row is locked or written.
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Enter a payment amount greater than zero';
  END IF;
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Payment date is required';
  END IF;

  SELECT paid, due, party_id, financial_year_id, date, status INTO s
    FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'This sale is cancelled — payments can no longer be received against it';
  END IF;
  IF p_amount > s.due THEN
    RAISE EXCEPTION 'Cannot exceed due amount';
  END IF;

  -- The payment belongs to the financial year of ITS OWN DATE. The bill may
  -- belong to any year (including a closed one — cross-year collection);
  -- only the payment's own period must be open for business. The year row
  -- is locked FOR UPDATE so a concurrent close of that year serializes
  -- against every payment posted into it (and vice versa).
  SELECT * INTO fy FROM public.financial_years
   WHERE p_date >= start_date AND p_date <= end_date FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No financial year covers the payment date %', p_date;
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'The payment date % falls in a closed financial year — payments can only be recorded in the open year', p_date;
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'The payment date % falls in a financial year that has not been opened yet', p_date;
  END IF;
  IF p_date < s.date THEN
    RAISE EXCEPTION 'Payment date cannot be before the invoice date (%)', s.date;
  END IF;
  IF p_date > private.business_date() THEN
    RAISE EXCEPTION 'Payment date cannot be in the future';
  END IF;

  -- Current-outstanding maintenance on the bill (its own year may be closed;
  -- only paid/due move — the 0024 trigger family allows exactly this).
  UPDATE public.sales SET paid = s.paid + p_amount, due = s.due - p_amount
   WHERE id = p_sale_id;

  INSERT INTO public.payments_in (
    sale_id, party_id, amount, bank_account_id, payment_mode_id, date, financial_year_id
  ) VALUES (
    p_sale_id, s.party_id, p_amount, p_bank_account_id, p_payment_mode_id, p_date, fy.id
  ) RETURNING id INTO pi_id;

  INSERT INTO public.account_transactions (
    bank_account_id, payment_mode_id, type, amount, date,
    reference_type, reference_id, financial_year_id
  ) VALUES (
    p_bank_account_id, p_payment_mode_id, 'credit', p_amount, p_date,
    'payment_in', pi_id, fy.id
  );

  -- Automatic receipt for a SUBSEQUENT payment (when the store switch is
  -- ON): same transaction as the payment itself — atomic durability.
  PERFORM private.create_auto_receipt_job('in', pi_id);
END;
$$;

-- ─── 2. pay_purchase: the Payment Out twin (same guard set) ─────────────────

CREATE OR REPLACE FUNCTION public.pay_purchase(
  p_purchase_id uuid,
  p_amount numeric,
  p_date date,
  p_bank_account_id uuid,
  p_payment_mode_id uuid DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  p record;
  fy public.financial_years;
  po_id uuid;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Enter a payment amount greater than zero';
  END IF;
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Payment date is required';
  END IF;

  SELECT paid, due, party_id, financial_year_id, date, status INTO p
    FROM public.purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase not found';
  END IF;
  IF p.status <> 'active' THEN
    RAISE EXCEPTION 'This purchase is cancelled — payments can no longer be made against it';
  END IF;
  IF p_amount > p.due THEN
    RAISE EXCEPTION 'Cannot exceed due amount';
  END IF;

  SELECT * INTO fy FROM public.financial_years
   WHERE p_date >= start_date AND p_date <= end_date FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No financial year covers the payment date %', p_date;
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'The payment date % falls in a closed financial year — payments can only be recorded in the open year', p_date;
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'The payment date % falls in a financial year that has not been opened yet', p_date;
  END IF;
  IF p_date < p.date THEN
    RAISE EXCEPTION 'Payment date cannot be before the bill date (%)', p.date;
  END IF;
  IF p_date > private.business_date() THEN
    RAISE EXCEPTION 'Payment date cannot be in the future';
  END IF;

  UPDATE public.purchases SET paid = p.paid + p_amount, due = p.due - p_amount
   WHERE id = p_purchase_id;

  INSERT INTO public.payments_out (
    purchase_id, party_id, amount, bank_account_id, payment_mode_id, date, financial_year_id
  ) VALUES (
    p_purchase_id, p.party_id, p_amount, p_bank_account_id, p_payment_mode_id, p_date, fy.id
  ) RETURNING id INTO po_id;

  INSERT INTO public.account_transactions (
    bank_account_id, payment_mode_id, type, amount, date,
    reference_type, reference_id, financial_year_id
  ) VALUES (
    p_bank_account_id, p_payment_mode_id, 'debit', p_amount, p_date,
    'payment_out', po_id, fy.id
  );

  -- Automatic receipt for a SUBSEQUENT payment (Payment Out switch).
  PERFORM private.create_auto_receipt_job('out', po_id);
END;
$$;

-- Re-apply the established grant posture for the two replaced public RPCs
-- (0007/0014 convention: CREATE OR REPLACE resets nothing, the posture is
-- restated so the migration is self-describing; 0024 hardens it).
GRANT EXECUTE ON FUNCTION public.receive_payment(uuid, numeric, date, uuid, uuid) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.pay_purchase(uuid, numeric, date, uuid, uuid) TO authenticated, anon;

-- ─── 3. add_funds / transfer_funds: locked, exactly-open year ───────────────

CREATE OR REPLACE FUNCTION public.add_funds(
  p_bank_account_id uuid,
  p_amount numeric,
  p_date date,
  p_financial_year_id uuid,
  p_notes text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  fy record;
  fund_id uuid;
  trimmed_notes text := NULLIF(btrim(coalesce(p_notes, '')), '');
BEGIN
  -- FOR UPDATE closes the close-vs-funds interleave: a concurrent year
  -- close on this FY serializes against every fund addition.
  SELECT id, start_date, end_date, status INTO fy
    FROM public.financial_years WHERE id = p_financial_year_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;
  IF p_date < fy.start_date OR p_date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within financial year range (% to %)', fy.start_date, fy.end_date;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.bank_accounts WHERE id = p_bank_account_id) THEN
    RAISE EXCEPTION 'Bank account not found';
  END IF;

  INSERT INTO public.account_fund_entries (bank_account_id, amount, date, notes, financial_year_id)
  VALUES (p_bank_account_id, p_amount, p_date, trimmed_notes, p_financial_year_id)
  RETURNING id INTO fund_id;

  INSERT INTO public.account_transactions (
    bank_account_id, payment_mode_id, type, amount, date,
    reference_type, reference_id, financial_year_id, notes
  ) VALUES (
    p_bank_account_id, NULL, 'credit', p_amount, p_date,
    'add_funds', fund_id, p_financial_year_id, trimmed_notes
  );

  RETURN fund_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.transfer_funds(
  p_from_bank_account_id uuid,
  p_to_bank_account_id uuid,
  p_amount numeric,
  p_date date,
  p_financial_year_id uuid,
  p_notes text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  fy record;
  transfer_id uuid;
  group_id uuid;
  source_balance numeric;
  trimmed_notes text := NULLIF(btrim(coalesce(p_notes, '')), '');
BEGIN
  IF p_from_bank_account_id = p_to_bank_account_id THEN
    RAISE EXCEPTION 'Source and destination accounts must be different';
  END IF;

  -- FOR UPDATE serializes concurrent transfers AND the close-vs-transfer
  -- interleave on the same year (the balance check below is TOCTOU-safe
  -- once every writer takes this lock first).
  SELECT id, start_date, end_date, status INTO fy
    FROM public.financial_years WHERE id = p_financial_year_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;
  IF p_date < fy.start_date OR p_date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within financial year range (% to %)', fy.start_date, fy.end_date;
  END IF;

  IF (SELECT count(*) FROM public.bank_accounts WHERE id IN (p_from_bank_account_id, p_to_bank_account_id)) <> 2 THEN
    RAISE EXCEPTION 'One or both bank accounts not found';
  END IF;

  SELECT sum(CASE WHEN type = 'credit' THEN amount ELSE -amount END) INTO source_balance
    FROM public.account_transactions
   WHERE bank_account_id = p_from_bank_account_id AND financial_year_id = p_financial_year_id;

  IF coalesce(source_balance, 0) < p_amount THEN
    RAISE EXCEPTION 'Insufficient balance. Source account has %s Rs. available.',
      public.money_text(coalesce(source_balance, 0));
  END IF;

  INSERT INTO public.account_transfers (
    from_bank_account_id, to_bank_account_id, amount, date, notes, financial_year_id
  ) VALUES (
    p_from_bank_account_id, p_to_bank_account_id, p_amount, p_date, trimmed_notes, p_financial_year_id
  ) RETURNING id INTO transfer_id;

  group_id := gen_random_uuid();

  INSERT INTO public.account_transactions (
    bank_account_id, payment_mode_id, type, amount, date,
    reference_type, reference_id, financial_year_id, notes, transfer_group_id
  ) VALUES (
    p_from_bank_account_id, NULL, 'debit', p_amount, p_date,
    'transfer', transfer_id, p_financial_year_id, trimmed_notes, group_id
  );

  INSERT INTO public.account_transactions (
    bank_account_id, payment_mode_id, type, amount, date,
    reference_type, reference_id, financial_year_id, notes, transfer_group_id
  ) VALUES (
    p_to_bank_account_id, NULL, 'credit', p_amount, p_date,
    'transfer', transfer_id, p_financial_year_id, trimmed_notes, group_id
  );

  RETURN transfer_id;
END;
$$;

-- ─── 4. cancel_sale: 3-state guard + authoritative business date ────────────
-- The 0019 body with exactly two changes: the FY-status guard (the legacy
-- `<> 'active'` check would reject every call after 0021) and the reversal
-- date source (private.business_date() — the single authoritative date).

CREATE OR REPLACE FUNCTION public.cancel_sale(p_sale_id uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  s record;
  ti record;
  fy public.financial_years;
  v_purchase_id uuid;
  resold jsonb := '[]'::jsonb;
  v_reversal_date date;
  pi_row record;
BEGIN
  SELECT status, financial_year_id INTO s
    FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'Only an active sale can be cancelled';
  END IF;
  SELECT * INTO fy FROM public.financial_years WHERE id = s.financial_year_id FOR UPDATE;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot cancel a sale in a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  -- The payment-reversal ledger rows belong to the sale's financial year,
  -- so their date must lie within that year: the cancellation date (the
  -- authoritative business date) clamped into the year's inclusive bounds.
  -- With a normal clock (inside the year) this is exactly the business date.
  -- (Every payment of an open-year sale is necessarily dated in that same
  -- open year — payments resolve their year from their own date and only
  -- one year is open — so reversing them here is period-consistent.)
  v_reversal_date := GREATEST(fy.start_date, LEAST(private.business_date(), fy.end_date));

  -- 1. Mark cancelled.
  UPDATE public.sales SET status = 'cancelled' WHERE id = p_sale_id;

  -- 2. Return sold inventory to stock.
  UPDATE public.inventory_items SET status = 'in_stock'
   WHERE id IN (SELECT inventory_item_id FROM public.sale_items WHERE sale_id = p_sale_id);

  -- 3. Reverse payment_in entries (debit, dated the clamped cancellation
  --    date, referencing the sale).
  FOR pi_row IN
    SELECT amount, bank_account_id FROM public.payments_in WHERE sale_id = p_sale_id
  LOOP
    INSERT INTO public.account_transactions (
      bank_account_id, type, amount, date, reference_type, reference_id, financial_year_id
    ) VALUES (
      pi_row.bank_account_id, 'debit', pi_row.amount, v_reversal_date, 'sale_cancelled', p_sale_id, s.financial_year_id
    );
  END LOOP;

  -- 4. Trade-ins: reverse the linked hidden purchase when the device is
  --    still in stock; otherwise cancel the purchase (resold case).
  --    Device identity is read through the Inventory relationship.
  FOR ti IN
    SELECT t.id, t.inventory_item_id, t.credit_value, t.mrp,
           i.brand, i.model, i.imei, i.ram_rom, i.color, i.status AS item_status
      FROM public.trade_ins t
      JOIN public.inventory_items i ON i.id = t.inventory_item_id
     WHERE t.sale_id = p_sale_id
     ORDER BY t.id
  LOOP
    SELECT p.purchase_id INTO v_purchase_id
      FROM public.purchase_items p
     WHERE p.inventory_item_id = ti.inventory_item_id
     ORDER BY p.purchase_id
     LIMIT 1;

    IF ti.item_status = 'in_stock' THEN
      -- Full reversal: trade_in row first (it references the inventory
      -- item), then the acquisition mapping/purchase, then the device.
      DELETE FROM public.trade_ins WHERE id = ti.id;
      IF v_purchase_id IS NOT NULL THEN
        DELETE FROM public.purchase_items WHERE purchase_id = v_purchase_id;
        DELETE FROM public.purchases WHERE id = v_purchase_id;
      END IF;
      DELETE FROM public.inventory_items WHERE id = ti.inventory_item_id;
    ELSE
      IF v_purchase_id IS NOT NULL THEN
        UPDATE public.purchases SET status = 'cancelled' WHERE id = v_purchase_id;
      END IF;
      resold := resold || jsonb_build_object(
        'id', ti.id,
        'sale_id', p_sale_id,
        'inventory_item_id', ti.inventory_item_id,
        'brand', ti.brand,
        'model', ti.model,
        'imei', ti.imei,
        'ram_rom', ti.ram_rom,
        'color', ti.color,
        'credit_value', ti.credit_value,
        'mrp', ti.mrp,
        'purchase_id', v_purchase_id,
        'status', ti.item_status
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object('resold', resold);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cancel_sale(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_sale(uuid) TO authenticated, service_role;

-- ─── 5. delete_sale: 3-state guard ──────────────────────────────────────────
-- The 0011 body with exactly the FY-status guard replaced.

CREATE OR REPLACE FUNCTION public.delete_sale(p_sale_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  s record;
  ti record;
  v_purchase_id uuid;
  fy public.financial_years;
BEGIN
  SELECT status, financial_year_id, paid, proforma_id INTO s
    FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'Only an active sale can be deleted';
  END IF;
  SELECT * INTO fy FROM public.financial_years WHERE id = s.financial_year_id FOR UPDATE;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot delete a sale in a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;
  IF s.paid > 0 THEN
    RAISE EXCEPTION 'Cannot delete: payment has already been received.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payments_in WHERE sale_id = p_sale_id) THEN
    RAISE EXCEPTION 'Cannot delete: payment records exist for this sale.';
  END IF;

  FOR ti IN
    SELECT t.id, t.inventory_item_id, i.status AS item_status
      FROM public.trade_ins t
      JOIN public.inventory_items i ON i.id = t.inventory_item_id
     WHERE t.sale_id = p_sale_id
     ORDER BY t.id
  LOOP
    IF ti.item_status IS DISTINCT FROM 'in_stock' THEN
      RAISE EXCEPTION 'Cannot delete: trade-in device has already been resold.';
    END IF;
  END LOOP;

  -- FK-safe deletion order: relationship rows before the rows they
  -- reference. No lucky ordering required.
  FOR ti IN
    SELECT t.id, t.inventory_item_id FROM public.trade_ins t
     WHERE t.sale_id = p_sale_id ORDER BY t.id
  LOOP
    SELECT p.purchase_id INTO v_purchase_id
      FROM public.purchase_items p
     WHERE p.inventory_item_id = ti.inventory_item_id
     ORDER BY p.purchase_id
     LIMIT 1;
    DELETE FROM public.trade_ins WHERE id = ti.id;
    IF v_purchase_id IS NOT NULL THEN
      DELETE FROM public.purchase_items WHERE purchase_id = v_purchase_id;
      DELETE FROM public.purchases WHERE id = v_purchase_id;
    END IF;
    DELETE FROM public.inventory_items WHERE id = ti.inventory_item_id;
  END LOOP;

  UPDATE public.inventory_items SET status = 'in_stock'
   WHERE id IN (SELECT inventory_item_id FROM public.sale_items WHERE sale_id = p_sale_id);

  DELETE FROM public.sale_items WHERE sale_id = p_sale_id;
  DELETE FROM public.sales WHERE id = p_sale_id;

  -- The originating proforma (if any) becomes convertible again: its
  -- sale graph no longer exists, so 'converted' would be a lie.
  IF s.proforma_id IS NOT NULL THEN
    UPDATE public.proforma_invoices
       SET status = 'active'
     WHERE id = s.proforma_id
       AND status = 'converted';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_sale(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_sale(uuid) TO authenticated, service_role;

-- ─── 6. update_sale: 3-state guard ──────────────────────────────────────────
-- The 0011 body with exactly the FY-status guard replaced.

CREATE OR REPLACE FUNCTION public.update_sale(payload jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  s record;
  fy record;
  elem jsonb;
  v_total numeric := 0;
  v_final numeric;
  v_due numeric;
  v_count integer;
BEGIN
  SELECT status, financial_year_id, paid, trade_in_credit INTO s
    FROM public.sales WHERE id = (payload->>'sale_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'Only an active sale can be edited';
  END IF;

  SELECT * INTO fy FROM public.financial_years WHERE id = s.financial_year_id FOR UPDATE;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot edit a sale in a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  IF (payload->>'date')::date IS NULL
     OR (payload->>'date')::date < fy.start_date
     OR (payload->>'date')::date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', fy.start_date, fy.end_date;
  END IF;
  IF COALESCE((payload->>'discount')::numeric, 0) < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  SELECT count(*) INTO v_count FROM public.sale_items WHERE sale_id = (payload->>'sale_id')::uuid;
  IF private.jsonb_array_len(payload->'items') <> v_count THEN
    RAISE EXCEPTION 'The sale items cannot be added or removed here — every item must be priced';
  END IF;

  FOR elem IN SELECT * FROM jsonb_array_elements(payload->'items') LOOP
    IF NOT EXISTS (SELECT 1 FROM public.sale_items
                    WHERE id = (elem->>'sale_item_id')::uuid
                      AND sale_id = (payload->>'sale_id')::uuid) THEN
      RAISE EXCEPTION 'Sale item % does not belong to this sale', elem->>'sale_item_id';
    END IF;
    IF (elem->>'sold_price')::numeric < 0 THEN
      RAISE EXCEPTION 'Sold price cannot be negative';
    END IF;
    v_total := v_total + (elem->>'sold_price')::numeric;
  END LOOP;

  v_final := GREATEST(0, v_total - COALESCE((payload->>'discount')::numeric, 0) - s.trade_in_credit);
  IF v_final < s.paid THEN
    RAISE EXCEPTION 'New total (%s Rs.) cannot be less than the already-received payment (%s Rs.).',
      public.money_text(v_final), public.money_text(s.paid);
  END IF;
  v_due := GREATEST(0, v_final - s.paid);

  FOR elem IN SELECT * FROM jsonb_array_elements(payload->'items') LOOP
    UPDATE public.sale_items SET sold_price = (elem->>'sold_price')::numeric
     WHERE id = (elem->>'sale_item_id')::uuid;
  END LOOP;

  UPDATE public.sales
     SET date = (payload->>'date')::date,
         discount = COALESCE((payload->>'discount')::numeric, 0),
         total = v_total,
         final_total = v_final,
         due = v_due
   WHERE id = (payload->>'sale_id')::uuid;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_sale(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_sale(jsonb) TO authenticated, service_role;

-- ─── 7. create_proforma: 3-state guard + whole-current-stock quoting ────────
-- The 0012 body with exactly two changes: the FY-status guard, and quoted
-- devices may come from the WHOLE current stock (canonical devices — the
-- acquisition-year restriction is gone, exactly like create_sale in 0022).

CREATE OR REPLACE FUNCTION public.create_proforma(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  fy public.financial_years;
  sy text;
  ey text;
  bill_no text;
  proforma_id uuid;
  v_count integer;
  v_total numeric := 0;
  v_credit numeric := 0;
  v_final numeric;
  ti jsonb;
BEGIN
  SELECT * INTO fy FROM public.financial_years
   WHERE id = (payload->>'financial_year_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  IF (payload->>'date')::date IS NULL
     OR (payload->>'date')::date < fy.start_date
     OR (payload->>'date')::date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', fy.start_date, fy.end_date;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = (payload->>'party_id')::uuid) THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;

  IF COALESCE((payload->>'discount')::numeric, 0) < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  IF private.jsonb_array_len(payload->'items') = 0 THEN
    RAISE EXCEPTION 'A quotation needs at least one item';
  END IF;

  SELECT count(*) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem
     WHERE (elem->>'inventory_item_id')::uuid IS NULL
        OR (elem->>'rate')::numeric < 0;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Each quoted item needs an inventory item and a non-negative rate';
  END IF;

  -- Quoted devices are REAL in-stock devices of the whole current stock
  -- (canonical devices: any acquisition year — the year of the quotation
  -- does not restrict the year the device entered stock).
  SELECT count(*) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem
     WHERE NOT EXISTS (
       SELECT 1 FROM public.inventory_items i
        WHERE i.id = (elem->>'inventory_item_id')::uuid
          AND i.status = 'in_stock'
     );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'One or more quoted items are no longer available in stock.';
  END IF;

  SELECT count(DISTINCT (elem->>'inventory_item_id')::uuid) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem;
  IF v_count <> private.jsonb_array_len(payload->'items') THEN
    RAISE EXCEPTION 'The same device cannot be quoted twice';
  END IF;

  IF private.jsonb_array_len(payload->'trade_ins') > 0 THEN
    FOR ti IN SELECT * FROM jsonb_array_elements(payload->'trade_ins') LOOP
      IF btrim(COALESCE(ti->>'description', '')) = '' THEN
        RAISE EXCEPTION 'Trade-in description is required';
      END IF;
      IF (ti->>'rate')::numeric < 0 THEN
        RAISE EXCEPTION 'Trade-in rate cannot be negative';
      END IF;
      IF ti ? 'qty' AND NULLIF(ti->>'qty', '') IS NOT NULL
         AND (NULLIF(ti->>'qty', ''))::int < 1 THEN
        RAISE EXCEPTION 'Trade-in quantity must be a whole number of at least 1';
      END IF;
    END LOOP;
  END IF;

  sy := public.fy_start_year_full(fy);
  ey := public.fy_end_year_2(fy);
  bill_no := 'PI-' || sy || '-' || ey || '-' || lpad((fy.proforma_counter + 1)::text, 4, '0');

  UPDATE public.financial_years SET proforma_counter = fy.proforma_counter + 1 WHERE id = fy.id;

  INSERT INTO public.proforma_invoices (
    bill_number, party_id, total, discount, trade_in_credit, final_total,
    date, financial_year_id, status
  ) VALUES (
    bill_no,
    (payload->>'party_id')::uuid,
    0, 0, 0, 0,   -- placeholder, recomputed below in the same transaction
    (payload->>'date')::date,
    fy.id,
    'active'
  ) RETURNING id INTO proforma_id;

  INSERT INTO public.proforma_invoice_items (
    proforma_invoice_id, inventory_item_id, description, qty, rate, discount, value
  )
  SELECT proforma_id, (elem->>'inventory_item_id')::uuid, NULL, 1,
         (elem->>'rate')::numeric, 0, (elem->>'rate')::numeric
    FROM jsonb_array_elements(payload->'items') AS elem;

  IF jsonb_array_length(payload->'items') > 0 THEN
    SELECT sum(value) INTO v_total FROM public.proforma_invoice_items
     WHERE proforma_invoice_id = proforma_id;
  ELSE
    v_total := 0;
  END IF;

  IF private.jsonb_array_len(payload->'trade_ins') > 0 THEN
    INSERT INTO public.proforma_trade_ins (proforma_invoice_id, description, qty, rate, value)
    SELECT proforma_id, elem->>'description',
           COALESCE(NULLIF(elem->>'qty', '')::int, 1),
           (elem->>'rate')::numeric,
           COALESCE(NULLIF(elem->>'qty', '')::int, 1) * (elem->>'rate')::numeric
      FROM jsonb_array_elements(payload->'trade_ins') AS elem;
    SELECT sum(value) INTO v_credit FROM public.proforma_trade_ins
     WHERE proforma_invoice_id = proforma_id;
  END IF;

  v_final := GREATEST(0, v_total - COALESCE((payload->>'discount')::numeric, 0) - COALESCE(v_credit, 0));

  UPDATE public.proforma_invoices
     SET total = v_total,
         discount = COALESCE((payload->>'discount')::numeric, 0),
         trade_in_credit = COALESCE(v_credit, 0),
         final_total = v_final
   WHERE id = proforma_id;

  RETURN jsonb_build_object('proforma_id', proforma_id, 'bill_number', bill_no);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_proforma(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_proforma(jsonb) TO authenticated, service_role;

-- ─── 8. update_proforma: 3-state guard + whole-current-stock quoting ────────

CREATE OR REPLACE FUNCTION public.update_proforma(payload jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  p record;
  fy record;
  v_count integer;
  v_total numeric;
  v_credit numeric := 0;
  v_final numeric;
  ti jsonb;
BEGIN
  SELECT * INTO p FROM public.proforma_invoices
   WHERE id = (payload->>'proforma_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proforma not found';
  END IF;
  IF p.status <> 'active' THEN
    RAISE EXCEPTION 'Only an active proforma can be edited (current status: %)', p.status;
  END IF;

  SELECT * INTO fy FROM public.financial_years WHERE id = p.financial_year_id FOR UPDATE;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot edit a proforma in a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  IF (payload->>'date')::date IS NULL
     OR (payload->>'date')::date < fy.start_date
     OR (payload->>'date')::date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', fy.start_date, fy.end_date;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = (payload->>'party_id')::uuid) THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;

  IF COALESCE((payload->>'discount')::numeric, 0) < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  SELECT count(*) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem
     WHERE (elem->>'inventory_item_id')::uuid IS NULL
        OR (elem->>'rate')::numeric < 0
        OR NOT EXISTS (
          SELECT 1 FROM public.inventory_items i
           WHERE i.id = (elem->>'inventory_item_id')::uuid
             AND i.status = 'in_stock'
        );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'One or more quoted items are no longer available in stock.';
  END IF;

  SELECT count(DISTINCT (elem->>'inventory_item_id')::uuid) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem;
  IF v_count <> private.jsonb_array_len(payload->'items') THEN
    RAISE EXCEPTION 'The same device cannot be quoted twice';
  END IF;

  IF private.jsonb_array_len(payload->'items') = 0 THEN
    RAISE EXCEPTION 'A quotation needs at least one item';
  END IF;

  IF private.jsonb_array_len(payload->'trade_ins') > 0 THEN
    FOR ti IN SELECT * FROM jsonb_array_elements(payload->'trade_ins') LOOP
      IF btrim(COALESCE(ti->>'description', '')) = '' THEN
        RAISE EXCEPTION 'Trade-in description is required';
      END IF;
      IF (ti->>'rate')::numeric < 0 THEN
        RAISE EXCEPTION 'Trade-in rate cannot be negative';
      END IF;
      IF ti ? 'qty' AND NULLIF(ti->>'qty', '') IS NOT NULL
         AND (NULLIF(ti->>'qty', ''))::int < 1 THEN
        RAISE EXCEPTION 'Trade-in quantity must be a whole number of at least 1';
      END IF;
    END LOOP;
  END IF;

  -- Replace lines + proposed trade-ins wholesale (same transaction).
  DELETE FROM public.proforma_invoice_items WHERE proforma_invoice_id = p.id;
  DELETE FROM public.proforma_trade_ins WHERE proforma_invoice_id = p.id;

  INSERT INTO public.proforma_invoice_items (
    proforma_invoice_id, inventory_item_id, description, qty, rate, discount, value
  )
  SELECT p.id, (elem->>'inventory_item_id')::uuid, NULL, 1,
         (elem->>'rate')::numeric, 0, (elem->>'rate')::numeric
    FROM jsonb_array_elements(payload->'items') AS elem;

  SELECT sum(value) INTO v_total FROM public.proforma_invoice_items
   WHERE proforma_invoice_id = p.id;

  IF private.jsonb_array_len(payload->'trade_ins') > 0 THEN
    INSERT INTO public.proforma_trade_ins (proforma_invoice_id, description, qty, rate, value)
    SELECT p.id, elem->>'description',
           COALESCE(NULLIF(elem->>'qty', '')::int, 1),
           (elem->>'rate')::numeric,
           COALESCE(NULLIF(elem->>'qty', '')::int, 1) * (elem->>'rate')::numeric
      FROM jsonb_array_elements(payload->'trade_ins') AS elem;
    SELECT sum(value) INTO v_credit FROM public.proforma_trade_ins
     WHERE proforma_invoice_id = p.id;
  END IF;

  v_final := GREATEST(0, v_total - COALESCE((payload->>'discount')::numeric, 0) - COALESCE(v_credit, 0));

  UPDATE public.proforma_invoices
     SET party_id = (payload->>'party_id')::uuid,
         date = (payload->>'date')::date,
         discount = COALESCE((payload->>'discount')::numeric, 0),
         total = v_total,
         trade_in_credit = COALESCE(v_credit, 0),
         final_total = v_final
   WHERE id = p.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_proforma(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_proforma(jsonb) TO authenticated, service_role;

-- ─── 9. void_proforma: 3-state guard ────────────────────────────────────────
-- The 0011 body with exactly the FY-status guard replaced.

CREATE OR REPLACE FUNCTION public.void_proforma(p_proforma_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  p record;
  fy public.financial_years;
BEGIN
  SELECT status, financial_year_id INTO p
    FROM public.proforma_invoices WHERE id = p_proforma_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proforma not found';
  END IF;
  IF p.status <> 'active' THEN
    RAISE EXCEPTION 'Only an active proforma can be voided (current status: %)', p.status;
  END IF;
  SELECT * INTO fy FROM public.financial_years WHERE id = p.financial_year_id FOR UPDATE;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot void a proforma in a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  UPDATE public.proforma_invoices SET status = 'void' WHERE id = p_proforma_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.void_proforma(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_proforma(uuid) TO authenticated, service_role;
