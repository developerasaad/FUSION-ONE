-- ─────────────────────────────────────────────────────────────────────────────
-- 0024 — Closed-year write protection, lifecycle enforcement, grant hardening.
--
-- Final migration of the financial-year/accounting refactor (target design:
-- docs/analysis/FY_REFACTOR_TARGET_ARCHITECTURE.md §8 and §10).
--
-- WHAT CHANGES
--   1. Closed-year write protection — the BEFORE trigger family
--      private.enforce_open_year_for_write on every financial-year-carrying
--      table and every document line-item table:
--        * INSERT requires the row's (or parent document's) financial year
--          to be OPEN — nothing can be posted into a closed or upcoming
--          year, whatever the write path (the R2 exploit class: direct
--          authenticated table writes bypassing every RPC guard);
--        * UPDATE / DELETE on rows of a closed year are rejected — history
--          is final — with exactly ONE deliberate exception: a closed
--          year's bill headers keep their live outstanding position, so
--          ONLY the paid/due columns may still change (cross-year
--          collection maintains the current outstanding without touching
--          any historical fact);
--        * inventory_items follow acquisition-provenance semantics: a
--          device may ENTER stock only in an open year, but its current
--          operational state (status, confirmed cost) remains live even
--          when the acquisition year is closed — the closing snapshot
--          preserves the historical position, the live row carries the
--          present one;
--        * the closing-record tables are writable only while their year is
--          open (the close transaction itself); once finalized they are
--          immutable.
--      A narrow maintenance escape exists EXCLUSIVELY for DB-admin
--      tooling (migrations, reset, reseed, fixtures):
--          SET fusionone.maintenance = 'on';
--      App sessions never set this GUC; it is not usable through any
--      application path.
--   2. Lifecycle enforcement on financial_years itself:
--        * a CLOSED year is permanent — no ordinary reopen, modify or
--          delete path exists (corrections are audited, separately
--          authorized operations in maintenance mode);
--        * a year may become OPEN only on or after its start date;
--        * at most ONE operationally open year may exist — enforced by a
--          partial unique index, immune to races by construction.
--   3. Grant hardening (least privilege): the money and lifecycle RPCs
--      become executable by authenticated (and service_role) only — the
--      anonymous role loses execute on receive_payment, pay_purchase,
--      add_funds and transfer_funds (close_financial_year and
--      complete_store_setup were already hardened in 0021).
--
-- WHAT DOES NOT CHANGE
--   RLS remains the outer boundary; the triggers enforce what RLS cannot
--   express (period semantics). Open-year behavior is unchanged: every
--   legitimate RPC write path continues to work exactly as before.
--
-- NO PRODUCTION STEP: this migration is applied to TEST only (canonical
-- runner). Production promotion is a separately authorized operation.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1. The closed-year write-guard trigger family ──────────────────────────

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
  IF TG_TABLE_NAME IN ('sale_items', 'trade_ins') THEN
    IF TG_OP <> 'DELETE' THEN
      SELECT fy.status INTO v_status
        FROM public.sales s
        JOIN public.financial_years fy ON fy.id = s.financial_year_id
       WHERE s.id = NEW.sale_id;
      IF v_status IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'Cannot add or modify line items of a % sale', coalesce(v_status, 'missing');
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT fy.status INTO v_status
        FROM public.sales s
        JOIN public.financial_years fy ON fy.id = s.financial_year_id
       WHERE s.id = OLD.sale_id;
      IF v_status IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'Cannot modify or delete line items of a % sale', coalesce(v_status, 'missing');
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
      IF v_status IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'Cannot add or modify line items of a % purchase', coalesce(v_status, 'missing');
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT fy.status INTO v_status
        FROM public.purchases p
        JOIN public.financial_years fy ON fy.id = p.financial_year_id
       WHERE p.id = OLD.purchase_id;
      IF v_status IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'Cannot modify or delete line items of a % purchase', coalesce(v_status, 'missing');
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
      IF v_status IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'Cannot add or modify line items of a % proforma', coalesce(v_status, 'missing');
      END IF;
    END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT fy.status INTO v_status
        FROM public.proforma_invoices pr
        JOIN public.financial_years fy ON fy.id = pr.financial_year_id
       WHERE pr.id = OLD.proforma_invoice_id;
      IF v_status IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'Cannot modify or delete line items of a % proforma', coalesce(v_status, 'missing');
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
  -- the parent closing record.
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
  IF v_status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'Finalized closing details are immutable — corrections require the audited maintenance path';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enforce_open_year_for_write() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.enforce_open_year_for_write() TO authenticated, service_role;

CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.sales
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.purchases
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.payments_in
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.payments_out
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.account_transactions
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.account_fund_entries
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.account_transfers
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.proforma_invoices
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_items
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.sale_items
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_items
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.trade_ins
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.proforma_invoice_items
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.proforma_trade_ins
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.financial_year_closings
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.closing_account_balances
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.closing_receivables
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.closing_payables
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.closing_inventory_items
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();
CREATE TRIGGER trg_open_year_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.closing_validation_results
  FOR EACH ROW EXECUTE FUNCTION private.enforce_open_year_for_write();

-- ─── 2. Lifecycle enforcement on financial_years itself ─────────────────────

CREATE OR REPLACE FUNCTION private.enforce_fy_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Narrow maintenance escape (DB-admin tooling only).
  IF coalesce(current_setting('fusionone.maintenance', true), '') = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  -- A closed year is permanent: no ordinary reopen, edit or delete.
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.status = 'closed' THEN
    RAISE EXCEPTION 'A closed financial year is finalized — it cannot be reopened, modified, or deleted';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A financial year cannot be deleted';
  END IF;

  -- A year may become open only on or after its start date (the single
  -- open year guarantee is enforced by the partial unique index below).
  IF NEW.status = 'open'
     AND (TG_OP = 'INSERT' OR OLD.status <> 'open')
     AND private.business_date() < NEW.start_date THEN
    RAISE EXCEPTION 'A financial year cannot be opened before its start date (%)', NEW.start_date;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enforce_fy_lifecycle() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.enforce_fy_lifecycle() TO authenticated, service_role;

CREATE TRIGGER trg_fy_lifecycle_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.financial_years
  FOR EACH ROW EXECUTE FUNCTION private.enforce_fy_lifecycle();

-- At most ONE operationally open financial year — database-enforced and
-- race-proof by construction (the unique index aborts any second opener).
DO $$
DECLARE
  v_open integer;
BEGIN
  SELECT count(*) INTO v_open FROM public.financial_years WHERE status = 'open';
  IF v_open > 1 THEN
    RAISE EXCEPTION 'Cannot create the single-open guarantee: % financial years are currently open — resolve the duplicates first', v_open;
  END IF;
END;
$$;

CREATE UNIQUE INDEX one_open_financial_year
  ON public.financial_years ((1))
  WHERE status = 'open';

-- ─── 3. Grant hardening: money RPCs authenticated-only ──────────────────────
-- Least privilege: the anonymous role loses execute on every RPC that
-- moves money or changes lifecycle state. close_financial_year and
-- complete_store_setup were already hardened in 0021; the four money RPCs
-- below carried the historical anon grant since 0003/0007/0014.

REVOKE EXECUTE ON FUNCTION public.receive_payment(uuid, numeric, date, uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.pay_purchase(uuid, numeric, date, uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_funds(uuid, numeric, date, uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.transfer_funds(uuid, uuid, numeric, date, uuid, text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.receive_payment(uuid, numeric, date, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pay_purchase(uuid, numeric, date, uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_funds(uuid, numeric, date, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_funds(uuid, uuid, numeric, date, uuid, text) TO authenticated, service_role;
