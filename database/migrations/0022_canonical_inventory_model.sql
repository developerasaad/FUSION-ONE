-- ─────────────────────────────────────────────────────────────────────────────
-- 0022 — Canonical inventory model (one row per physical device).
--
-- Second migration of the financial-year/accounting refactor. inventory_items
-- becomes the canonical physical-device registry:
--   * financial_year_id is the ACQUISITION year (the year the device entered
--     stock), not an operating scope. A device acquired in one year and sold
--     in a later year is ONE row whose sale_items link points into the later
--     year's sale.
--   * Rollover copies are eliminated. The legacy close flow copied unsold
--     stock into the next year as carried_forward rows with an origin chain;
--     this migration dissolves every chain into its OLDEST member (the
--     original acquisition row): all incoming references are re-pointed to
--     the root, the root's status becomes 'sold' if ANY chain member was
--     sold (healing the known rollover status divergence), and the copies
--     are deleted. Acquisition age is the surviving row's own created_at.
--   * In-stock IMEI uniqueness becomes GLOBAL: partial unique index on
--     (imei) WHERE status='in_stock' (replaces the per-FY index). A buyback
--     (sold history row + new in-stock row, same IMEI) remains legal.
--   * origin_inventory_item_id and opening_entry_type are dropped — the
--     rollover mechanism is removed, not parked.
--
-- RPC adaptations: search_inventory's FY scope becomes optional (NULL =
--     global — the sale picker offers the whole current stock);
--     list_purchase_eligible_items likewise; create_purchase accepts
--     existing-device (Type A) lines from any acquisition year; the lineage
--     helpers collapse to identity semantics; create_sale /
--     create_trade_in_purchase_bill drop the carried_forward columns from
--     their inserts; the closing snapshot/validation inventory scope becomes
--     the whole current stock.
--
-- Runs AFTER 0021 (status model + closing tables). TEST only.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1. Dissolve every rollover lineage chain into its root ─────────────────
--
-- A "copy" is any row with origin_inventory_item_id NOT NULL (the close flow
-- created exactly these). Each copy's chain root is its oldest ancestor.
-- Steps: compute the copy→root map once (cycle-safe recursive walk); re-point
-- every reference that targets a copy at the copy's chain root; mark the root
-- sold if ANY chain member was sold (healing the known rollover status
-- divergence); delete the copies.

DO $$
DECLARE
  v_copies integer := 0;
  v_repointed integer := 0;
  v_sold_roots integer := 0;
  v_rows integer;
BEGIN
  SELECT count(*) INTO v_copies
    FROM public.inventory_items WHERE origin_inventory_item_id IS NOT NULL;

  IF v_copies = 0 THEN
    RAISE NOTICE 'no rollover copies present — nothing to dissolve';
    RETURN;
  END IF;

  -- The copy→root map, computed ONCE for all the re-pointing statements
  -- below (a CTE only lives for its own statement; a session-temp table
  -- with ON COMMIT DROP is the clean carrier inside this transaction).
  CREATE TEMP TABLE _rollover_map ON COMMIT DROP AS
    WITH RECURSIVE chain AS (
      SELECT i.id AS member_id, i.origin_inventory_item_id AS up_id
        FROM public.inventory_items i
       WHERE i.origin_inventory_item_id IS NOT NULL
      UNION
      SELECT i.id, i.origin_inventory_item_id
        FROM public.inventory_items i
        JOIN chain c ON i.id = c.up_id
    ),
    root_of AS (
      -- For every copy member: walk up to the row with no origin (the root).
      SELECT c.member_id,
             (WITH RECURSIVE up AS (
                SELECT i.id AS cur, i.origin_inventory_item_id AS nxt
                  FROM public.inventory_items i WHERE i.id = c.member_id
                UNION
                SELECT i.id, i.origin_inventory_item_id
                  FROM public.inventory_items i
                  JOIN up u ON i.id = u.nxt
              )
              SELECT u.cur FROM up u
               WHERE NOT EXISTS (SELECT 1 FROM public.inventory_items x
                                  WHERE x.id = u.cur AND x.origin_inventory_item_id IS NOT NULL)
                 AND u.cur IN (SELECT cur FROM up)
              ORDER BY u.cur
              LIMIT 1) AS root_id
        FROM (SELECT DISTINCT member_id FROM chain) c
    )
    SELECT member_id, root_id
      FROM root_of
     WHERE root_id IS NOT NULL
       AND root_id <> member_id;

  -- Re-point every reference that targets a copy at the copy's chain root.
  -- (sale_items / purchase_items / trade_ins / proforma_invoice_items /
  --  closing_inventory_items; message_jobs never reference inventory rows.)

  UPDATE public.sale_items si
     SET inventory_item_id = m.root_id
    FROM _rollover_map m
   WHERE si.inventory_item_id = m.member_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT; v_repointed := v_repointed + v_rows;

  UPDATE public.purchase_items pi
     SET inventory_item_id = m.root_id
    FROM _rollover_map m
   WHERE pi.inventory_item_id = m.member_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT; v_repointed := v_repointed + v_rows;

  UPDATE public.trade_ins t
     SET inventory_item_id = m.root_id
    FROM _rollover_map m
   WHERE t.inventory_item_id = m.member_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT; v_repointed := v_repointed + v_rows;

  UPDATE public.proforma_invoice_items pri
     SET inventory_item_id = m.root_id
    FROM _rollover_map m
   WHERE pri.inventory_item_id = m.member_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT; v_repointed := v_repointed + v_rows;

  UPDATE public.closing_inventory_items ci
     SET inventory_item_id = m.root_id
    FROM _rollover_map m
   WHERE ci.inventory_item_id = m.member_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT; v_repointed := v_repointed + v_rows;

  -- A root whose chain contains a sold member IS sold (the physical device
  -- was sold through the copy's sale). This heals the known rollover
  -- divergence (original in_stock while the copy is sold).
  UPDATE public.inventory_items root
     SET status = 'sold'
   WHERE root.status <> 'sold'
     AND root.id IN (
       SELECT m.root_id
         FROM _rollover_map m
         JOIN public.inventory_items i ON i.id = m.member_id
        WHERE i.status = 'sold'
     );
  GET DIAGNOSTICS v_sold_roots = ROW_COUNT;

  -- Delete the copies (their references now target the roots).
  DELETE FROM public.inventory_items
   WHERE origin_inventory_item_id IS NOT NULL;

  DROP TABLE _rollover_map;
  RAISE NOTICE 'dissolved % rollover cop(ies): % reference(s) re-pointed, % root(s) marked sold',
    v_copies, v_repointed, v_sold_roots;
END
$$;

-- ─── 2. Global in-stock IMEI uniqueness ─────────────────────────────────────

DROP INDEX IF EXISTS public.idx_unique_imei_in_stock;
CREATE UNIQUE INDEX idx_unique_imei_in_stock
  ON public.inventory_items (imei)
  WHERE status = 'in_stock';

-- ─── 3. Drop the rollover columns ───────────────────────────────────────────

ALTER TABLE public.inventory_items DROP CONSTRAINT IF EXISTS fk_origin_item;
ALTER TABLE public.inventory_items DROP COLUMN IF EXISTS origin_inventory_item_id;
ALTER TABLE public.inventory_items DROP COLUMN IF EXISTS opening_entry_type;

-- ─── 4. Lineage helpers collapse to identity semantics ──────────────────────
-- With no chains, a device's "lineage" is itself; documented = trade-in
-- source or any purchase_items linkage (active or cancelled — a
-- cancelled-only linkage on a non-trade-in device is ambiguous history).

CREATE OR REPLACE FUNCTION private.inventory_lineage_ids(p_item_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[])
    FROM unnest(p_item_ids) AS x;
$$;

CREATE OR REPLACE FUNCTION private.inventory_lineage_documented(p_item_ids uuid[])
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.inventory_items i
     WHERE i.id = ANY (p_item_ids)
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

-- ─── 5. Eligible devices: global list, optional acquisition-FY filter ───────

CREATE OR REPLACE FUNCTION public.list_purchase_eligible_items(
  p_financial_year_id uuid DEFAULT NULL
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
   WHERE (p_financial_year_id IS NULL OR i.financial_year_id = p_financial_year_id)
     AND i.source = 'purchase'
     AND NOT private.inventory_lineage_documented(ARRAY[i.id])
   ORDER BY i.created_at DESC, i.id;
$$;

REVOKE EXECUTE ON FUNCTION public.list_purchase_eligible_items(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_purchase_eligible_items(uuid) TO authenticated, service_role;

-- ─── 6. search_inventory: optional FY scope (NULL = global) ─────────────────

CREATE OR REPLACE FUNCTION public.search_inventory(
  p_query text,
  p_financial_year_id uuid DEFAULT NULL,
  p_status text DEFAULT 'in_stock',
  p_limit int DEFAULT 20,
  p_offset int DEFAULT 0,
  p_exclude_ids uuid[] DEFAULT '{}'
)
RETURNS TABLE (
  id uuid, brand text, model text, imei text, ram_rom text, color text,
  purchase_price numeric, base_selling_price numeric,
  status text, created_at timestamptz, rank int
)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  q text := private.search_norm(p_query);
  qdigits text := regexp_replace(coalesce(p_query, ''), '[^0-9]', '', 'g');
  qtokens text[];
  has_tokens boolean;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 200';
  END IF;
  IF p_offset IS NULL OR p_offset < 0 THEN
    RAISE EXCEPTION 'p_offset must be >= 0';
  END IF;

  -- Browse mode (empty query): recent-first, scoped, no ranking.
  IF q = '' THEN
    RETURN QUERY
    SELECT i.id, i.brand, i.model, i.imei, i.ram_rom, i.color,
           i.purchase_price, i.base_selling_price, i.status, i.created_at, 0
      FROM public.inventory_items i
     WHERE (p_financial_year_id IS NULL OR i.financial_year_id = p_financial_year_id)
       AND (p_status IS NULL OR p_status = '' OR p_status = 'all' OR i.status = p_status)
       AND NOT (i.id = ANY(p_exclude_ids))
     ORDER BY i.created_at DESC, i.id
     LIMIT p_limit OFFSET p_offset;
    RETURN;
  END IF;

  qtokens := ARRAY(
    SELECT private.search_norm(t)
      FROM unnest(string_to_array(private.search_tokens(p_query), ' ')) AS t
     WHERE private.search_norm(t) <> ''
  );
  has_tokens := coalesce(array_length(qtokens, 1), 0) > 0;

  RETURN QUERY
  WITH cand AS (
    SELECT i.*,
           CASE
             WHEN length(qdigits) = 15 AND i.imei = qdigits THEN 1000
             WHEN length(qdigits) >= 4 AND i.imei LIKE qdigits || '%' THEN 950
             WHEN i.brand_n = q OR i.model_n = q THEN 900
             WHEN i.brand_n LIKE q || '%' OR i.model_n LIKE q || '%' THEN 800
             WHEN i.search_n LIKE q || '%' THEN 700
             WHEN has_tokens AND (
                    SELECT bool_and(i.tokens_n ~ ('(^| )' || t))
                      FROM unnest(qtokens) AS t
                  ) THEN 600
             WHEN i.search_n LIKE '%' || q || '%' THEN 500
             WHEN has_tokens AND (
                    SELECT bool_and(i.search_n LIKE '%' || t || '%')
                      FROM unnest(qtokens) AS t
                  ) THEN 400
             WHEN greatest(similarity(i.brand_n, q), similarity(i.model_n, q),
                           similarity(i.search_n, q)) >= 0.45 THEN 300
             WHEN greatest(similarity(i.brand_n, q), similarity(i.model_n, q),
                           similarity(i.search_n, q)) >= 0.22 THEN 200
             ELSE 0
           END AS match_rank
      FROM public.inventory_items i
     WHERE (p_financial_year_id IS NULL OR i.financial_year_id = p_financial_year_id)
       AND (p_status IS NULL OR p_status = '' OR p_status = 'all' OR i.status = p_status)
       AND NOT (i.id = ANY(p_exclude_ids))
  )
  SELECT c.id, c.brand, c.model, c.imei, c.ram_rom, c.color,
         c.purchase_price, c.base_selling_price, c.status, c.created_at, c.match_rank
    FROM cand c
   WHERE c.match_rank > 0
   ORDER BY c.match_rank DESC,
            greatest(similarity(c.brand_n, q), similarity(c.model_n, q),
                     similarity(c.search_n, q)) DESC,
            c.brand, c.model, c.imei
   LIMIT p_limit OFFSET p_offset;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.search_inventory(text, uuid, text, int, int, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_inventory(text, uuid, text, int, int, uuid[]) TO authenticated, service_role;

-- ─── 7. create_purchase: canonical-device semantics ─────────────────────────
-- The 0020 body with exactly these changes:
--   * FY status guard: open required (closed / upcoming rejected distinctly).
--   * Type A devices may come from ANY acquisition year (canonical devices —
--     the acquisition is documented now, wherever the device entered stock).
--   * The in-stock duplicate-IMEI exemption is the referenced device set
--     itself (lineage chains no longer exist).
--   * New-device inserts carry no opening_entry_type (column removed).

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
  v_resolved_imeis text[];
  v_resolved_dup text;
  v_confirmed_cost numeric;
BEGIN
  SELECT * INTO fy FROM public.financial_years WHERE id = (payload->>'financial_year_id')::uuid FOR UPDATE;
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

  n := private.jsonb_array_len(payload->'items');
  IF n = 0 THEN
    RAISE EXCEPTION 'A purchase requires at least one item';
  END IF;

  -- Per-line validation (fail BEFORE any write). Two explicit line types:
  -- Type A carries inventory_item_id (an existing device — identity comes
  -- from its inventory record, only the confirmed acquisition cost is
  -- entered); Type B is a complete new-device description.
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

  -- No duplicate IMEI within the payload's new-device lines.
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
    -- Lock and revalidate every referenced device AFTER the FY-row lock.
    -- With canonical devices the acquisition year no longer restricts
    -- linkage: an undocumented device from ANY year can be documented by a
    -- bill dated in this (open) year.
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
      IF private.inventory_lineage_documented(ARRAY[v_inv.id]) THEN
        RAISE EXCEPTION 'Item % (IMEI %): its acquisition has already been recorded or is no longer eligible. Remove it from this bill and refresh the page.', i, v_inv.imei;
      END IF;
    END LOOP;
  END IF;

  -- Resolved IMEI set: existing-device IMEIs + new-device payload IMEIs.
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

  -- No IMEI already in stock, except the referenced devices themselves (a
  -- line may document exactly the in-stock row it references).
  SELECT imei INTO dup_imei
    FROM public.inventory_items
   WHERE imei = ANY (v_resolved_imeis)
     AND status = 'in_stock'
     AND NOT (id = ANY (COALESCE(v_existing_ids, '{}'::uuid[])))
   LIMIT 1;
  IF dup_imei IS NOT NULL THEN
    RAISE EXCEPTION 'IMEI % is already in stock in the database.', dup_imei;
  END IF;

  -- Server-authoritative totals (sum over BOTH line types).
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
  -- inserting another inventory row; the device's authoritative acquisition
  -- cost becomes the confirmed supplier bill cost. The device's status,
  -- identity, acquisition year, and any existing sale relationships are
  -- untouched (a sold device stays sold; an undocumented device keeps the
  -- year it entered stock).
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
      status, source, financial_year_id
    )
    SELECT btrim(e->>'brand'), btrim(e->>'model'), btrim(e->>'imei'),
           btrim(e->>'ram_rom'), btrim(e->>'color'),
           (e->>'purchase_price')::numeric, (e->>'base_selling_price')::numeric,
           'in_stock', 'purchase', fy.id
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

-- ─── 8. create_sale: canonical-device semantics ─────────────────────────────
-- The 0020 body with exactly these changes: FY status guard (open required,
-- distinct messages) and the trade-in device insert without
-- opening_entry_type. Selling devices across acquisition years is already
-- the correct canonical behavior (the availability guard is status-based).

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
  IF v_fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;
  IF v_fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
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

  -- All devices to sell must currently be in stock (globally — canonical
  -- devices: the acquisition year does not restrict the sale year).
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
      status, source, financial_year_id
    ) VALUES (
      btrim(v_ti->>'brand'), btrim(v_ti->>'model'), v_ti->>'imei',
      btrim(v_ti->>'ram_rom'), btrim(v_ti->>'color'),
      (v_ti->>'credit_value')::numeric, (v_ti->>'credit_value')::numeric,
      'in_stock', 'trade_in', v_fy.id
    ) RETURNING id INTO v_inv_id;

    -- item_cost = credit value (the trade-in line's recorded cost —
    -- identical to the device's purchase_price, snapshotted on the bill).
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

-- ─── 9. create_trade_in_purchase_bill: closed/upcoming-year guard ───────────
-- The 0020 body plus the missing FY-status guard (assessment R5) and the
-- business-date clamp source.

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

  -- The recovery bill belongs to the sale's financial year; that year must
  -- still be open (a recovery bill can no longer be written into a closed
  -- year, and an upcoming year is not yet authorizable).
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot create a recovery bill in a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  -- The bill date lies within the sale's year: the cancellation business
  -- date clamped into the year's inclusive bounds.
  v_bill_date := GREATEST(fy.start_date, LEAST(private.business_date(), fy.end_date));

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

  -- item_cost = credit value (the recovery line's recorded cost).
  INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
  VALUES (v_purchase_id, ti.inventory_item_id, ti.credit_value);

  UPDATE public.financial_years SET purchase_counter = counter WHERE id = fy.id;

  RETURN bill_no;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.create_trade_in_purchase_bill(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_trade_in_purchase_bill(uuid, uuid) TO authenticated, service_role;

-- ─── 10. Closing snapshot scope: the whole current stock ────────────────────
-- With canonical devices the closing inventory position is the store's
-- entire in-stock set at the closing boundary (acquisition year is recorded
-- per device as provenance). The 0021 bodies are redefined with exactly
-- this scope change.

CREATE OR REPLACE FUNCTION private.validate_fy_close(p_fy public.financial_years)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  findings jsonb := '[]'::jsonb;
  v_bad record;
  v_count integer;
  v_total numeric;
  v_proforma record;
  v_gap record;
  v_acct record;
BEGIN
  -- ── BLOCKING: sales arithmetic ────────────────────────────────────────────
  FOR v_bad IN
    SELECT s.bill_number,
           s.total,
           COALESCE((SELECT SUM(si.sold_price) FROM public.sale_items si WHERE si.sale_id = s.id), 0) AS item_sum,
           s.final_total,
           GREATEST(0, s.total - s.discount - s.trade_in_credit) AS expected_final,
           s.paid + s.due AS paid_due_sum
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND (
         COALESCE((SELECT SUM(si.sold_price) FROM public.sale_items si WHERE si.sale_id = s.id), 0) IS DISTINCT FROM s.total
         OR GREATEST(0, s.total - s.discount - s.trade_in_credit) IS DISTINCT FROM s.final_total
         OR (s.paid + s.due) IS DISTINCT FROM s.final_total
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'SALE_ARITHMETIC',
      'message', format('Sale %s: stored totals disagree with their items or paid/due split', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'total', v_bad.total, 'item_sum', v_bad.item_sum,
                                   'final_total', v_bad.final_total, 'expected_final', v_bad.expected_final,
                                   'paid_plus_due', v_bad.paid_due_sum));
  END LOOP;

  FOR v_bad IN
    SELECT s.bill_number, s.paid,
           COALESCE((SELECT SUM(pi.amount) FROM public.payments_in pi WHERE pi.sale_id = s.id), 0) AS paid_sum
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND s.paid IS DISTINCT FROM COALESCE((SELECT SUM(pi.amount) FROM public.payments_in pi WHERE pi.sale_id = s.id), 0)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'SALE_PAID_MISMATCH',
      'message', format('Sale %s: paid amount disagrees with its payment records', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'paid', v_bad.paid, 'payments_sum', v_bad.paid_sum));
  END LOOP;

  -- ── BLOCKING: purchase arithmetic ─────────────────────────────────────────
  FOR v_bad IN
    SELECT p.bill_number, p.total,
           COALESCE((SELECT SUM(pi.item_cost) FROM public.purchase_items pi WHERE pi.purchase_id = p.id), 0) AS item_sum,
           p.paid + p.due AS paid_due_sum
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id
       AND (
         COALESCE((SELECT SUM(pi.item_cost) FROM public.purchase_items pi WHERE pi.purchase_id = p.id), 0) IS DISTINCT FROM p.total
         OR (p.paid + p.due) IS DISTINCT FROM p.total
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PURCHASE_ARITHMETIC',
      'message', format('Purchase %s: stored totals disagree with its item costs or paid/due split', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'total', v_bad.total, 'item_cost_sum', v_bad.item_sum,
                                   'paid_plus_due', v_bad.paid_due_sum));
  END LOOP;

  FOR v_bad IN
    SELECT p.bill_number, p.paid,
           COALESCE((SELECT SUM(po.amount) FROM public.payments_out po WHERE po.purchase_id = p.id), 0) AS paid_sum,
           p.bill_number LIKE 'PUR-TRD-%' AS is_barter,
           EXISTS (
             SELECT 1
               FROM public.purchase_items pi
               JOIN public.purchase_items pi2 ON pi2.inventory_item_id = pi.inventory_item_id
               JOIN public.purchases p2 ON p2.id = pi2.purchase_id
              WHERE pi.purchase_id = p.id
                AND p2.bill_number LIKE 'PUR-TRD-%'
                AND p2.status = 'cancelled'
           ) AS is_recovery
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id
       AND p.paid > 0
       AND p.paid IS DISTINCT FROM COALESCE((SELECT SUM(po.amount) FROM public.payments_out po WHERE po.purchase_id = p.id), 0)
  LOOP
    IF v_bad.is_barter THEN
      NULL;
    ELSIF v_bad.is_recovery THEN
      findings := findings || jsonb_build_object(
        'severity', 'warning', 'code', 'RECOVERY_CREDIT_SETTLED',
        'message', format('Purchase %s is settled by trade-in credit with no cash trail (recovery purchase)', v_bad.bill_number),
        'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'paid', v_bad.paid));
    ELSE
      findings := findings || jsonb_build_object(
        'severity', 'blocking', 'code', 'PURCHASE_PAID_MISMATCH',
        'message', format('Purchase %s: paid amount disagrees with its payment records', v_bad.bill_number),
        'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'paid', v_bad.paid, 'payments_sum', v_bad.paid_sum));
    END IF;
  END LOOP;

  -- ── BLOCKING: payment ↔ ledger pairing (both directions) ──────────────────
  FOR v_bad IN
    SELECT 'in' AS direction, pi.id AS payment_id, pi.amount,
           (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id) AS ledger_rows
      FROM public.payments_in pi
     WHERE pi.financial_year_id = p_fy.id
       AND (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id)
           <> 1
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_PAIRING',
      'message', 'A payment received in this year does not pair exactly with its ledger entry',
      'detail', jsonb_build_object('direction', v_bad.direction, 'payment_id', v_bad.payment_id,
                                   'amount', v_bad.amount, 'ledger_rows', v_bad.ledger_rows));
  END LOOP;

  FOR v_bad IN
    SELECT 'out' AS direction, po.id AS payment_id, po.amount,
           (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id) AS ledger_rows
      FROM public.payments_out po
     WHERE po.financial_year_id = p_fy.id
       AND (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id)
           <> 1
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_PAIRING',
      'message', 'A payment made in this year does not pair exactly with its ledger entry',
      'detail', jsonb_build_object('direction', v_bad.direction, 'payment_id', v_bad.payment_id,
                                   'amount', v_bad.amount, 'ledger_rows', v_bad.ledger_rows));
  END LOOP;

  FOR v_bad IN
    SELECT t.reference_type, t.reference_id, t.amount AS ledger_amount, t.type AS ledger_type,
           t.bank_account_id AS ledger_bank,
           CASE t.reference_type WHEN 'payment_in' THEN pi.amount WHEN 'payment_out' THEN po.amount END AS payment_amount,
           CASE t.reference_type WHEN 'payment_in' THEN pi.bank_account_id WHEN 'payment_out' THEN po.bank_account_id END AS payment_bank
      FROM public.account_transactions t
      LEFT JOIN public.payments_in pi ON t.reference_type = 'payment_in' AND pi.id = t.reference_id
      LEFT JOIN public.payments_out po ON t.reference_type = 'payment_out' AND po.id = t.reference_id
     WHERE t.financial_year_id = p_fy.id
       AND t.reference_type IN ('payment_in', 'payment_out')
       AND (
         (t.reference_type = 'payment_in' AND pi.id IS NULL)
         OR (t.reference_type = 'payment_out' AND po.id IS NULL)
         OR t.amount IS DISTINCT FROM COALESCE(pi.amount, po.amount)
         OR t.bank_account_id IS DISTINCT FROM COALESCE(pi.bank_account_id, po.bank_account_id)
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_MISMATCH',
      'message', 'A ledger entry for a payment disagrees with the payment record (amount or account)',
      'detail', jsonb_build_object('reference_type', v_bad.reference_type, 'reference_id', v_bad.reference_id,
                                   'ledger_amount', v_bad.ledger_amount, 'payment_amount', v_bad.payment_amount));
  END LOOP;

  -- ── BLOCKING: every dated row lies inside its own financial year ──────────
  FOR v_bad IN
    SELECT 'sales' AS table_name, s.bill_number AS ref, s.date AS row_date, s.financial_year_id
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND (s.date < p_fy.start_date OR s.date > p_fy.end_date)
    UNION ALL
    SELECT 'purchases', p.bill_number, p.date, p.financial_year_id
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id
       AND (p.date < p_fy.start_date OR p.date > p_fy.end_date)
    UNION ALL
    SELECT 'payments_in', pi.id::text, pi.date, pi.financial_year_id
      FROM public.payments_in pi
     WHERE pi.financial_year_id = p_fy.id
       AND (pi.date < p_fy.start_date OR pi.date > p_fy.end_date)
    UNION ALL
    SELECT 'payments_out', po.id::text, po.date, po.financial_year_id
      FROM public.payments_out po
     WHERE po.financial_year_id = p_fy.id
       AND (po.date < p_fy.start_date OR po.date > p_fy.end_date)
    UNION ALL
    SELECT 'account_transactions', t.id::text, t.date, t.financial_year_id
      FROM public.account_transactions t
     WHERE t.financial_year_id = p_fy.id
       AND (t.date < p_fy.start_date OR t.date > p_fy.end_date)
    UNION ALL
    SELECT 'account_fund_entries', f.id::text, f.date, f.financial_year_id
      FROM public.account_fund_entries f
     WHERE f.financial_year_id = p_fy.id
       AND (f.date < p_fy.start_date OR f.date > p_fy.end_date)
    UNION ALL
    SELECT 'account_transfers', tr.id::text, tr.date, tr.financial_year_id
      FROM public.account_transfers tr
     WHERE tr.financial_year_id = p_fy.id
       AND (tr.date < p_fy.start_date OR tr.date > p_fy.end_date)
    UNION ALL
    SELECT 'proforma_invoices', pr.bill_number, pr.date, pr.financial_year_id
      FROM public.proforma_invoices pr
     WHERE pr.financial_year_id = p_fy.id
       AND (pr.date < p_fy.start_date OR pr.date > p_fy.end_date)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'DATE_OUT_OF_FY',
      'message', format('A %s row is dated outside its financial year', v_bad.table_name),
      'detail', jsonb_build_object('table', v_bad.table_name, 'reference', v_bad.ref, 'row_date', v_bad.row_date));
  END LOOP;

  -- Payments must never be dated before their own bill.
  FOR v_bad IN
    SELECT pi.id::text AS ref, pi.date, s.bill_number, s.date AS bill_date
      FROM public.payments_in pi JOIN public.sales s ON s.id = pi.sale_id
     WHERE pi.financial_year_id = p_fy.id AND pi.date < s.date
    UNION ALL
    SELECT po.id::text, po.date, p.bill_number, p.date
      FROM public.payments_out po JOIN public.purchases p ON p.id = po.purchase_id
     WHERE po.financial_year_id = p_fy.id AND po.date < p.date
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_BEFORE_BILL',
      'message', 'A payment is dated before its own bill',
      'detail', jsonb_build_object('payment_id', v_bad.ref, 'payment_date', v_bad.date,
                                   'bill_number', v_bad.bill_number, 'bill_date', v_bad.bill_date));
  END LOOP;

  -- ── BLOCKING: counters equal the highest used bill number ─────────────────
  FOR v_bad IN
    SELECT 'sale' AS counter_name, p_fy.sale_counter AS counter_value,
           COALESCE(max((regexp_match(s.bill_number, '(\d{4})$'))[1]::integer), 0) AS max_used
      FROM public.sales s WHERE s.financial_year_id = p_fy.id
    UNION ALL
    SELECT 'purchase', p_fy.purchase_counter,
           COALESCE(max((regexp_match(p.bill_number, '(\d{4})$'))[1]::integer), 0)
      FROM public.purchases p WHERE p.financial_year_id = p_fy.id
    UNION ALL
    SELECT 'proforma', p_fy.proforma_counter,
           COALESCE(max((regexp_match(pr.bill_number, '(\d{4})$'))[1]::integer), 0)
      FROM public.proforma_invoices pr WHERE pr.financial_year_id = p_fy.id
  LOOP
    IF v_bad.counter_value < v_bad.max_used THEN
      findings := findings || jsonb_build_object(
        'severity', 'blocking', 'code', 'COUNTER_DRIFT',
        'message', format('The %s counter is below the highest used bill number', v_bad.counter_name),
        'detail', jsonb_build_object('counter', v_bad.counter_name, 'counter_value', v_bad.counter_value,
                                     'max_used', v_bad.max_used));
    END IF;
  END LOOP;

  -- ── BLOCKING: every sold device is backed by a sale item ──────────────────
  SELECT count(*) INTO v_count
    FROM public.inventory_items i
   WHERE i.status = 'sold'
     AND NOT EXISTS (SELECT 1 FROM public.sale_items si WHERE si.inventory_item_id = i.id);
  IF v_count > 0 THEN
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'SOLD_UNBACKED',
      'message', format('%s sold device(s) have no sale record backing their status', v_count),
      'detail', jsonb_build_object('count', v_count));
  END IF;

  -- ── Active-sale trade-in credit must be backed by trade_ins rows ──────────
  FOR v_bad IN
    SELECT s.bill_number, s.trade_in_credit,
           COALESCE((SELECT SUM(t.credit_value) FROM public.trade_ins t WHERE t.sale_id = s.id), 0) AS backed_credit
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND s.status = 'active'
       AND s.trade_in_credit > 0
       AND s.trade_in_credit IS DISTINCT FROM COALESCE((SELECT SUM(t.credit_value) FROM public.trade_ins t WHERE t.sale_id = s.id), 0)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'TRADE_IN_CREDIT_UNBACKED',
      'message', format('Sale %s carries trade-in credit that is not backed by its trade-in records', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'credit', v_bad.trade_in_credit,
                                   'backed_credit', v_bad.backed_credit));
  END LOOP;

  FOR v_bad IN
    SELECT s.bill_number, s.trade_in_credit
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND s.status = 'cancelled'
       AND s.trade_in_credit > 0
       AND NOT EXISTS (SELECT 1 FROM public.trade_ins t WHERE t.sale_id = s.id)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'warning', 'code', 'CANCELLED_CREDIT_RETAINED',
      'message', format('Cancelled sale %s retains trade-in credit with no trade-in records', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'credit', v_bad.trade_in_credit));
  END LOOP;

  -- ── WARNING: open proformas (reviewed, never auto-converted) ──────────────
  FOR v_proforma IN
    SELECT pr.bill_number, pr.date, pr.final_total, pt.name AS party_name
      FROM public.proforma_invoices pr
      LEFT JOIN public.parties pt ON pt.id = pr.party_id
     WHERE pr.financial_year_id = p_fy.id AND pr.status = 'active'
     ORDER BY pr.date, pr.bill_number
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'warning', 'code', 'OPEN_PROFORMA',
      'message', format('Proforma %s is still open — review it before closing (it is never converted automatically)', v_proforma.bill_number),
      'detail', jsonb_build_object('bill_number', v_proforma.bill_number, 'date', v_proforma.date,
                                   'final_total', v_proforma.final_total, 'party', v_proforma.party_name));
  END LOOP;

  -- ── WARNING: negative closing account balances ────────────────────────────
  FOR v_acct IN
    SELECT ba.id, ba.name,
           COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0) AS balance
      FROM public.bank_accounts ba
      LEFT JOIN public.account_transactions t
        ON t.bank_account_id = ba.id AND t.financial_year_id = p_fy.id
     GROUP BY ba.id, ba.name
    HAVING COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0) < 0
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'warning', 'code', 'NEGATIVE_ACCOUNT_BALANCE',
      'message', format('Account %s closes with a negative balance — verify it is a real overdraft', v_acct.name),
      'detail', jsonb_build_object('account_id', v_acct.id, 'account', v_acct.name, 'balance', v_acct.balance));
  END LOOP;

  -- ── INFO: outstanding invoices and bills (NEVER blocking by themselves) ───
  SELECT count(*), COALESCE(sum(s.due), 0) INTO v_count, v_total
    FROM public.sales s
   WHERE s.financial_year_id = p_fy.id AND s.status = 'active' AND s.due > 0;
  findings := findings || jsonb_build_object(
    'severity', 'info', 'code', 'RECEIVABLES_SUMMARY',
    'message', format('%s outstanding customer invoice(s) totalling Rs. %s — preserved as closing receivables (does not block closure)',
                      v_count, v_total::text),
    'detail', jsonb_build_object('count', v_count, 'total', v_total));

  SELECT count(*), COALESCE(sum(p.due), 0) INTO v_count, v_total
    FROM public.purchases p
   WHERE p.financial_year_id = p_fy.id AND p.status = 'active' AND p.due > 0;
  findings := findings || jsonb_build_object(
    'severity', 'info', 'code', 'PAYABLES_SUMMARY',
    'message', format('%s outstanding supplier bill(s) totalling Rs. %s — preserved as closing payables (does not block closure)',
                      v_count, v_total::text),
    'detail', jsonb_build_object('count', v_count, 'total', v_total));

  -- ── INFO: closing inventory position (the WHOLE current stock) ────────────
  SELECT count(*), COALESCE(sum(i.purchase_price), 0) INTO v_count, v_total
    FROM public.inventory_items i
   WHERE i.status = 'in_stock';
  findings := findings || jsonb_build_object(
    'severity', 'info', 'code', 'INVENTORY_SUMMARY',
    'message', format('%s device(s) in stock at cost Rs. %s — frozen as the closing inventory snapshot',
                      v_count, v_total::text),
    'detail', jsonb_build_object('count', v_count, 'value', v_total));

  -- ── INFO: bill-number gaps from deleted bills (cosmetic, recorded) ────────
  FOR v_gap IN
    SELECT 'sale' AS kind, n.gap
      FROM generate_series(1, p_fy.sale_counter) AS n(gap)
     WHERE NOT EXISTS (SELECT 1 FROM public.sales s
                        WHERE s.financial_year_id = p_fy.id
                          AND s.bill_number = 'SAL-' || public.fy_start_year_full(p_fy) || '-' || public.fy_end_year_2(p_fy) || '-' || lpad(n.gap::text, 4, '0'))
    UNION ALL
    SELECT 'proforma', n.gap
      FROM generate_series(1, p_fy.proforma_counter) AS n(gap)
     WHERE NOT EXISTS (SELECT 1 FROM public.proforma_invoices pr
                        WHERE pr.financial_year_id = p_fy.id
                          AND pr.bill_number = 'PI-' || public.fy_start_year_full(p_fy) || '-' || public.fy_end_year_2(p_fy) || '-' || lpad(n.gap::text, 4, '0'))
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'info', 'code', 'BILL_NUMBER_GAP',
      'message', format('Bill number gap: %s %s was consumed by a deleted document (cosmetic)', v_gap.kind, v_gap.gap),
      'detail', jsonb_build_object('kind', v_gap.kind, 'gap', v_gap.gap));
  END LOOP;

  RETURN findings;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.validate_fy_close(public.financial_years) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.validate_fy_close(public.financial_years) TO authenticated, service_role;

-- write_fy_closing_record: inventory snapshot = the whole current stock.
CREATE OR REPLACE FUNCTION private.write_fy_closing_record(
  p_fy public.financial_years,
  p_closed_by uuid,
  p_synthesized boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  findings jsonb;
  v_closing_id uuid;
  v_count integer;
  v_total numeric;
  v_blocking integer := 0;
  v_warnings integer := 0;
  v_info integer := 0;
  f record;
  v_acct record;
BEGIN
  findings := private.validate_fy_close(p_fy);
  FOR f IN SELECT * FROM jsonb_to_recordset(findings)
             AS x(severity text, code text, message text, detail jsonb)
  LOOP
    IF f.severity = 'blocking' THEN v_blocking := v_blocking + 1;
    ELSIF f.severity = 'warning' THEN v_warnings := v_warnings + 1;
    ELSE v_info := v_info + 1;
    END IF;
  END LOOP;

  INSERT INTO public.financial_year_closings (
    financial_year_id, closed_by, synthesized,
    blocking_error_count, warning_count, info_count,
    sale_counter, purchase_counter, proforma_counter
  ) VALUES (
    p_fy.id, p_closed_by, p_synthesized,
    v_blocking, v_warnings, v_info,
    p_fy.sale_counter, p_fy.purchase_counter, p_fy.proforma_counter
  )
  RETURNING id INTO v_closing_id;

  -- Account balances (the authoritative closing balances).
  FOR v_acct IN
    SELECT ba.id AS bank_account_id,
           COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0) AS balance
      FROM public.bank_accounts ba
      LEFT JOIN public.account_transactions t
        ON t.bank_account_id = ba.id AND t.financial_year_id = p_fy.id
     GROUP BY ba.id
  LOOP
    INSERT INTO public.closing_account_balances (closing_id, bank_account_id, balance)
      VALUES (v_closing_id, v_acct.bank_account_id, v_acct.balance);
  END LOOP;

  -- Receivables: outstanding active sales of the closing year, frozen at
  -- their current due (the closing boundary position).
  INSERT INTO public.closing_receivables (closing_id, sale_id, party_id, bill_number, sale_date, amount)
    SELECT v_closing_id, s.id, s.party_id, s.bill_number, s.date, s.due
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id AND s.status = 'active' AND s.due > 0;

  -- Payables: symmetric.
  INSERT INTO public.closing_payables (closing_id, purchase_id, party_id, bill_number, purchase_date, amount)
    SELECT v_closing_id, p.id, p.party_id, p.bill_number, p.date, p.due
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id AND p.status = 'active' AND p.due > 0;

  -- Inventory position: the store's WHOLE in-stock set at the closing
  -- boundary (canonical devices — the acquisition year is provenance).
  INSERT INTO public.closing_inventory_items (
    closing_id, inventory_item_id, brand, model, imei, ram_rom, color,
    purchase_price, snapshot_value, source, status, acquisition_fy_id
  )
    SELECT v_closing_id, i.id, i.brand, i.model, i.imei, i.ram_rom, i.color,
           i.purchase_price, i.purchase_price, i.source, i.status, i.financial_year_id
      FROM public.inventory_items i
     WHERE i.status = 'in_stock';

  -- Validation results (the full review, persisted with the record).
  FOR f IN SELECT * FROM jsonb_to_recordset(findings)
             AS x(severity text, code text, message text, detail jsonb)
  LOOP
    INSERT INTO public.closing_validation_results (closing_id, severity, code, message, detail)
      VALUES (v_closing_id, f.severity, f.code, f.message, f.detail);
  END LOOP;

  -- Refresh the header totals from the persisted details.
  SELECT count(*), COALESCE(sum(amount), 0) INTO v_count, v_total
    FROM public.closing_receivables WHERE closing_id = v_closing_id;
  UPDATE public.financial_year_closings SET total_receivables = v_total WHERE id = v_closing_id;

  SELECT count(*), COALESCE(sum(amount), 0) INTO v_count, v_total
    FROM public.closing_payables WHERE closing_id = v_closing_id;
  UPDATE public.financial_year_closings SET total_payables = v_total WHERE id = v_closing_id;

  SELECT count(*), COALESCE(sum(snapshot_value), 0) INTO v_count, v_total
    FROM public.closing_inventory_items WHERE closing_id = v_closing_id;
  UPDATE public.financial_year_closings
     SET closing_inventory_count = v_count, closing_inventory_value = v_total
   WHERE id = v_closing_id;

  RETURN jsonb_build_object(
    'closing_id', v_closing_id,
    'blocking', v_blocking,
    'warnings', v_warnings,
    'info', v_info,
    'total_receivables', (SELECT total_receivables FROM public.financial_year_closings WHERE id = v_closing_id),
    'total_payables', (SELECT total_payables FROM public.financial_year_closings WHERE id = v_closing_id),
    'closing_inventory_count', (SELECT closing_inventory_count FROM public.financial_year_closings WHERE id = v_closing_id),
    'closing_inventory_value', (SELECT closing_inventory_value FROM public.financial_year_closings WHERE id = v_closing_id)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION private.write_fy_closing_record(public.financial_years, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.write_fy_closing_record(public.financial_years, uuid, boolean) TO authenticated, service_role;
