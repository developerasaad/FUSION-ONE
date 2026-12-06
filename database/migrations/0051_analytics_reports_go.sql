-- ─────────────────────────────────────────────────────────────────────────────
-- 0051 — Analytics + notices + reports domains for the Go server (M12).
--
-- The analytics cluster is read-only: the metric endpoints (/api/analytics/*),
-- the dashboard endpoint (/api/dashboard), the notices endpoint (/api/notices)
-- and the Excel report exports (/api/reports/{id}/export) fold the business
-- tables through the same queries the browser fold uses — no writes, no new
-- tables, no new serialization primitives.
--
-- Permissions model: the reference product gates the analytics routes behind
-- RequireAppAccess only — any authenticated app user (owner or staff) reaches
-- every tab, every notice and every export; data scoping relies on read
-- access. The Go permissions mirror that: analytics.read, notices.read and
-- reports.read go to owner AND user.
--
-- Grants: the fold reads are covered by 0043's business-table SELECT grants
-- and 0042's store/FY/closing/account grants, except the notices detector's
-- failed/ambiguous message-job scan, which is the first fusion_app read of
-- message_jobs (the messaging runtime itself is M13; the Bun runtime only
-- writes through DB-native paths). This migration adds the SELECT grant and
-- an app_read policy for message_jobs.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('analytics.read', 'Read analytics metrics, the dashboard, and outstanding/closing positions'),
  ('notices.read',   'Read the operational notice feed'),
  ('reports.read',   'Export the Excel report catalogue');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('analytics.read', 'notices.read', 'reports.read');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('analytics.read', 'notices.read', 'reports.read');

-- ═══ 2. fusion_app read access to message_jobs ══════════════════════════════

GRANT SELECT ON TABLE public.message_jobs TO fusion_app;

CREATE POLICY message_jobs_app_read ON public.message_jobs
  FOR SELECT TO fusion_app
  USING (private.has_app_permission('notices.read'));
