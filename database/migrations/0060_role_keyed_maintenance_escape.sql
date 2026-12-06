-- 0060 — Role-keyed maintenance escape (Phase 9, mandate §46)
--
-- fusionone.maintenance='on' was a plain custom GUC any session could set
-- (custom two-part GUCs carry no privilege and cannot be revoked) — the
-- runtime app role could therefore bypass the closed-year write guards and
-- the FY lifecycle guard merely by setting it. The escape is now keyed to
-- an unspoofable attribute: the session's user must be a MEMBER of the
-- new fusionone_maintenance group role (cluster-level membership, writable
-- only by CREATEROLE/superuser) AND set the GUC. Every legitimate setter
-- already connects as the DB admin (postgres): the Go integration-test
-- fixture helpers, the prodreconc rollback script, and admin tooling —
-- none of the runtime, the migrations, or the reset/reseed tools set the
-- GUC. Runtime permissions are UNCHANGED (EXECUTE posture restated
-- verbatim); the escape is simply inert for every non-admin role.
--
-- Objects: role fusionone_maintenance (NOLOGIN, no grants to runtime
-- roles); membership for postgres only; both guard functions' bodies
-- re-created byte-identically except the escape condition.

-- ═ 1. The maintenance group role (idempotent) ════════════════════

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusionone_maintenance') THEN
    CREATE ROLE fusionone_maintenance NOLOGIN;
  END IF;
END
$$;

-- Membership for the DB-admin credential ONLY (apply.ts, prodreconc
-- rollback, the Go suites' fixtureAdmin helpers). Never granted to
-- fusion_app / service_role / authenticated / anon.
GRANT fusionone_maintenance TO postgres;

-- ═ 2. The guard functions (escape condition keyed to the role) ═══════

CREATE OR REPLACE FUNCTION private.enforce_open_year_for_write()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_fy_id uuid;
  v_status text;
BEGIN
  -- Narrow maintenance escape: DB-admin tooling only (migrations, reset,
  -- reseed, fixtures). Never set by any application path. The escape is
  -- ROLE-KEYED (0060, mandate §46): the session must BOTH hold the
  -- fusionone_maintenance group role (admin-only membership) AND set the
  -- GUC — a runtime role that merely sets the custom GUC gets nothing
  -- (custom GUCs are unpriviledged and cannot be revoked any other way).
  IF pg_has_role(current_user, 'fusionone_maintenance', 'MEMBER')
     AND coalesce(current_setting('fusionone.maintenance', true), '') = 'on' THEN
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
CREATE OR REPLACE FUNCTION private.enforce_fy_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Narrow maintenance escape (DB-admin tooling only). ROLE-KEYED (0060,
  -- mandate §46): fusionone_maintenance membership + the GUC together.
  IF pg_has_role(current_user, 'fusionone_maintenance', 'MEMBER')
     AND coalesce(current_setting('fusionone.maintenance', true), '') = 'on' THEN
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

REVOKE EXECUTE ON FUNCTION private.enforce_open_year_for_write() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.enforce_open_year_for_write()
  TO authenticated, service_role, fusion_app;

REVOKE EXECUTE ON FUNCTION private.enforce_fy_lifecycle() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.enforce_fy_lifecycle()
  TO authenticated, service_role, fusion_app;

-- ═ 3. Deterministic verification ═══════════════════════════════════

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusionone_maintenance') THEN
    RAISE EXCEPTION '0060 verification failed: fusionone_maintenance role missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m
              JOIN pg_roles g ON g.oid = m.roleid
             WHERE g.rolname = 'fusionone_maintenance'
               AND m.member IN (SELECT oid FROM pg_roles
                                 WHERE rolname IN ('fusion_app', 'service_role',
                                                   'authenticated', 'anon'))) THEN
    RAISE EXCEPTION '0060 verification failed: a runtime role holds fusionone_maintenance membership';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'private' AND p.proname = 'enforce_open_year_for_write'
                    AND position('fusionone_maintenance' in p.prosrc) > 0) THEN
    RAISE EXCEPTION '0060 verification failed: enforce_open_year_for_write is not role-keyed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'private' AND p.proname = 'enforce_fy_lifecycle'
                    AND position('fusionone_maintenance' in p.prosrc) > 0) THEN
    RAISE EXCEPTION '0060 verification failed: enforce_fy_lifecycle is not role-keyed';
  END IF;
END
$$;
