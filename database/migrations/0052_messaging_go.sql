-- ─────────────────────────────────────────────────────────────────────────────
-- 0052 — Messaging runtime access for the Go server (M13).
--
-- Grants the fusion_app runtime role the messaging surface the Go messaging
-- runtime operates on, mirroring the reference runtime's fusion_executor
-- boundary (migration 0035): DML on the messaging tables, EXECUTE on the
-- messaging DB primitives (the KEEP-classified RPCs the Go runtime calls
-- identically), and read access to the business tables the compositions
-- load. RLS stays enforced for every other role; the fusion_app policies
-- below are the Go-runtime trust boundary exactly like sales_app_read
-- (0043) is for the sales domain — authorization for the HTTP surface is
-- enforced in the Go layer, not the database.
--
-- Permissions model (mirroring the reference route authorization):
--   RequireAppAccess (owner or user)  → messages.read, messages.send
--   owner-only                       → messages.manage
--
-- message_jobs reads by fusion_app were first granted by 0051
-- (notices.read-gated); the broader runtime policy below supersedes it for
-- the runtime path (OR-permissive policies). The 0051 policy remains for
-- defense-in-depth on the notices path.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('messages.read',   'Read the messaging overview and the template registry'),
  ('messages.send',   'Create manual message intents, configure reminders, and cancel pending jobs'),
  ('messages.manage', 'Manage messaging settings, retries, template sync/provisioning, payment details, and the Meta integration');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('messages.read', 'messages.send', 'messages.manage');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('messages.read', 'messages.send');

-- ═══ 2. fusion_app privileges on the messaging tables ════════════════════════

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.message_jobs,
  public.message_deliveries,
  public.message_webhook_events,
  public.message_templates,
  public.message_settings,
  public.message_integration,
  public.reminder_settings
TO fusion_app;

-- ═══ 3. fusion_app RLS policies (the Go runtime trust boundary) ═════════════

CREATE POLICY message_jobs_app_all ON public.message_jobs
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY message_deliveries_app_all ON public.message_deliveries
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY message_webhook_events_app_all ON public.message_webhook_events
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY message_templates_app_all ON public.message_templates
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY message_settings_app_all ON public.message_settings
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY message_integration_app_all ON public.message_integration
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY reminder_settings_app_all ON public.reminder_settings
  FOR ALL TO fusion_app USING (true) WITH CHECK (true);

-- ═══ 4. EXECUTE on the messaging DB primitives ═══════════════════════════════

GRANT EXECUTE ON FUNCTION
  public.claim_due_message_jobs(text,int,int,uuid),
  public.recover_expired_message_jobs(),
  public.complete_message_job(uuid,text,text,text,text),
  public.retry_message_job(uuid),
  public.cancel_message_job(uuid),
  public.advance_message_delivery(uuid,text,timestamptz,text,jsonb),
  public.upsert_reminder_config(uuid,boolean,int,int),
  public.trigger_reminder_now(uuid),
  public.poke_message_job(uuid,text),
  public.messages_overview()
TO fusion_app;
