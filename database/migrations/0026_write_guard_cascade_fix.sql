-- ─────────────────────────────────────────────────────────────────────────────
-- 0026 — Write-guard fix: allow ON DELETE CASCADE paths on child line items.
--
-- Forward correction of the child-table branches of
-- private.enforce_open_year_for_write (introduced by 0024, applied to TEST).
--
-- DEFECT
--   The child-table branches (sale_items / trade_ins, purchase_items,
--   proforma_invoice_items / proforma_trade_ins) rejected ANY modify/delete
--   whose parent document lookup returned no row. But PostgreSQL executes
--   ON DELETE CASCADE by deleting the PARENT first and then the cascaded
--   child rows — so the child trigger fires when the parent is already
--   gone, the lookup returns NULL, and a perfectly legitimate direct DELETE
--   of a sale/purchase/proforma in an OPEN year (or any cascade path) was
--   rejected with "Cannot modify or delete line items of a missing sale".
--   (The RPCs never hit this because they delete children explicitly before
--   the parent — FK-safe order.)
--
-- CORRECTION
--   A child row whose parent no longer exists is debris of an authorized
--   parent deletion (the parent table's own guard governed that deletion).
--   The child branches therefore reject only when the parent EXISTS and is
--   not OPEN. Everything else in the trigger family is byte-identical to
--   0024's version.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.enforce_open_year_for_write()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_fy_id uuid;
  v_status text;
BEGIN
  -- Narrow maintenance escape: DB-admin tooling only (migrations, reset,
  -- reseed, fixtures). Never set by any application path.
  IF coalesce(current_setting('fusionone.maintenance', true), '') = 'on' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  -- ── Tables that carry financial_year_id directly ─────────────────────────
  IF TG_TABLE_NAME IN ('sales', 'purchases', 'payments_in', 'payments_out',
                       'account_transactions', 'account_fund_entries',
                       'account_transfers', 'proforma_invoices') THEN
    v_fy_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.financial_year_id
                    ELSE OLD.financial_year_id END;
    SELECT status INTO v_status FROM public.financial_years WHERE id = v_fy_id;

    IF TG_OP = 'INSERT' THEN
      IF v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot insert a % row into a % financial year', TG_TABLE_NAME, v_status;
      END IF;
      RETURN NEW;

    ELSIF TG_OP = 'UPDATE' THEN
      -- Moving a row to a different year rewrites history: never allowed
      -- into a non-open year.
      IF NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id THEN
        IF (SELECT status FROM public.financial_years WHERE id = NEW.financial_year_id) <> 'open' THEN
          RAISE EXCEPTION 'A % row cannot be moved into a non-open financial year', TG_TABLE_NAME;
        END IF;
      END IF;
      -- The single deliberate exception: a closed year's bills keep their
      -- live outstanding position — ONLY the paid/due columns may change
      -- (cross-year collection updating the current outstanding).
      IF v_status = 'closed' AND TG_TABLE_NAME IN ('sales', 'purchases') THEN
        IF (to_jsonb(NEW) - 'paid' - 'due') IS DISTINCT FROM (to_jsonb(OLD) - 'paid' - 'due') THEN
          RAISE EXCEPTION 'A closed financial year is finalized — only the outstanding paid/due balance of its bills may still change';
        END IF;
        RETURN NEW;
      END IF;
      IF v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot modify a % row of a % financial year', TG_TABLE_NAME, v_status;
      END IF;
      RETURN NEW;

    ELSE -- DELETE
      IF v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot delete a % row of a % financial year', TG_TABLE_NAME, v_status;
      END IF;
      RETURN OLD;
    END IF;
  END IF;

  -- ── inventory_items: acquisition-provenance semantics ────────────────────
  -- The row's financial_year_id is the year the device ENTERED stock.
  -- INSERT is guarded (no back-dated fabrication); UPDATE stays live
  -- (selling old stock, confirming costs — current operational state; the
  -- closing snapshot preserves the historical position); DELETE is guarded.
  IF TG_TABLE_NAME = 'inventory_items' THEN
    IF TG_OP = 'INSERT' THEN
      IF (SELECT status FROM public.financial_years WHERE id = NEW.financial_year_id) <> 'open' THEN
        RAISE EXCEPTION 'A device can only enter stock in an open financial year';
      END IF;
      RETURN NEW;

    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id
         AND (SELECT status FROM public.financial_years WHERE id = NEW.financial_year_id) <> 'open' THEN
        RAISE EXCEPTION 'A device''s acquisition year cannot be rewritten to a non-open financial year';
      END IF;
      RETURN NEW;

    ELSE -- DELETE
      IF (SELECT status FROM public.financial_years WHERE id = OLD.financial_year_id) <> 'open' THEN
        RAISE EXCEPTION 'A device acquired in a closed financial year cannot be deleted';
      END IF;
      RETURN OLD;
    END IF;
  END IF;

  -- ── Document line items: the parent document's year must be open ────────
  -- A MISSING parent means the row is debris of an authorized parent
  -- deletion (ON DELETE CASCADE deletes the parent before the children, so
  -- the child trigger fires with the parent already gone). The parent
  -- table's own guard governs that deletion; the child guard only rejects
  -- modifications of rows whose parent EXISTS and is not open.
  IF TG_TABLE_NAME IN ('sale_items', 'trade_ins') THEN
    IF TG_OP <> 'DELETE' THEN
      SELECT fy.status INTO v_status
        FROM public.sales s
        JOIN public.financial_years fy ON fy.id = s.financial_year_id
       WHERE s.id = NEW.sale_id;
      IF v_status IS NOT NULL AND v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot add or modify line items of a % sale', v_status;
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT fy.status INTO v_status
        FROM public.sales s
        JOIN public.financial_years fy ON fy.id = s.financial_year_id
       WHERE s.id = OLD.sale_id;
      IF v_status IS NOT NULL AND v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot modify or delete line items of a % sale', v_status;
      END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'purchase_items' THEN
    IF TG_OP <> 'DELETE' THEN
      SELECT fy.status INTO v_status
        FROM public.purchases p
        JOIN public.financial_years fy ON fy.id = p.financial_year_id
       WHERE p.id = NEW.purchase_id;
      IF v_status IS NOT NULL AND v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot add or modify line items of a % purchase', v_status;
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT fy.status INTO v_status
        FROM public.purchases p
        JOIN public.financial_years fy ON fy.id = p.financial_year_id
       WHERE p.id = OLD.purchase_id;
      IF v_status IS NOT NULL AND v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot modify or delete line items of a % purchase', v_status;
      END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME IN ('proforma_invoice_items', 'proforma_trade_ins') THEN
    IF TG_OP <> 'DELETE' THEN
      SELECT fy.status INTO v_status
        FROM public.proforma_invoices pr
        JOIN public.financial_years fy ON fy.id = pr.financial_year_id
       WHERE pr.id = NEW.proforma_invoice_id;
      IF v_status IS NOT NULL AND v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot add or modify line items of a % proforma', v_status;
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT fy.status INTO v_status
        FROM public.proforma_invoices pr
        JOIN public.financial_years fy ON fy.id = pr.financial_year_id
       WHERE pr.id = OLD.proforma_invoice_id;
      IF v_status IS NOT NULL AND v_status <> 'open' THEN
        RAISE EXCEPTION 'Cannot modify or delete line items of a % proforma', v_status;
      END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  -- ── Closing records: writable only by the close transaction itself ──────
  IF TG_TABLE_NAME = 'financial_year_closings' THEN
    IF TG_OP = 'INSERT' THEN
      IF (SELECT status FROM public.financial_years WHERE id = NEW.financial_year_id) <> 'open' THEN
        RAISE EXCEPTION 'A closing record is written only by closing an open financial year';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id
       AND (SELECT status FROM public.financial_years WHERE id = NEW.financial_year_id) <> 'open' THEN
      RAISE EXCEPTION 'A closing record cannot be re-pointed to a non-open financial year';
    END IF;
    IF (SELECT status FROM public.financial_years WHERE id = OLD.financial_year_id) <> 'open' THEN
      RAISE EXCEPTION 'A finalized closing record is immutable — corrections require the audited maintenance path';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  -- closing_account_balances / closing_receivables / closing_payables /
  -- closing_inventory_items / closing_validation_results: same rule via
  -- the parent closing record (a missing parent = cascade debris — allow).
  IF TG_OP <> 'DELETE' THEN
    SELECT fy.status INTO v_status
      FROM public.financial_year_closings c
      JOIN public.financial_years fy ON fy.id = c.financial_year_id
     WHERE c.id = NEW.closing_id;
  ELSE
    SELECT fy.status INTO v_status
      FROM public.financial_year_closings c
      JOIN public.financial_years fy ON fy.id = c.financial_year_id
     WHERE c.id = OLD.closing_id;
  END IF;
  IF v_status IS NOT NULL AND v_status <> 'open' THEN
    RAISE EXCEPTION 'Finalized closing details are immutable — corrections require the audited maintenance path';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enforce_open_year_for_write() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.enforce_open_year_for_write() TO authenticated, service_role;
