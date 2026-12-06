-- ─────────────────────────────────────────────────────────────────────────────
-- 0020 — Existing Inventory-to-Purchase integration.
--
-- A manually entered inventory device (opening_entry_type='direct', typed
-- purchase_price, no purchase bill) — in stock OR already sold — can now be
-- linked to an ordinary supplier purchase bill from the Inventory page:
--
--   Inventory → Add to Purchase → New Purchase (device preloaded) → save →
--   purchase_items linkage, confirmed bill cost, no new inventory row.
--
-- Design (verified against the live TEST bodies before writing):
--
--   1. ELIGIBILITY (database-authoritative, private.inventory_lineage_documented):
--      a device is eligible iff
--        * its source is 'purchase' (trade-in devices are excluded — their
--          acquisition is already represented by the trade-in workflow:
--          hidden PUR-TRD bill + trade_ins relationship), AND
--        * NO member of its financial-year rollover lineage (the device
--          itself, every ancestor via origin_inventory_item_id, every
--          descendant whose origin chain reaches it) is a trade-in device
--          or carries ANY purchase_items row (active OR cancelled — a
--          cancelled-only linkage on a non-trade-in device is treated as
--          ambiguous history, not as an undocumented acquisition).
--      Consequences (all intended):
--        * Carried-forward copies of documented devices are ineligible
--          (the ancestor's linkage is found by walking the chain up).
--        * Reconciling an undocumented device through its current-year
--          record makes its ancestors AND future rollover descendants
--          ineligible (the chain is walked down as well).
--        * A genuine buyback is a NEW inventory row created by an ordinary
--          purchase — it is documented the moment it is bought and stays a
--          distinct acquisition from the previously-sold record's own
--          (independent) lineage.
--
--   2. PURCHASE LINE TYPES (explicit in the payload, never inferred from an
--      IMEI being present or absent in the database):
--        Type A  { inventory_item_id, purchase_price }          — existing device
--        Type B  { brand, model, imei, ram_rom, color, purchase_price,
--                  base_selling_price }                          — new device
--      One bill may mix both types freely.
--
--   3. create_purchase keeps its single-transaction shape (FY row FOR UPDATE
--      first — the serialization point — then validation, counter, header,
--      items, payments) and now also locks each referenced inventory row
--      FOR UPDATE and revalidates eligibility after the lock, so two
--      concurrent purchases can never link the same eligible device to
--      competing bills.
--
--   4. ITEM COST SNAPSHOT (purchase_items.item_cost): the bill's recorded
--      per-line cost, written by every purchase_items writer from now on.
--      Historically the only per-line cost was inventory_items.purchase_price
--      (the device's CURRENT cost), which a later price edit silently
--      rewrote. The backfill snapshots every existing row's device cost —
--      verified against TEST before this migration: 16/16 bills have
--      purchases.total = Σ device purchase_price, so the snapshot reproduces
--      every recorded bill total exactly. Trade-in and recovery lines
--      snapshot the credit value (their established semantics).
--      Readers that render a bill's own lines (purchase detail, purchase
--      PDF, purchase-register item rows) use item_cost; readers that need a
--      device's current cost (valuation, profitability, acquisitions) keep
--      using inventory_items.purchase_price.
--
--   5. create_sale / create_trade_in_purchase_bill: the ONLY change is the
--      new item_cost column on their purchase_items inserts (required by
--      NOT NULL). Numbering, credit, cancellation and recovery behavior are
--      byte-preserved from the live 0019-era bodies.
--
-- No inventory status, source, or opening_entry_type value is added; the
-- rollover copy model and origin lineage are untouched.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1. purchase_items.item_cost: add, backfill, tighten ────────────────────

ALTER TABLE public.purchase_items ADD COLUMN item_cost numeric(12, 2);

-- Backfill from the CURRENT device cost (the verified historical
-- relationship: every bill line was created with the device's price, and
-- TEST-verified 16/16 bills still agree with it today).
UPDATE public.purchase_items pi
   SET item_cost = i.purchase_price
  FROM public.inventory_items i
 WHERE i.id = pi.inventory_item_id;

-- Every purchase_items row must reference an inventory row (FK, NO ACTION)
-- whose purchase_price is NOT NULL, so the backfill cannot leave NULLs.
-- A divergent bill (device price edited after the bill) would NOT block
-- this migration: the notice below records it for the operator; the bill's
-- stored header total (purchases.total) is and remains authoritative.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.bill_number, p.total, p.status, COALESCE(SUM(pi.item_cost), 0) AS item_sum
      FROM public.purchases p
      LEFT JOIN public.purchase_items pi ON pi.purchase_id = p.id
     GROUP BY p.id, p.bill_number, p.total, p.status
     HAVING COALESCE(SUM(pi.item_cost), 0) IS DISTINCT FROM p.total
  LOOP
    RAISE NOTICE 'bill % (status %): stored total % <> sum of backfilled item costs % — device price diverged from the recorded bill; header total remains authoritative', r.bill_number, r.status, r.total, r.item_sum;
  END LOOP;
END
$$;

ALTER TABLE public.purchase_items ALTER COLUMN item_cost SET NOT NULL;

-- ─── 2. Lineage helpers (the ONE eligibility primitive) ─────────────────────

-- The full rollover lineage of the given devices: themselves, every
-- ancestor (origin_inventory_item_id chain) and every descendant (rows
-- whose origin chain reaches them). UNION (not UNION ALL) keeps it
-- cycle-safe under any data shape.
CREATE OR REPLACE FUNCTION private.inventory_lineage_ids(p_item_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
AS $$
  WITH RECURSIVE seed AS (
    SELECT unnest(p_item_ids) AS id
  ),
  up AS (
    SELECT i.id, i.origin_inventory_item_id AS nxt
      FROM public.inventory_items i
      JOIN seed ON i.id = seed.id
    UNION
    SELECT i.id, i.origin_inventory_item_id
      FROM public.inventory_items i
      JOIN up ON i.id = up.nxt
  ),
  down AS (
    SELECT i.id, i.origin_inventory_item_id AS nxt
      FROM public.inventory_items i
      JOIN seed ON i.id = seed.id
    UNION
    SELECT i.id, i.origin_inventory_item_id
      FROM public.inventory_items i
      JOIN down ON i.origin_inventory_item_id = down.id
  )
  SELECT COALESCE(array_agg(DISTINCT x.id), '{}'::uuid[])
    FROM (SELECT id FROM up UNION SELECT id FROM down) x;
$$;

-- TRUE when any lineage member already has a documented acquisition: a
-- trade-in device (acquisition represented by the trade-in workflow) or any
-- purchase_items linkage (active = documented; cancelled-only on a
-- non-trade-in device = ambiguous history → not reconcilable here).
CREATE OR REPLACE FUNCTION private.inventory_lineage_documented(p_item_ids uuid[])
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.inventory_items i
     WHERE i.id = ANY (private.inventory_lineage_ids(p_item_ids))
       AND (
         i.source = 'trade_in'
         OR EXISTS (SELECT 1 FROM public.purchase_items pi WHERE pi.inventory_item_id = i.id)
       )
  );
$$;

REVOKE EXECUTE ON FUNCTION private.inventory_lineage_ids(uuid[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION private.inventory_lineage_documented(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.inventory_lineage_ids(uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.inventory_lineage_documented(uuid[]) TO authenticated, service_role;

-- ─── 3. The eligible-device list (Inventory action + purchase picker) ───────

CREATE OR REPLACE FUNCTION public.list_purchase_eligible_items(
  p_financial_year_id uuid
)
RETURNS TABLE (
  id uuid, brand text, model text, imei text, ram_rom text, color text,
  purchase_price numeric, base_selling_price numeric, status text
)
LANGUAGE sql
STABLE
AS $$
  SELECT i.id, i.brand, i.model, i.imei, i.ram_rom, i.color,
         i.purchase_price, i.base_selling_price, i.status
    FROM public.inventory_items i
   WHERE i.financial_year_id = p_financial_year_id
     AND i.source = 'purchase'
     AND NOT private.inventory_lineage_documented(ARRAY[i.id])
   ORDER BY i.created_at DESC, i.id;
$$;

REVOKE EXECUTE ON FUNCTION public.list_purchase_eligible_items(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_purchase_eligible_items(uuid) TO authenticated, service_role;

-- ─── 4. create_purchase: mixed Type A / Type B bills, one transaction ───────

CREATE OR REPLACE FUNCTION public.create_purchase(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  fy public.financial_years;
  sy text;
  ey text;
  elem jsonb;
  i integer;
  n integer;
  dup_imei text;
  purchase_id uuid;
  bill_no text;
  v_total numeric;
  v_paid numeric;
  -- Existing-device linkage (Type A lines).
  v_existing_ids uuid[];
  v_existing_count integer;
  v_inv public.inventory_items%ROWTYPE;
  v_lineage_ids uuid[] := '{}';
  v_resolved_imeis text[];
  v_resolved_dup text;
  v_confirmed_cost numeric;
BEGIN
  SELECT * INTO fy FROM public.financial_years WHERE id = (payload->>'financial_year_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF fy.status <> 'active' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;

  IF (payload->>'date')::date IS NULL
     OR (payload->>'date')::date < fy.start_date
     OR (payload->>'date')::date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', fy.start_date, fy.end_date;
  END IF;

  n := private.jsonb_array_len(payload->'items');
  IF n = 0 THEN
    RAISE EXCEPTION 'A purchase requires at least one item';
  END IF;

  -- Per-line validation (fail BEFORE any write). Two explicit line types:
  -- Type A carries inventory_item_id (an existing device — identity comes
  -- from its inventory record, only the confirmed acquisition cost is
  -- entered); Type B is a complete new-device description (the original
  -- validation set, unchanged and in the original order).
  FOR i IN 1 .. n LOOP
    elem := payload->'items'->(i - 1);
    IF elem ? 'inventory_item_id' THEN
      IF (elem->>'purchase_price')::numeric IS NULL OR (elem->>'purchase_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Purchase price on item % must be a non-negative amount', i;
      END IF;
      IF btrim(coalesce(elem->>'inventory_item_id', '')) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'Item % references an invalid inventory item', i;
      END IF;
    ELSE
      IF btrim(coalesce(elem->>'brand', '')) = '' THEN
        RAISE EXCEPTION 'Brand is required on item %', i;
      END IF;
      IF btrim(coalesce(elem->>'model', '')) = '' THEN
        RAISE EXCEPTION 'Model is required on item %', i;
      END IF;
      IF btrim(coalesce(elem->>'imei', '')) = '' OR btrim(elem->>'imei') !~ '^[0-9]{15}$' THEN
        RAISE EXCEPTION 'IMEI on item % is invalid: it must be exactly 15 digits', i;
      END IF;
      IF btrim(coalesce(elem->>'ram_rom', '')) = '' THEN
        RAISE EXCEPTION 'RAM/ROM is required on item %', i;
      END IF;
      IF btrim(coalesce(elem->>'color', '')) = '' THEN
        RAISE EXCEPTION 'Color is required on item %', i;
      END IF;
      IF (elem->>'purchase_price')::numeric IS NULL OR (elem->>'purchase_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Purchase price on item % must be a non-negative amount', i;
      END IF;
      IF (elem->>'base_selling_price')::numeric IS NULL OR (elem->>'base_selling_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Base selling price on item % must be a non-negative amount', i;
      END IF;
    END IF;
  END LOOP;

  -- No duplicate existing-device reference within the payload itself.
  SELECT t.value->>'inventory_item_id' INTO v_resolved_dup
    FROM jsonb_array_elements(payload->'items') WITH ORDINALITY AS t(value, tord),
         jsonb_array_elements(payload->'items') WITH ORDINALITY AS u(value, uord)
   WHERE tord <> uord
     AND t.value->>'inventory_item_id' IS NOT NULL
     AND t.value->>'inventory_item_id' = u.value->>'inventory_item_id'
   LIMIT 1;
  IF v_resolved_dup IS NOT NULL THEN
    RAISE EXCEPTION 'The same existing device cannot be added to a purchase twice';
  END IF;

  -- No duplicate IMEI within the payload's new-device lines (original check;
  -- existing-device lines carry no IMEI in the payload).
  SELECT t.value->>'imei' INTO dup_imei
    FROM jsonb_array_elements(payload->'items') WITH ORDINALITY AS t(value, tord),
         jsonb_array_elements(payload->'items') WITH ORDINALITY AS u(value, uord)
   WHERE tord <> uord AND t.value->>'imei' = u.value->>'imei'
   LIMIT 1;
  IF dup_imei IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate IMEI % in the request', dup_imei;
  END IF;

  -- Collect the existing-device line references.
  SELECT array_agg(DISTINCT (e.value->>'inventory_item_id')::uuid) INTO v_existing_ids
    FROM jsonb_array_elements(payload->'items') AS e
   WHERE e.value ? 'inventory_item_id';
  v_existing_count := coalesce(array_length(v_existing_ids, 1), 0);

  IF v_existing_count > 0 THEN
    -- Lock and revalidate every referenced device AFTER the FY-row lock (the
    -- serialization point), so a concurrent purchase, sale, or manual edit is
    -- either fully visible here or fully invisible — and two purchases can
    -- never link the same eligible device to competing bills.
    FOR i IN 1 .. n LOOP
      elem := payload->'items'->(i - 1);
      IF NOT (elem ? 'inventory_item_id') THEN
        CONTINUE;
      END IF;
      SELECT * INTO v_inv FROM public.inventory_items
       WHERE id = (elem->>'inventory_item_id')::uuid FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Item %: the selected inventory device no longer exists.', i;
      END IF;
      IF v_inv.source <> 'purchase' THEN
        RAISE EXCEPTION 'Item % (IMEI %) was acquired through a trade-in and cannot be added to a supplier purchase.', i, v_inv.imei;
      END IF;
      IF v_inv.financial_year_id <> fy.id THEN
        RAISE EXCEPTION 'Item % (IMEI %) belongs to a different financial year than this purchase.', i, v_inv.imei;
      END IF;
      IF private.inventory_lineage_documented(ARRAY[v_inv.id]) THEN
        RAISE EXCEPTION 'Item % (IMEI %): its acquisition has already been recorded or is no longer eligible. Remove it from this bill and refresh the page.', i, v_inv.imei;
      END IF;
    END LOOP;

    -- The lineage of every referenced device (rollover ancestors and
    -- descendants — the same physical device's rows across financial years).
    v_lineage_ids := private.inventory_lineage_ids(v_existing_ids);
  END IF;

  -- Resolved IMEI set: existing-device IMEIs read from their (now locked)
  -- inventory rows + new-device payload IMEIs. One duplicate check covers
  -- every pairing, including a new-device line typed with an existing
  -- device's IMEI.
  v_resolved_imeis := COALESCE(ARRAY(
    SELECT btrim(x.imei)
      FROM (
        SELECT i2.imei FROM public.inventory_items i2
         WHERE i2.id = ANY (COALESCE(v_existing_ids, '{}'::uuid[]))
        UNION ALL
        SELECT e.value->>'imei'
          FROM jsonb_array_elements(payload->'items') AS e
         WHERE NOT (e.value ? 'inventory_item_id')
      ) x
     WHERE btrim(x.imei) <> ''
  ), '{}');

  SELECT r.imei INTO v_resolved_dup
    FROM unnest(v_resolved_imeis) WITH ORDINALITY AS r(imei, ord)
   GROUP BY r.imei HAVING count(*) > 1
   LIMIT 1;
  IF v_resolved_dup IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate IMEI % in the request', v_resolved_dup;
  END IF;

  -- No IMEI already in stock (original check), with the referenced devices'
  -- lineage exempt: a sold device's in-stock rollover ancestors legitimately
  -- share its IMEI (copy-not-move rollover design), and the referenced
  -- device itself may be the in-stock row being documented.
  SELECT imei INTO dup_imei
    FROM public.inventory_items
   WHERE imei = ANY (v_resolved_imeis)
     AND status = 'in_stock'
     AND NOT (id = ANY (v_lineage_ids))
   LIMIT 1;
  IF dup_imei IS NOT NULL THEN
    RAISE EXCEPTION 'IMEI % is already in stock in the database.', dup_imei;
  END IF;

  -- Server-authoritative totals (sum over BOTH line types — each line
  -- carries its confirmed/new purchase price).
  SELECT sum((e->>'purchase_price')::numeric) INTO v_total
    FROM jsonb_array_elements(payload->'items') AS e;
  v_paid := COALESCE(NULLIF(payload->>'paid', '')::numeric, 0);
  IF v_paid < 0 THEN
    RAISE EXCEPTION 'Paid amount cannot be negative';
  END IF;
  IF v_paid > v_total THEN
    RAISE EXCEPTION 'Paid amount cannot exceed the purchase total';
  END IF;

  -- Bill number + counter (format PUR-2026-27-0001).
  sy := public.fy_start_year_full(fy);
  ey := public.fy_end_year_2(fy);
  bill_no := 'PUR-' || sy || '-' || ey || '-' || lpad((fy.purchase_counter + 1)::text, 4, '0');

  UPDATE public.financial_years SET purchase_counter = fy.purchase_counter + 1 WHERE id = fy.id;

  INSERT INTO public.purchases (
    bill_number, party_id, total, paid, due, bank_account_id, payment_mode_id,
    date, financial_year_id, status
  ) VALUES (
    bill_no,
    (payload->>'party_id')::uuid,
    v_total,
    v_paid,
    v_total - v_paid,
    (payload->>'bank_account_id')::uuid,
    NULLIF(payload->>'payment_mode_id', '')::uuid,
    (payload->>'date')::date,
    fy.id,
    'active'
  ) RETURNING id INTO purchase_id;

  -- Existing-device lines: create the purchase relationship WITHOUT
  -- inserting another inventory row, and let the device's authoritative
  -- acquisition cost agree with the confirmed supplier bill cost. The
  -- device's status, identity, and any existing sale relationships are
  -- untouched (a sold device stays sold; the identity-freeze trigger only
  -- guards identity fields, and this UPDATE sets none of them).
  FOR i IN 1 .. n LOOP
    elem := payload->'items'->(i - 1);
    IF NOT (elem ? 'inventory_item_id') THEN
      CONTINUE;
    END IF;
    v_confirmed_cost := (elem->>'purchase_price')::numeric;
    INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
      VALUES (purchase_id, (elem->>'inventory_item_id')::uuid, v_confirmed_cost);
    UPDATE public.inventory_items SET purchase_price = v_confirmed_cost
     WHERE id = (elem->>'inventory_item_id')::uuid;
  END LOOP;

  -- New-device lines: exactly one inventory row per new physical device and
  -- its purchase relationship, with the bill's line cost snapshotted.
  WITH ins AS (
    INSERT INTO public.inventory_items (
      brand, model, imei, ram_rom, color, purchase_price, base_selling_price,
      status, source, financial_year_id, opening_entry_type
    )
    SELECT btrim(e->>'brand'), btrim(e->>'model'), btrim(e->>'imei'),
           btrim(e->>'ram_rom'), btrim(e->>'color'),
           (e->>'purchase_price')::numeric, (e->>'base_selling_price')::numeric,
           'in_stock', 'purchase', fy.id, 'direct'
      FROM jsonb_array_elements(payload->'items') AS e
     WHERE NOT (e.value ? 'inventory_item_id')
    RETURNING id, purchase_price
  )
  INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
  SELECT purchase_id, ins.id, ins.purchase_price FROM ins;

  IF v_paid > 0 THEN
    INSERT INTO public.account_transactions (
      bank_account_id, payment_mode_id, type, amount, date,
      reference_type, reference_id, financial_year_id
    ) VALUES (
      (payload->>'bank_account_id')::uuid,
      NULLIF(payload->>'payment_mode_id', '')::uuid,
      'debit',
      v_paid,
      (payload->>'date')::date,
      'purchase',
      purchase_id,
      fy.id
    );

    INSERT INTO public.payments_out (
      purchase_id, party_id, amount, bank_account_id, payment_mode_id, date, financial_year_id
    ) VALUES (
      purchase_id,
      (payload->>'party_id')::uuid,
      v_paid,
      (payload->>'bank_account_id')::uuid,
      NULLIF(payload->>'payment_mode_id', '')::uuid,
      (payload->>'date')::date,
      fy.id
    );
  END IF;

  RETURN jsonb_build_object('purchase_id', purchase_id, 'bill_number', bill_no);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.create_purchase(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase(jsonb) TO authenticated, service_role;

-- ─── 5. create_sale: item_cost on the trade-in acquisition insert ───────────
-- Body preserved byte-for-byte from the live 0019-era definition except the
-- single marked insert (trade-in purchase_items now records item_cost =
-- the credit value — the established cost semantics of trade-in devices).

CREATE OR REPLACE FUNCTION public.create_sale(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_fy public.financial_years;
  v_fy_id uuid;
  v_sy text;
  v_ey text;
  v_proforma public.proforma_invoices%ROWTYPE;
  v_party_id uuid;
  v_date date;
  v_discount numeric;
  v_paid numeric;
  v_bank uuid;
  v_mode uuid;
  v_item jsonb;
  v_ti jsonb;
  v_item_ids uuid[];
  v_in_stock_count integer;
  v_dup_imei text;
  v_bad_imei text;
  v_missing_required text;
  v_sale_id uuid;
  v_bill_no text;
  v_pur_bill text;
  v_purchase_id uuid;
  v_inv_id uuid;
  v_n_trade_ins integer;
  v_n_items integer;
  v_n_payload_items integer;
  v_total numeric := 0;
  v_trade_in_credit numeric := 0;
  v_final_total numeric;
  v_due numeric;
  v_i integer;
  v_line record;
  v_line_value numeric;
  v_count integer;
  v_resolved_items jsonb := '[]'::jsonb;  -- [{inventory_item_id, sold_price}]
BEGIN
  -- ════════════════════════════════════════════════════════════════
  -- MODE RESOLUTION: proforma conversion loads the commercial content
  -- from the database; normal mode takes it from the payload.
  -- ════════════════════════════════════════════════════════════════
  IF payload ? 'proforma_id' THEN
    SELECT * INTO v_proforma
      FROM public.proforma_invoices
     WHERE id = (payload->>'proforma_id')::uuid
       FOR UPDATE;                                   -- conversion lock
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Proforma not found';
    END IF;
    IF v_proforma.status <> 'active' THEN
      RAISE EXCEPTION 'Only an active proforma can be converted (current status: %)', v_proforma.status;
    END IF;

    v_fy_id := v_proforma.financial_year_id;
    v_party_id := v_proforma.party_id;
    v_discount := v_proforma.discount;

    -- Every quoted line must be fulfilled exactly once, by the right
    -- device, at the QUOTED value (server-enforced price snapshot).
    SELECT count(*) INTO v_n_items
      FROM public.proforma_invoice_items
     WHERE proforma_invoice_id = v_proforma.id;

    IF v_n_items = 0 THEN
      RAISE EXCEPTION 'Proforma has no items to convert';
    END IF;

    v_n_payload_items := private.jsonb_array_len(payload->'items');
    IF v_n_payload_items <> v_n_items THEN
      RAISE EXCEPTION 'Every quoted item must be fulfilled to convert the proforma (expected %, got %)',
        v_n_items, v_n_payload_items;
    END IF;

    -- Coverage must be one-to-one: each quoted line fulfilled exactly once.
    SELECT count(DISTINCT (elem->>'proforma_item_id')::uuid) INTO v_count
      FROM jsonb_array_elements(payload->'items') AS elem;
    IF v_count <> v_n_items THEN
      RAISE EXCEPTION 'Each quoted item must be fulfilled exactly once';
    END IF;

    -- Validate each fulfillment against its quoted line.
    FOR v_i IN 1 .. v_n_items LOOP
      v_item := payload->'items'->(v_i - 1);
      SELECT * INTO v_line
        FROM public.proforma_invoice_items
       WHERE id = (v_item->>'proforma_item_id')::uuid
         AND proforma_invoice_id = v_proforma.id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Quoted item % does not belong to this proforma', v_item->>'proforma_item_id';
      END IF;
      IF v_line.qty <> 1 THEN
        RAISE EXCEPTION 'Quoted lines with a quantity other than 1 cannot be converted — edit the quotation first';
      END IF;
      IF v_line.inventory_item_id IS NOT NULL
         AND v_line.inventory_item_id <> (v_item->>'inventory_item_id')::uuid THEN
        RAISE EXCEPTION 'Quoted device cannot be substituted with another inventory item';
      END IF;
      -- Quoted value = the preserved price snapshot.
      v_line_value := v_line.value;
      v_resolved_items := v_resolved_items || jsonb_build_object(
        'inventory_item_id', (v_item->>'inventory_item_id')::uuid,
        'sold_price', v_line_value
      );
      v_total := v_total + v_line_value;
    END LOOP;
  ELSE
    v_fy_id := (payload->>'financial_year_id')::uuid;
    v_party_id := (payload->>'party_id')::uuid;
    v_discount := COALESCE(NULLIF(payload->>'discount', '')::numeric, 0);
    v_n_items := private.jsonb_array_len(payload->'items');
    IF v_n_items = 0 THEN
      RAISE EXCEPTION 'A sale requires at least one item';
    END IF;
    FOR v_i IN 1 .. v_n_items LOOP
      v_item := payload->'items'->(v_i - 1);
      IF (v_item->>'sold_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Sold price cannot be negative';
      END IF;
      v_total := v_total + (v_item->>'sold_price')::numeric;
      v_resolved_items := v_resolved_items || jsonb_build_object(
        'inventory_item_id', (v_item->>'inventory_item_id')::uuid,
        'sold_price', (v_item->>'sold_price')::numeric
      );
    END LOOP;
  END IF;

  -- ════════════════════════════════════════════════════════════════
  -- Common invariants (both modes).
  -- ════════════════════════════════════════════════════════════════
  SELECT * INTO v_fy FROM public.financial_years WHERE id = v_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF v_fy.status <> 'active' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;

  v_date := (payload->>'date')::date;
  IF v_date IS NULL OR v_date < v_fy.start_date OR v_date > v_fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', v_fy.start_date, v_fy.end_date;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = v_party_id) THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bank_accounts WHERE id = (payload->>'bank_account_id')::uuid) THEN
    RAISE EXCEPTION 'Bank account not found';
  END IF;
  v_bank := (payload->>'bank_account_id')::uuid;
  v_mode := NULLIF(payload->>'payment_mode_id', '')::uuid;
  IF v_mode IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.payment_modes WHERE id = v_mode) THEN
    RAISE EXCEPTION 'Payment mode not found';
  END IF;

  IF v_discount < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  -- Each device can only be sold once (checked before availability so the
  -- error names the actual problem).
  SELECT count(DISTINCT (elem->>'inventory_item_id')::uuid) INTO v_count
    FROM jsonb_array_elements(v_resolved_items) AS elem;
  IF v_count <> v_n_items THEN
    RAISE EXCEPTION 'The same device cannot be sold twice';
  END IF;

  -- All devices to sell must currently be in stock.
  SELECT array_agg((elem->>'inventory_item_id')::uuid) INTO v_item_ids
    FROM jsonb_array_elements(v_resolved_items) AS elem;
  SELECT count(DISTINCT x) INTO v_in_stock_count
    FROM unnest(v_item_ids) AS x
   JOIN public.inventory_items i ON i.id = x AND i.status = 'in_stock';
  IF v_in_stock_count <> v_n_items THEN
    RAISE EXCEPTION 'One or more selected items are no longer available in stock.';
  END IF;

  -- Trade-in devices: real identity, valid IMEI, no duplicates.
  v_n_trade_ins := private.jsonb_array_len(payload->'trade_ins');
  IF v_n_trade_ins > 0 THEN
    FOR v_i IN 1 .. v_n_trade_ins LOOP
      v_ti := payload->'trade_ins'->(v_i - 1);
      v_missing_required := NULL;
      IF btrim(COALESCE(v_ti->>'brand', '')) = '' THEN v_missing_required := 'brand';
      ELSIF btrim(COALESCE(v_ti->>'model', '')) = '' THEN v_missing_required := 'model';
      ELSIF btrim(COALESCE(v_ti->>'imei', '')) = '' THEN v_missing_required := 'IMEI';
      ELSIF btrim(COALESCE(v_ti->>'ram_rom', '')) = '' THEN v_missing_required := 'RAM/ROM';
      ELSIF btrim(COALESCE(v_ti->>'color', '')) = '' THEN v_missing_required := 'color';
      END IF;
      IF v_missing_required IS NOT NULL THEN
        RAISE EXCEPTION 'Trade-in % is required', v_missing_required;
      END IF;
      IF v_ti->>'imei' !~ '^[0-9]{15}$' THEN
        RAISE EXCEPTION 'Trade-in IMEI % is invalid: it must be exactly 15 digits', v_ti->>'imei';
      END IF;
      IF (v_ti->>'credit_value')::numeric < 0 THEN
        RAISE EXCEPTION 'Trade-in credit value cannot be negative';
      END IF;
      IF v_ti ? 'mrp' AND v_ti->>'mrp' <> '' AND (v_ti->>'mrp')::numeric < 0 THEN
        RAISE EXCEPTION 'Trade-in MRP cannot be negative';
      END IF;
    END LOOP;

    -- No duplicate IMEI within the payload.
    SELECT t.value->>'imei' INTO v_bad_imei
      FROM jsonb_array_elements(payload->'trade_ins') WITH ORDINALITY AS t(value, tord),
           jsonb_array_elements(payload->'trade_ins') WITH ORDINALITY AS u(value, uord)
     WHERE tord <> uord AND t.value->>'imei' = u.value->>'imei'
     LIMIT 1;
    IF v_bad_imei IS NOT NULL THEN
      RAISE EXCEPTION 'Duplicate trade-in IMEI in the request: %', v_bad_imei;
    END IF;

    -- No trade-in IMEI already in stock anywhere.
    SELECT imei INTO v_dup_imei
      FROM public.inventory_items
     WHERE imei IN (SELECT elem->>'imei' FROM jsonb_array_elements(payload->'trade_ins') AS elem)
       AND status = 'in_stock'
     LIMIT 1;
    IF v_dup_imei IS NOT NULL THEN
      RAISE EXCEPTION 'Trade-In IMEI % already in stock in the system.', v_dup_imei;
    END IF;
  END IF;

  -- Server-computed money (never client arithmetic).
  FOR v_i IN 1 .. v_n_trade_ins LOOP
    v_trade_in_credit := v_trade_in_credit + ((payload->'trade_ins'->(v_i - 1)->>'credit_value')::numeric);
  END LOOP;

  v_final_total := GREATEST(0, v_total - v_discount - v_trade_in_credit);
  v_paid := COALESCE(NULLIF(payload->>'paid', '')::numeric, 0);
  IF v_paid < 0 THEN
    RAISE EXCEPTION 'Paid amount cannot be negative';
  END IF;
  IF v_paid > v_final_total THEN
    RAISE EXCEPTION 'Paid amount cannot exceed the final total';
  END IF;
  v_due := GREATEST(0, v_final_total - v_paid);

  -- ════════════════════════════════════════════════════════════════
  -- Write path (one transaction — identical for both modes).
  -- ════════════════════════════════════════════════════════════════
  v_sy := public.fy_start_year_full(v_fy);
  v_ey := public.fy_end_year_2(v_fy);
  v_bill_no := 'SAL-' || v_sy || '-' || v_ey || '-' || lpad((v_fy.sale_counter + 1)::text, 4, '0');

  UPDATE public.financial_years
     SET sale_counter = v_fy.sale_counter + 1,
         purchase_counter = v_fy.purchase_counter + v_n_trade_ins
   WHERE id = v_fy.id;

  INSERT INTO public.sales (
    bill_number, party_id, total, discount, trade_in_credit, final_total,
    paid, due, bank_account_id, payment_mode_id, date, financial_year_id,
    status, proforma_id
  ) VALUES (
    v_bill_no, v_party_id, v_total, v_discount, v_trade_in_credit, v_final_total,
    v_paid, v_due, v_bank, v_mode, v_date, v_fy.id,
    'active', CASE WHEN payload ? 'proforma_id' THEN (payload->>'proforma_id')::uuid ELSE NULL END
  ) RETURNING id INTO v_sale_id;

  INSERT INTO public.sale_items (sale_id, inventory_item_id, sold_price)
  SELECT v_sale_id,
         (elem->>'inventory_item_id')::uuid,
         (elem->>'sold_price')::numeric
    FROM jsonb_array_elements(v_resolved_items) AS elem;

  UPDATE public.inventory_items SET status = 'sold' WHERE id = ANY(v_item_ids);

  -- Trade-ins: ONE inventory identity per physical device; the trade_in
  -- row records the transactional relationship only.
  FOR v_i IN 1 .. v_n_trade_ins LOOP
    v_ti := payload->'trade_ins'->(v_i - 1);
    -- Hidden acquisition purchase numbers continue from the PRE-update
    -- counter (preserved behavior: first bill = counter + 1).
    v_pur_bill := 'PUR-TRD-' || v_sy || '-' || v_ey || '-' ||
                  lpad((v_fy.purchase_counter + v_i)::text, 4, '0');

    INSERT INTO public.purchases (
      bill_number, party_id, total, paid, due, bank_account_id,
      date, financial_year_id, status
    ) VALUES (
      v_pur_bill, v_party_id,
      (v_ti->>'credit_value')::numeric,
      (v_ti->>'credit_value')::numeric,
      0, v_bank, v_date, v_fy.id, 'active'
    ) RETURNING id INTO v_purchase_id;

    -- The physical device: its identity lives HERE (inventory), nowhere else.
    INSERT INTO public.inventory_items (
      brand, model, imei, ram_rom, color, purchase_price, base_selling_price,
      status, source, financial_year_id, opening_entry_type
    ) VALUES (
      btrim(v_ti->>'brand'), btrim(v_ti->>'model'), v_ti->>'imei',
      btrim(v_ti->>'ram_rom'), btrim(v_ti->>'color'),
      (v_ti->>'credit_value')::numeric, (v_ti->>'credit_value')::numeric,
      'in_stock', 'trade_in', v_fy.id, 'direct'
    ) RETURNING id INTO v_inv_id;

    -- 0020: item_cost = credit value (the trade-in line's recorded cost —
    -- identical to the device's purchase_price, now snapshotted on the bill).
    INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
    VALUES (v_purchase_id, v_inv_id, (v_ti->>'credit_value')::numeric);

    INSERT INTO public.trade_ins (
      sale_id, inventory_item_id, credit_value, mrp
    ) VALUES (
      v_sale_id, v_inv_id,
      (v_ti->>'credit_value')::numeric,
      NULLIF(v_ti->>'mrp', '')::numeric
    );
  END LOOP;

  -- Payment-at-creation (canonical accounting path, unchanged).
  IF v_paid > 0 THEN
    INSERT INTO public.account_transactions (
      bank_account_id, payment_mode_id, type, amount, date,
      reference_type, reference_id, financial_year_id
    ) VALUES (
      v_bank, v_mode, 'credit', v_paid, v_date, 'sale', v_sale_id, v_fy.id
    );
    INSERT INTO public.payments_in (
      sale_id, party_id, amount, bank_account_id, payment_mode_id, date, financial_year_id
    ) VALUES (
      v_sale_id, v_party_id, v_paid, v_bank, v_mode, v_date, v_fy.id
    );
  END IF;

  -- Proforma conversion completes atomically with the sale.
  IF payload ? 'proforma_id' THEN
    UPDATE public.proforma_invoices
       SET status = 'converted'
     WHERE id = v_proforma.id;
  END IF;

  RETURN jsonb_build_object('sale_id', v_sale_id, 'bill_number', v_bill_no);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.create_sale(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_sale(jsonb) TO authenticated, service_role;

-- ─── 6. create_trade_in_purchase_bill: item_cost on the recovery insert ─────
-- Body preserved byte-for-byte from the live 0019-era definition except the
-- single marked insert (recovery purchase_items now records item_cost = the
-- credit value — the recovery bill's recorded line cost).

CREATE OR REPLACE FUNCTION public.create_trade_in_purchase_bill(p_sale_id uuid, p_trade_in_id uuid)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  s record;
  ti record;
  fy public.financial_years;
  counter integer;
  sy text;
  ey text;
  bill_no text;
  v_purchase_id uuid;
  v_bill_date date;
BEGIN
  SELECT party_id, bank_account_id, financial_year_id INTO s FROM public.sales WHERE id = p_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found';
  END IF;

  SELECT credit_value, inventory_item_id INTO ti FROM public.trade_ins WHERE id = p_trade_in_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trade-in not found';
  END IF;

  SELECT * INTO fy FROM public.financial_years WHERE id = s.financial_year_id FOR UPDATE;

  -- The recovery bill belongs to the sale's financial year, so its date
  -- must lie within that year. The business date is the cancellation date
  -- (today) clamped into the year's inclusive bounds — with a normal clock
  -- (inside the year) this is exactly current_date. create_purchase /
  -- create_sale enforce the same invariant by REJECTING out-of-year dates;
  -- this RPC derives the date itself, so it clamps instead of rejecting.
  v_bill_date := GREATEST(fy.start_date, LEAST(current_date, fy.end_date));

  counter := fy.purchase_counter + 1;
  -- Canonical purchase bill format (identical to create_purchase):
  -- PUR-<full start year>-<two-digit end year>-<counter>.
  sy := public.fy_start_year_full(fy);
  ey := public.fy_end_year_2(fy);
  bill_no := 'PUR-' || sy || '-' || ey || '-' || lpad(counter::text, 4, '0');

  INSERT INTO public.purchases (
    bill_number, party_id, total, paid, due, bank_account_id,
    date, financial_year_id, status
  ) VALUES (
    bill_no, s.party_id, ti.credit_value, ti.credit_value, 0, s.bank_account_id,
    v_bill_date, fy.id, 'active'
  ) RETURNING id INTO v_purchase_id;

  -- 0020: item_cost = credit value (the recovery line's recorded cost).
  INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
  VALUES (v_purchase_id, ti.inventory_item_id, ti.credit_value);

  UPDATE public.financial_years SET purchase_counter = counter WHERE id = fy.id;

  RETURN bill_no;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.create_trade_in_purchase_bill(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_trade_in_purchase_bill(uuid, uuid) TO authenticated, service_role;
