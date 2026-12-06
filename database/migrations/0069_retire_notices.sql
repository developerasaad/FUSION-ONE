-- ─────────────────────────────────────────────────────────────────────────────
-- 0069 — Retire the operational Notices runtime objects (A1 cutover, final).
--
-- The canonical Alerts architecture (0067/0068) replaced the request-time
-- notice detector completely: alert eligibility is maintained by the
-- business domains inside their own transactions, persisted in
-- public.alerts, and read through /api/alerts (the grouped, keyset-
-- paginated read model). The Go runtime no longer references any object
-- below — this migration removes the last operational Notices artifacts
-- from the ACTIVE schema:
--
--   1. public.notices_feed()            — the 0058 five-detector full-scan
--                                          RPC (sales/purchases/stock/
--                                          proformas/failed-jobs), granted
--                                          to fusion_app at 0051/0058.
--   2. the notices.read permission      — seeded at 0051; 0067 already
--      (+ its role_permissions rows)      migrated EVERY role association
--                                          (including custom roles) to
--                                          alerts.read, so the grants are
--                                          now duplicate state.
--   3. the message_jobs_app_read policy — 0051's notices.read-gated SELECT
--                                          defense-in-depth for the
--                                          notices path. 0052's
--                                          message_jobs_app_all runtime
--                                          policy (the documented Go-layer
--                                          authorization boundary for the
--                                          messaging HTTP surface) already
--                                          supersedes it (OR-permissive);
--                                          with the notices path gone it
--                                          is dead weight.
--
-- Dependency verification performed before this drop (both zero):
--   * no view/rule depends on notices_feed() (pg_depend → pg_rewrite);
--   * no function body calls it (pg_proc.prosrc scan) — the analytics
--     workspace RPC (analytics_workspace()) is independent.
-- PostgreSQL does not track function-to-function dependencies, so the
-- migration re-asserts BOTH checks transactionally and fails loudly
-- before dropping anything if an unexpected dependency appeared. The
-- drop itself is plain (NO CASCADE — a dependent object must block it,
-- never be silently destroyed).
--
-- Preserved untouched (the canonical Alerts trust boundary, 0067):
--   * permissions alerts.read (owner+user, migrated from notices.read)
--     and alerts.security.read (owner-only);
--   * public.alerts / alert_user_states / alert_email_deliveries, their
--     RLS policies, indexes and the private.* lifecycle helpers;
--   * message_jobs_app_all (the runtime trust boundary) and every other
--     messaging policy/grant.
--
-- Historical migrations (0051/0058) keep their notices terminology —
-- migration history is immutable; only the ACTIVE schema is canonical.
--
-- NO PRODUCTION STEP: TEST only (canonical runner; production runs the
-- same chain through its deployment window — see PRODUCTION_MIGRATION.md).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Pre-drop dependency assertions (fail loudly BEFORE any change) ══════

DO $$
BEGIN
  -- (a) No view/rule may depend on notices_feed().
  IF EXISTS (
    SELECT 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid
      JOIN pg_class dependent ON dependent.oid = r.ev_class
     WHERE d.refobjid = 'public.notices_feed()'::regprocedure
       AND d.classid = 'pg_rewrite'::regclass
  ) THEN
    RAISE EXCEPTION '0069 pre-check failed: a view depends on public.notices_feed() — refusing to drop';
  END IF;

  -- (b) No other function body may call it.
  IF EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.prosrc LIKE '%notices_feed%'
       AND p.oid <> 'public.notices_feed()'::regprocedure
  ) THEN
    RAISE EXCEPTION '0069 pre-check failed: a function body references notices_feed() — refusing to drop';
  END IF;

  -- (c) The canonical Alerts permission grants must already exist (0067
  -- ran): retiring notices.read must never leave a role without its
  -- alerts.read replacement.
  IF NOT EXISTS (SELECT 1 FROM public.role_permissions
                  WHERE permission_key = 'alerts.read' AND role_key = 'owner')
     OR NOT EXISTS (SELECT 1 FROM public.role_permissions
                     WHERE permission_key = 'alerts.read' AND role_key = 'user') THEN
    RAISE EXCEPTION '0069 pre-check failed: alerts.read owner/user grants missing (0067 not applied?)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.role_permissions
                  WHERE permission_key = 'alerts.security.read' AND role_key = 'owner') THEN
    RAISE EXCEPTION '0069 pre-check failed: alerts.security.read owner grant missing (0067 not applied?)';
  END IF;
END
$$;

-- ═══ 2. Retire the notice-feed RPC (plain drop — dependents asserted above) ═

DROP FUNCTION IF EXISTS public.notices_feed();

-- ═══ 3. Retire the notices.read-gated message_jobs read policy ═══════════════
-- (0052's message_jobs_app_all runtime policy remains the trust boundary.)

DROP POLICY IF EXISTS message_jobs_app_read ON public.message_jobs;

-- ═══ 4. Retire the notices.read permission and its grants ═══════════════════

DELETE FROM public.role_permissions WHERE permission_key = 'notices.read';
DELETE FROM public.permissions WHERE key = 'notices.read';

-- ═══ 5. Deterministic verification (the end-state contract) ═════════════════

DO $$
BEGIN
  -- The retired objects are GONE.
  IF EXISTS (SELECT 1 FROM pg_proc p
              JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public' AND p.proname = 'notices_feed') THEN
    RAISE EXCEPTION '0069 verification failed: public.notices_feed() still exists';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public'
                AND tablename = 'message_jobs'
                AND policyname = 'message_jobs_app_read') THEN
    RAISE EXCEPTION '0069 verification failed: message_jobs_app_read policy still exists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.permissions WHERE key = 'notices.read') THEN
    RAISE EXCEPTION '0069 verification failed: notices.read permission still exists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.role_permissions WHERE permission_key = 'notices.read') THEN
    RAISE EXCEPTION '0069 verification failed: notices.read role grants still exist';
  END IF;

  -- The canonical Alerts permissions are INTACT.
  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE key = 'alerts.read') THEN
    RAISE EXCEPTION '0069 verification failed: alerts.read permission missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE key = 'alerts.security.read') THEN
    RAISE EXCEPTION '0069 verification failed: alerts.security.read permission missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.role_permissions rp
                  JOIN public.roles r ON r.key = rp.role_key
                 WHERE rp.permission_key IN ('alerts.read','alerts.security.read')
                   AND rp.role_key = 'owner') THEN
    RAISE EXCEPTION '0069 verification failed: owner alerts grants missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.role_permissions
                  WHERE permission_key = 'alerts.read' AND role_key = 'user') THEN
    RAISE EXCEPTION '0069 verification failed: user alerts.read grant missing';
  END IF;

  -- The Alerts tables and their RLS posture are INTACT.
  IF NOT EXISTS (SELECT 1 FROM pg_tables
                  WHERE schemaname = 'public' AND tablename = 'alerts'
                    AND rowsecurity) THEN
    RAISE EXCEPTION '0069 verification failed: public.alerts missing or RLS disabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables
                  WHERE schemaname = 'public' AND tablename = 'alert_user_states'
                    AND rowsecurity) THEN
    RAISE EXCEPTION '0069 verification failed: alert_user_states missing or RLS disabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_tables
                  WHERE schemaname = 'public' AND tablename = 'alert_email_deliveries'
                    AND rowsecurity) THEN
    RAISE EXCEPTION '0069 verification failed: alert_email_deliveries missing or RLS disabled';
  END IF;

  -- The messaging runtime trust boundary is INTACT.
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public'
                    AND tablename = 'message_jobs'
                    AND policyname = 'message_jobs_app_all') THEN
    RAISE EXCEPTION '0069 verification failed: message_jobs_app_all runtime policy missing';
  END IF;
END
$$;
