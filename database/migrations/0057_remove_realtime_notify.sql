-- 0057 — Remove the browser realtime NOTIFY machinery
-- (FUSION ONE performance/communication refactor, R1)
--
-- The general /api/realtime WebSocket is removed: HTTP + per-operation
-- SSE are the only browser/server communication mechanisms. The four
-- triggers and the notify_realtime_event function below existed solely
-- to feed that WebSocket's fan-out (migration 0053); no other consumer
-- remains. The durable tables stay the source of truth — the messaging
-- surfaces read them directly, and asynchronous job feedback observes
-- the durable job state (no global change stream).
--
-- Untouched: private.notify_message_job_ready (0035) — the internal
-- dispatcher wake-up for due message jobs, still consumed by the Go
-- runtime's LISTEN when SEND is configured.

-- ═══ 1. The four table triggers ═════════════════════════════════════════════

DROP TRIGGER IF EXISTS trg_realtime_message_jobs ON public.message_jobs;
DROP TRIGGER IF EXISTS trg_realtime_message_deliveries ON public.message_deliveries;
DROP TRIGGER IF EXISTS trg_realtime_message_templates ON public.message_templates;
DROP TRIGGER IF EXISTS trg_realtime_message_integration ON public.message_integration;

-- ═══ 2. The payload builder ═════════════════════════════════════════════════

DROP FUNCTION IF EXISTS private.notify_realtime_event();
