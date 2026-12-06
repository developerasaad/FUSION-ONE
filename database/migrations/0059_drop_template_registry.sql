-- 0059 — Drop the runtime WhatsApp template registry
-- (FUSION ONE precision refactor, Phase 6 — mandate §37)
--
-- Meta is the authority for Meta template existence/approval. The
-- application's template CONTRACT lives in the source-controlled canonical
-- manifest (server/internal/domain/messages/templates.json — embedded by
-- the Go runtime, read by the operator TypeScript tool
-- tools/whatsapp-templates). The runtime no longer reads or writes any
-- local template-approval mirror: sends submit with the manifest's
-- configured template and Meta's response is classified into the stable
-- product error taxonomy (terminal template_configuration failures).
--
-- Removed with this migration (objects created by 0028/0035/0052):
--   * public.message_templates (table + PK/CHECK constraints)
--   * idx_message_templates_status (0028)
--   * RLS policies message_templates_read (0028) and
--     message_templates_app_all (0052) — table-scoped, dropped with the
--     table, listed explicitly for the record
--   * column grants to fusion_executor (0035) / fusion_app (0052) —
--     dropped with the table
--   * supabase_realtime publication membership (0035) — the table's
--     realtime triggers were already removed by 0057
--
-- All runtime callers are gone (Go routes /sync /provision /templates,
-- the boot-time registry ensure, the send-time approval gate, the
-- overview template counters, and the frontend Template Management UI);
-- the full Go + frontend suites verify no dependency remains.

-- ═══ 1. Publication membership (guarded — DROP TABLE alone would also
--         remove it, but the explicit guarded form documents the intent
--         and stays deterministic on re-runs) ═══════════════════════════

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime'
                AND schemaname = 'public'
                AND tablename = 'message_templates') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.message_templates;
  END IF;
END
$$;

-- ═══ 2. RLS policies (table-scoped; explicit for the record) ════════════════

DROP POLICY IF EXISTS message_templates_read ON public.message_templates;
DROP POLICY IF EXISTS message_templates_app_all ON public.message_templates;

-- ═══ 3. The registry table (index + constraints + grants go with it) ════════

DROP TABLE IF EXISTS public.message_templates;

-- ═══ 4. Deterministic verification ══════════════════════════════════════════

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables
              WHERE table_schema = 'public' AND table_name = 'message_templates') THEN
    RAISE EXCEPTION '0059 verification failed: public.message_templates still exists';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime'
                AND schemaname = 'public'
                AND tablename = 'message_templates') THEN
    RAISE EXCEPTION '0059 verification failed: message_templates still in supabase_realtime';
  END IF;
END
$$;
