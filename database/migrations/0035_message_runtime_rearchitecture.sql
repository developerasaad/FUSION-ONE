-- ============================================================
-- FUSIONONE — 0035 Message runtime rearchitecture (dispatch + LISTEN + leases)
-- ============================================================
-- Database-side support for the production runtime rearchitecture:
--
--   1. FIX: private.create_auto_invoice_job EXECUTE grant gap (auto-send
--      for sale/purchase/proforma failed with `permission denied` inside
--      the SECURITY INVOKER business RPCs when auto-send was enabled).
--   2. Webhook events get a REAL processing lease (claimed_by/claimed_at/
--      claim_expires_at) replacing the soft received_at-based stale
--      heuristic; claim-expiry recovery identifies genuinely expired
--      claims.
--   3. Transactional job-ready notification: every message_jobs row that
--      BECOMES due-now-ready emits pg_notify('message_job_ready', …) so a
--      LISTENing backend dispatches the EXACT job immediately. Jobs born
--      inside browser-invoked business RPCs (create_auto_invoice_job /
--      create_auto_receipt_job) wake the backend with NO frontend help.
--   4. Plain FK/reference indexes for message_jobs (frontend per-ref
--      reads + ON DELETE CASCADE behavior) — previously only the partial
--      idempotency uniques covered active rows.
--   5. Stale awaiting-delivery reconciliation support (conservative
--      ambiguous transition is executed by the backend recovery loop).
--   6. Retention support: processed webhook events + expired payment
--      sessions get bounded cleanup.
--   7. A deliberately restricted executor database role (BYPASSRLS, like
--      service_role, but granted only the messaging runtime's minimal
--      table/function set). The operator sets its password and points
--      MESSAGE_DB_URL at it; the TEST/sandbox default is the postgres
--      admin connection.
--   8. Supabase Realtime publication for the SELECT-safe messaging tables
--      so the frontend can replace its SSE dependency with selective
--      postgres_changes invalidation.
--
-- No message/delivery state model changes. All existing RPC semantics are
-- untouched.

-- ─── 1. Auto-invoice privilege defect fix ───────────────────────────────────
-- 0028:1181 revoked EXECUTE from PUBLIC, anon, authenticated and never
-- re-granted it (contrast create_auto_receipt_job at 0028:1193). The
-- create_sale/create_purchase/create_proforma RPCs are SECURITY INVOKER, so
-- the inner PERFORM executes with the caller's privileges: auto-send-on-
-- create aborted every such transaction with `permission denied` while
-- enabled. Grant mirrors the receipt bridge exactly.
GRANT EXECUTE ON FUNCTION private.create_auto_invoice_job(text,uuid) TO authenticated;

-- ─── 2. Webhook-event processing lease ──────────────────────────────────────
ALTER TABLE public.message_webhook_events
  ADD COLUMN claimed_by TEXT,
  ADD COLUMN claimed_at TIMESTAMPTZ,
  ADD COLUMN claim_expires_at TIMESTAMPTZ;

COMMENT ON COLUMN public.message_webhook_events.claimed_by IS
  'Worker id that claimed this event for processing (lease owner).';
COMMENT ON COLUMN public.message_webhook_events.claim_expires_at IS
  'Lease expiry: a processing claim older than this is recoverable by any instance.';

CREATE INDEX idx_message_webhook_events_claim_expiry
  ON public.message_webhook_events (claim_expires_at)
  WHERE status = 'processing';

-- ─── 3. Transactional job-ready notification ────────────────────────────────
-- Fires ONLY when a row becomes claimable due-now:
--   * INSERT with status='pending' AND run_at <= now()  (manual/auto/
--     system due-now creates, incl. browser-RPC-born auto jobs);
--   * transition INTO pending with run_at <= now()       (owner retry);
--   * run_at pulled forward onto an already-pending row  (poke/reuse).
-- Future-dated rows (reminder chains, retry backoff) stay silent — the
-- backend recovery loop discovers them when they become due.
CREATE OR REPLACE FUNCTION private.notify_message_job_ready()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status = 'pending' AND NEW.run_at <= now() AND (
       TG_OP = 'INSERT'
       OR OLD.status IS DISTINCT FROM 'pending'
       OR OLD.run_at > NEW.run_at
     ) THEN
    PERFORM pg_catalog.pg_notify(
      'message_job_ready',
      pg_catalog.json_build_object('id', NEW.id, 'jobType', NEW.job_type)::text
    );
  END IF;
  RETURN NULL;  -- AFTER trigger: no row rewrite
END;
$$;

COMMENT ON FUNCTION private.notify_message_job_ready() IS
  'Emits pg_notify(message_job_ready, {id, jobType}) when a message_jobs row becomes due-now pending — the transactional backend wake-up signal (durable rows remain the source of truth).';

DROP TRIGGER IF EXISTS trg_message_job_ready ON public.message_jobs;
CREATE TRIGGER trg_message_job_ready
  AFTER INSERT OR UPDATE OF status, run_at ON public.message_jobs
  FOR EACH ROW EXECUTE FUNCTION private.notify_message_job_ready();

-- ─── 4. message_jobs reference indexes (real query/cascade patterns) ────────
-- Frontend per-ref reads (useMessageJobsForRef, notices) and FK cascade
-- deletes scan by these columns today with no index (0028 dropped the
-- 0006/0009 per-object indexes and only recreated the partial uniques).
CREATE INDEX idx_message_jobs_sale ON public.message_jobs (sale_id)
  WHERE sale_id IS NOT NULL;
CREATE INDEX idx_message_jobs_purchase ON public.message_jobs (purchase_id)
  WHERE purchase_id IS NOT NULL;
CREATE INDEX idx_message_jobs_proforma ON public.message_jobs (proforma_id)
  WHERE proforma_id IS NOT NULL;
CREATE INDEX idx_message_jobs_payment_in ON public.message_jobs (payment_in_id)
  WHERE payment_in_id IS NOT NULL;
CREATE INDEX idx_message_jobs_payment_out ON public.message_jobs (payment_out_id)
  WHERE payment_out_id IS NOT NULL;
CREATE INDEX idx_message_jobs_payment_offer ON public.message_jobs (payment_offer_id)
  WHERE payment_offer_id IS NOT NULL;

-- ─── 5. Stale awaiting-delivery reconciliation support ──────────────────────
-- Jobs awaiting webhook evidence forever (misconfigured webhook) become
-- `ambiguous / needs operator attention` after a conservative age; a
-- legitimate later delivered/read callback still heals them through the
-- monotonic reducer. The UPDATE itself runs in the backend recovery loop.
CREATE INDEX idx_message_jobs_awaiting_since
  ON public.message_jobs (submitted_at)
  WHERE status = 'awaiting_delivery';

-- ─── 6. Retention support ────────────────────────────────────────────────────
CREATE INDEX idx_message_webhook_events_processed
  ON public.message_webhook_events (processed_at)
  WHERE status = 'processed';
CREATE INDEX idx_message_webhook_events_failed
  ON public.message_webhook_events (processed_at)
  WHERE status = 'failed';
CREATE INDEX idx_payment_sessions_expires
  ON public.payment_sessions (expires_at);

-- ─── 7. Restricted executor role ─────────────────────────────────────────────
-- The trusted Message Runtime's direct-PostgreSQL boundary. BYPASSRLS is
-- required (offers/sessions/inbox have deny-all policies by design); the
-- grant set is the smallest the runtime needs. Set a password before use:
--   ALTER ROLE fusion_executor PASSWORD '…';
-- then point MESSAGE_DB_URL at this role's connection string.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusion_executor') THEN
    CREATE ROLE fusion_executor LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO fusion_executor;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.message_jobs,
  public.message_deliveries,
  public.message_webhook_events,
  public.message_templates,
  public.message_settings,
  public.message_integration,
  public.payment_methods,
  public.payment_offers,
  public.payment_sessions,
  public.reminder_settings
TO fusion_executor;

GRANT SELECT ON TABLE
  public.sales,
  public.purchases,
  public.proforma_invoices,
  public.sale_items,
  public.purchase_items,
  public.proforma_invoice_items,
  public.trade_ins,
  public.proforma_trade_ins,
  public.payments_in,
  public.payments_out,
  public.parties,
  public.store,
  public.payment_modes,
  public.bank_accounts,
  public.inventory_items
TO fusion_executor;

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
  public.record_webhook_event(text,text,text,text,text,jsonb),
  public.touch_payment_session(text,uuid),
  public.messages_overview()
TO fusion_executor;

-- The private-schema notification trigger executes as its owner when the
-- executor writes message_jobs — no private-schema USAGE is needed.

-- ─── 8. Realtime publication (selective frontend live invalidation) ─────────
-- Only SELECT-safe tables (all four carry the authenticated
-- can_access_app SELECT policy; offers/sessions/inbox stay OUT — the
-- frontend must never observe executor-private state).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realstate') THEN
    NULL;  -- typo guard: never touch an unknown publication
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'message_jobs') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.message_jobs;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'message_deliveries') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.message_deliveries;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'message_templates') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.message_templates;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'message_integration') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.message_integration;
    END IF;
  END IF;
END
$$;

-- PostgREST schema cache reload (RPC moves are not present here, but the
-- new webhook columns/trigger benefit from a refreshed cache):
NOTIFY pgrst, 'reload schema';
