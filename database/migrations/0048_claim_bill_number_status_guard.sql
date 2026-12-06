-- ─────────────────────────────────────────────────────────────────────────────
-- 0048 — Forward fix after M8 live testing: claim_purchase_bill_number
-- validates the year's state before consuming anything.
--
-- 0047's helper locked + incremented unconditionally; on a CLOSED year the
-- counter UPDATE fired trg_fy_lifecycle_guard ('A closed financial year is
-- finalized…') before the caller could raise the reference's friendly
-- status message — and unlike the reference RPC (which validates status
-- after the lock but BEFORE the increment), the UPDATE itself was the
-- first statement to touch a closed year. The reference's exact ordering
-- is restored INSIDE the helper: lock (FOR UPDATE) → read state →
-- increment ONLY when open. Non-open years return a NULL bill number plus
-- the row's state (the caller already holds the lock and raises its
-- context-specific rejection — create_purchase and
-- create_trade_in_purchase_bill use different closed-year texts).
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- DROP+CREATE (CREATE OR REPLACE cannot change a return type).
DROP FUNCTION IF EXISTS private.claim_purchase_bill_number(uuid);

CREATE OR REPLACE FUNCTION private.claim_purchase_bill_number(p_fy_id uuid)
RETURNS TABLE(bill_number text, fy_status text, fy_start date, fy_end date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  fy public.financial_years%ROWTYPE;
BEGIN
  -- The reference create_purchase's opening FOR UPDATE: every bill for a
  -- financial year serializes here (create vs create, create vs close).
  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;

  IF fy.status = 'open' THEN
    UPDATE public.financial_years
       SET purchase_counter = fy.purchase_counter + 1
     WHERE id = p_fy_id;
    bill_number := 'PUR-' || public.fy_start_year_full(fy) || '-' || public.fy_end_year_2(fy)
                   || '-' || lpad((fy.purchase_counter + 1)::text, 4, '0');
  ELSE
    -- Nothing consumed: the caller (already holding the row lock for the
    -- rest of its transaction) raises the context-specific rejection.
    bill_number := NULL;
  END IF;
  fy_status := fy.status;
  fy_start := fy.start_date;
  fy_end := fy.end_date;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION private.claim_purchase_bill_number(uuid) IS
  'Atomic purchase bill-number claim: locks the FY row, consumes exactly one counter ONLY when the year is open, returns the canonical PUR-… number plus the year state. Called inside the Go purchase/recovery transactions; failed transactions roll the counter back.';

-- Restate the EXECUTE grant (the DROP above dropped it; kept explicit so
-- the migration is self-describing — the 0046/0047 convention).
GRANT EXECUTE ON FUNCTION private.claim_purchase_bill_number(uuid) TO fusion_app;
