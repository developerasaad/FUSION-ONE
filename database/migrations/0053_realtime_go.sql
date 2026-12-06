-- ─────────────────────────────────────────────────────────────────────────────
-- 0053 — Realtime semantic events for the Go server (M14).
--
-- The frontend's live messaging updates (reference live.ts) consumed
-- Supabase Realtime postgres_changes over the four RLS-safe messaging
-- tables (migration 0035's publication): message_jobs, message_deliveries,
-- message_templates, message_integration. The Go reimplementation serves
-- the SAME semantic stream over ONE authenticated WebSocket at
-- /api/realtime, fed by transactional LISTEN/NOTIFY on the same triggers
-- discipline the job-ready wake-up uses (0035 §3).
--
-- Event contract (minimal semantic payloads — the frontend invalidates
-- caches and refetches through the normal API; it never rebuilds state
-- from payloads):
--   * message_jobs         → { id, status, triggerSource, jobType,
--                             lastErrorCode }  (automatic-failure toasts +
--                             job/overview/jobs-ref/notices invalidations)
--   * message_deliveries   → { jobId }          (same invalidation set)
--   * message_templates    → { id }             (templates + overview)
--   * message_integration  → { }                (overview telemetry)
--   * op ∈ insert|update|delete; DELETE rows carry the OLD values.
--
-- Only the four SELECT-safe tables notify. Executor-private state
-- (webhook inbox, payment offers/sessions) stays invisible, exactly like
-- the reference publication's deliberate exclusions.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. The semantic-event trigger function ══════════════════════════════════

CREATE OR REPLACE FUNCTION private.notify_realtime_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_row record;
  v_payload jsonb;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  v_payload := jsonb_build_object('table', TG_TABLE_NAME, 'op', lower(TG_OP));
  IF TG_TABLE_NAME = 'message_jobs' THEN
    v_payload := v_payload || jsonb_build_object('row', jsonb_build_object(
      'id', v_row.id,
      'status', v_row.status,
      'triggerSource', v_row.trigger_source,
      'jobType', v_row.job_type,
      'lastErrorCode', v_row.last_error_code
    ));
  ELSIF TG_TABLE_NAME = 'message_deliveries' THEN
    v_payload := v_payload || jsonb_build_object('row', jsonb_build_object(
      'jobId', v_row.job_id
    ));
  ELSIF TG_TABLE_NAME = 'message_templates' THEN
    v_payload := v_payload || jsonb_build_object('row', jsonb_build_object(
      'id', v_row.logical_key
    ));
  ELSE  -- message_integration (singleton telemetry — the event IS the signal)
    v_payload := v_payload || jsonb_build_object('row', jsonb_build_object());
  END IF;
  PERFORM pg_catalog.pg_notify('fusionone_realtime', v_payload::text);
  RETURN NULL;  -- AFTER trigger: no row rewrite
END;
$$;

COMMENT ON FUNCTION private.notify_realtime_event() IS
  'Emits pg_notify(fusionone_realtime, {table, op, row}) on every change to the four SELECT-safe messaging tables — the semantic event stream the authenticated /api/realtime WebSocket fans out to app clients (minimal row fields; DELETE carries OLD values; durable tables remain the source of truth).';

-- ═══ 2. The four table triggers ═════════════════════════════════════════════

DROP TRIGGER IF EXISTS trg_realtime_message_jobs ON public.message_jobs;
CREATE TRIGGER trg_realtime_message_jobs
  AFTER INSERT OR UPDATE OR DELETE ON public.message_jobs
  FOR EACH ROW EXECUTE FUNCTION private.notify_realtime_event();

DROP TRIGGER IF EXISTS trg_realtime_message_deliveries ON public.message_deliveries;
CREATE TRIGGER trg_realtime_message_deliveries
  AFTER INSERT OR UPDATE OR DELETE ON public.message_deliveries
  FOR EACH ROW EXECUTE FUNCTION private.notify_realtime_event();

DROP TRIGGER IF EXISTS trg_realtime_message_templates ON public.message_templates;
CREATE TRIGGER trg_realtime_message_templates
  AFTER INSERT OR UPDATE OR DELETE ON public.message_templates
  FOR EACH ROW EXECUTE FUNCTION private.notify_realtime_event();

DROP TRIGGER IF EXISTS trg_realtime_message_integration ON public.message_integration;
CREATE TRIGGER trg_realtime_message_integration
  AFTER INSERT OR UPDATE OR DELETE ON public.message_integration
  FOR EACH ROW EXECUTE FUNCTION private.notify_realtime_event();

-- ═══ 3. Execution grants for the runtime roles ══════════════════════════════
-- PUBLIC retains the default EXECUTE (like notify_message_job_ready); the
-- explicit grants below document the Go runtime (fusion_app) and the
-- reference executor boundary (fusion_executor) that write these tables.

GRANT EXECUTE ON FUNCTION private.notify_realtime_event() TO fusion_app;
GRANT EXECUTE ON FUNCTION private.notify_realtime_event() TO fusion_executor;
