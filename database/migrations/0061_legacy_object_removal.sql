-- 0061 — Remove verified-obsolete legacy database objects
-- (FUSION ONE verified legacy cleanup)
--
-- A full reachability audit of every application-owned object (tables,
-- functions, triggers, policies, roles, grants, indexes, publications,
-- buckets) classified each as ACTIVE / REQUIRED INVARIANT / PLATFORM-OWNED
-- / LEGACY-UNUSED. Only the two LEGACY/UNUSED classes below are removed;
-- everything else (RLS, grants, queue semantics, FY guards, payment
-- invariants, the platform-owned supabase_realtime_messages_publication —
-- which contains only Supabase Realtime's own realtime.messages_* internal
-- tables — and the dashboard_user platform role) is untouched.
--
-- Removed with this migration:
--
--   1. The `fusionone_app` role. Proof of obsolescence: ZERO table and
--      ZERO routine grants in public; no reference in any migration, the
--      Go server, server/.env or database/tools/.env (the runtime role is
--      `fusion_app`, created by 0040); no live connection in
--      pg_stat_activity; its only pg_stat_statements history targets the
--      `appauth` schema (a pre-reset prototype's functions) which no
--      longer exists. Its single membership (postgres ∈ fusionone_app,
--      the 0040-style grant pattern) is revoked first.
--
--   2. The three messaging tables' membership in the `supabase_realtime`
--      publication (added by 0035 for the browser-era Supabase Realtime
--      subscriptions). The entire browser realtime chain is gone: 0053
--      moved to transactional LISTEN/NOTIFY behind /api/realtime, 0057
--      removed that WebSocket and its triggers (HTTP + per-operation SSE
--      are the only browser/server transports), and realtime.subscription
--      has zero rows. The Go runtime's LISTEN wake-up uses
--      private.notify_message_job_ready (a NOTIFY channel — publication
--      independent). Precedent: 0059 dropped message_templates from this
--      publication for exactly this reason.
--
-- Also retired with this cleanup (operational, Storage API — SQL writes
-- to storage.buckets are blocked by the platform's guard trigger):
--
--   * the EMPTY `documents` storage bucket (created by 0004's
--     browser-storage era; zero objects; referenced by no current code —
--     the Go server uses party-documents / payment-qr / store_assets).
--
-- Untouched by design (audited, conservative): no index is dropped (all
-- serve constraints, queue semantics, search or closing workloads); no
-- historical migration is modified; platform objects (auth, storage
-- service schema, realtime schema, extensions, supabase-managed roles)
-- are left alone.

-- ═══ 1. Publication membership (guarded, deterministic on re-runs) ═════════

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime'
                AND schemaname = 'public'
                AND tablename = 'message_jobs') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.message_jobs;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime'
                AND schemaname = 'public'
                AND tablename = 'message_deliveries') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.message_deliveries;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime'
                AND schemaname = 'public'
                AND tablename = 'message_integration') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.message_integration;
  END IF;
END
$$;

-- ═══ 2. The legacy prototype role ═══════════════════════════════════════════

-- Revoke the 0040-style bootstrap membership first (DROP ROLE refuses
-- while memberships reference the role).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusionone_app') THEN
    EXECUTE 'REVOKE fusionone_app FROM postgres';
  END IF;
END
$$;

DROP ROLE IF EXISTS fusionone_app;

-- ═══ 3. Deterministic verification ══════════════════════════════════════════

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusionone_app') THEN
    RAISE EXCEPTION '0061 verification failed: role fusionone_app still exists';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime'
                AND schemaname = 'public') THEN
    RAISE EXCEPTION '0061 verification failed: public tables still in supabase_realtime';
  END IF;
  -- The runtime role and the maintenance escape (0040/0060) stay intact.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusion_app') THEN
    RAISE EXCEPTION '0061 verification failed: runtime role fusion_app missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusionone_maintenance') THEN
    RAISE EXCEPTION '0061 verification failed: maintenance role fusionone_maintenance missing';
  END IF;
  -- The platform's own realtime publication (realtime.messages_* internal
  -- tables) must be untouched.
  IF EXISTS (SELECT 1 FROM pg_publication
              WHERE pubname = 'supabase_realtime_messages_publication'
                AND pubowner::regrole::text <> 'supabase_admin') THEN
    RAISE EXCEPTION '0061 verification failed: platform publication ownership changed';
  END IF;
END
$$;
