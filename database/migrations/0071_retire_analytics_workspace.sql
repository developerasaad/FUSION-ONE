-- ─────────────────────────────────────────────────────────────────────────────
-- 0071 — Retire public.analytics_workspace (REARCH-3)
--
-- The generic workspace fold has no runtime consumer left: the dashboard,
-- the five analytics tabs and the four paginated registers read through
-- purpose-built real-time SQL (server/internal/domain/analytics/queries.go),
-- and every report export reads the authoritative tables directly or
-- reuses the analytics aggregate query layer (server/internal/domain/
-- reports/queries.go + analytics/exports.go). This migration drops the
-- obsolete function; migration 0058 (which created it) remains immutable
-- history.
--
-- public.financial_year_closing_snapshot is KEPT: it is the compact
-- frozen-position read of the FY closing record (a lifecycle record, not
-- an analytics workspace) and remains the closed-year position source.
--
-- Forward-only. No data changes. RLS unaffected (the function was
-- SECURITY INVOKER; reads ran as the caller under the same policies as
-- today's direct queries).
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

DROP FUNCTION IF EXISTS public.analytics_workspace(uuid);

-- The grants travel with the function object (dropped with it); nothing
-- else referenced it. Verified by the final static sweep (no runtime
-- `analytics_workspace` dependency anywhere outside historical
-- migrations 0058 and this file).
