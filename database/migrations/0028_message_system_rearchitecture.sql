-- ============================================================
-- FUSIONONE — 0028 Message system rearchitecture (Meta Cloud API)
-- ============================================================
-- The complete messaging-schema rebuild for the Meta Cloud API
-- migration (Baileys removal). The development database is a TEST
-- database: backward compatibility with legacy messaging data is
-- NOT required (clean slate for messaging only — all business data
-- is preserved).
--
-- New model:
--   message_jobs           — durable orchestration jobs (rebuilt; new state
--                            model incl. awaiting_delivery + ambiguous)
--   message_deliveries     — provider delivery attempts (NEW; wamid tracking)
--   message_templates      — Meta template registry (NEW)
--   message_webhook_events — normalized durable webhook inbox (NEW)
--   message_settings       — clean automation settings (replaces the
--                            whatsapp_settings template columns)
--   message_integration    — safe non-secret integration metadata (NEW)
--   payment_methods        — UPI QR / UPI ID / Bank Account (NEW)
--   payment_offers         — per-invoice Pay Now offers (NEW)
--   payment_sessions       — one active payment session per sender (NEW)
--   reminder_settings      — KEPT (invoice-level reminder model is correct)
--
-- Removed:
--   whatsapp_settings      — free-form caption templates are replaced by
--                            Meta-approved templates; auto-send flags move
--                            to message_settings.
--   legacy message_jobs    — old state model (pending/processing/succeeded/
--                            failed/cancelled) replaced.
--
-- RPCs rebuilt: claim_due_message_jobs, recover_expired_message_jobs,
-- complete_message_job, upsert_reminder_config, trigger_reminder_now,
-- messages_overview, private.create_auto_receipt_job (+ new
-- private.create_auto_invoice_job, public.advance_message_delivery,
-- private.record_webhook_event, private.touch_payment_session).
-- create_sale / create_purchase / create_proforma gain transactional
-- auto-send intent creation (private.create_auto_invoice_job).

-- ─── 1. Clean message settings (replaces whatsapp_settings) ────────────────

CREATE TABLE public.message_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auto_send_sale BOOLEAN NOT NULL DEFAULT false,
  auto_send_purchase BOOLEAN NOT NULL DEFAULT false,
  auto_send_proforma BOOLEAN NOT NULL DEFAULT false,
  auto_send_receipt_in BOOLEAN NOT NULL DEFAULT false,
  auto_send_receipt_out BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  singleton SMALLINT NOT NULL DEFAULT 1
    CONSTRAINT message_settings_singleton_key CHECK (singleton = 1)
);
CREATE UNIQUE INDEX message_settings_singleton ON public.message_settings (singleton);

COMMENT ON TABLE public.message_settings IS
  'Store-level message automation settings (singleton). The five auto-send switches are real business configuration; message content lives in Meta-approved templates (message_templates), never here.';

-- Preserve the owner's current automation choices across the cutover.
INSERT INTO public.message_settings (
  auto_send_sale, auto_send_purchase, auto_send_proforma,
  auto_send_receipt_in, auto_send_receipt_out
)
SELECT
  COALESCE(w.auto_send_sale, false),
  COALESCE(w.auto_send_purchase, false),
  COALESCE(w.auto_send_proforma, false),
  COALESCE(w.auto_send_receipt_in, false),
  COALESCE(w.auto_send_receipt_out, false)
FROM public.whatsapp_settings w
LIMIT 1;

INSERT INTO public.message_settings (auto_send_sale) VALUES (false)
ON CONFLICT DO NOTHING;

DROP TABLE public.whatsapp_settings;

-- ─── 2. The durable message job table (rebuilt) ────────────────────────────

-- The old claim RPC RETURNS SETOF message_jobs — a hard dependency on the
-- old composite type; it must go before the table itself. (All other old
-- RPCs return scalars/jsonb and are replaced further below.)
DROP FUNCTION IF EXISTS public.claim_due_message_jobs(text, int, int, uuid);

DROP TABLE IF EXISTS public.message_jobs;

CREATE TABLE public.message_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL CHECK (job_type IN (
    'invoice_send', 'reminder', 'receipt', 'statement', 'payment_response'
  )),
  -- How the intent was born: manual (user action), automatic (business
  -- transaction auto-send), system (payment interaction / internal).
  trigger_source TEXT NOT NULL DEFAULT 'automatic'
    CHECK (trigger_source IN ('manual', 'automatic', 'system')),
  -- Typed business-object reference (exactly one shape per job_type —
  -- enforced by message_jobs_ref_shape). Jobs NEVER copy business payload;
  -- execution loads CURRENT authoritative data by these keys.
  sale_id UUID REFERENCES public.sales(id) ON DELETE CASCADE,
  purchase_id UUID REFERENCES public.purchases(id) ON DELETE CASCADE,
  proforma_id UUID REFERENCES public.proforma_invoices(id) ON DELETE CASCADE,
  payment_in_id UUID REFERENCES public.payments_in(id) ON DELETE CASCADE,
  payment_out_id UUID REFERENCES public.payments_out(id) ON DELETE CASCADE,
  payment_offer_id UUID, -- FK to payment_offers added below (cycle-safe)
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'processing', 'awaiting_delivery', 'succeeded',
    'failed', 'cancelled', 'ambiguous'
  )),
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INT NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  claimed_by TEXT,
  claimed_at TIMESTAMPTZ,
  claim_expires_at TIMESTAMPTZ,
  last_error_category TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT message_jobs_ref_shape CHECK (
    (
      job_type = 'invoice_send'
      AND (sale_id IS NOT NULL)::int + (purchase_id IS NOT NULL)::int
        + (proforma_id IS NOT NULL)::int + (payment_in_id IS NOT NULL)::int
        + (payment_out_id IS NOT NULL)::int + (payment_offer_id IS NOT NULL)::int = 1
    )
    OR (job_type = 'reminder' AND sale_id IS NOT NULL
        AND (purchase_id IS NULL) AND (proforma_id IS NULL)
        AND (payment_in_id IS NULL) AND (payment_out_id IS NULL)
        AND (payment_offer_id IS NULL))
    OR (job_type = 'receipt'
        AND (payment_in_id IS NOT NULL)::int + (payment_out_id IS NOT NULL)::int = 1
        AND sale_id IS NULL AND purchase_id IS NULL AND proforma_id IS NULL
        AND payment_offer_id IS NULL)
    OR (job_type = 'statement'
        AND (sale_id IS NOT NULL)::int + (purchase_id IS NOT NULL)::int = 1
        AND proforma_id IS NULL AND payment_in_id IS NULL AND payment_out_id IS NULL
        AND payment_offer_id IS NULL)
    OR (job_type = 'payment_response' AND payment_offer_id IS NOT NULL
        AND sale_id IS NULL AND purchase_id IS NULL AND proforma_id IS NULL
        AND payment_in_id IS NULL AND payment_out_id IS NULL)
  )
);

COMMENT ON TABLE public.message_jobs IS
  'Durable server-side message orchestration jobs (one pipeline for every WhatsApp send). System-owned state: written only by the backend (service role). Status model: pending → processing → awaiting_delivery → succeeded | failed | cancelled | ambiguous.';

COMMENT ON COLUMN public.message_jobs.status IS
  'pending = durable work exists; processing = a worker owns it; awaiting_delivery = Meta accepted /messages and returned a wamid (final customer delivery not yet known); succeeded = delivered-or-read evidence; failed = definite terminal failure / retry exhaustion; cancelled = business operation no longer applies; ambiguous = request may have crossed the Meta boundary but acceptance cannot be proven.';

-- Due-scan / claim-expiry working indexes.
CREATE INDEX idx_message_jobs_due ON public.message_jobs (run_at)
  WHERE status = 'pending';
CREATE INDEX idx_message_jobs_claim_expiry ON public.message_jobs (claim_expires_at)
  WHERE status = 'processing';
CREATE INDEX idx_message_jobs_status ON public.message_jobs (status);
CREATE INDEX idx_message_jobs_created ON public.message_jobs (created_at DESC);

-- Idempotency: ONE ACTIVE intent per business object + purpose. An active
-- intent is pending, processing, or awaiting delivery. A later intentional
-- resend (after a terminal state) legitimately creates a new job.
CREATE UNIQUE INDEX uq_message_jobs_invoice_send_sale
  ON public.message_jobs (sale_id)
  WHERE job_type = 'invoice_send' AND status IN ('pending', 'processing', 'awaiting_delivery');
CREATE UNIQUE INDEX uq_message_jobs_invoice_send_purchase
  ON public.message_jobs (purchase_id)
  WHERE job_type = 'invoice_send' AND status IN ('pending', 'processing', 'awaiting_delivery');
CREATE UNIQUE INDEX uq_message_jobs_invoice_send_proforma
  ON public.message_jobs (proforma_id)
  WHERE job_type = 'invoice_send' AND status IN ('pending', 'processing', 'awaiting_delivery');
CREATE UNIQUE INDEX uq_message_jobs_reminder_sale
  ON public.message_jobs (sale_id)
  WHERE job_type = 'reminder' AND status IN ('pending', 'processing', 'awaiting_delivery');
CREATE UNIQUE INDEX uq_message_jobs_receipt_in
  ON public.message_jobs (payment_in_id)
  WHERE job_type = 'receipt' AND status IN ('pending', 'processing', 'awaiting_delivery');
CREATE UNIQUE INDEX uq_message_jobs_receipt_out
  ON public.message_jobs (payment_out_id)
  WHERE job_type = 'receipt' AND status IN ('pending', 'processing', 'awaiting_delivery');
CREATE UNIQUE INDEX uq_message_jobs_statement_sale
  ON public.message_jobs (sale_id)
  WHERE job_type = 'statement' AND status IN ('pending', 'processing', 'awaiting_delivery');
CREATE UNIQUE INDEX uq_message_jobs_statement_purchase
  ON public.message_jobs (purchase_id)
  WHERE job_type = 'statement' AND status IN ('pending', 'processing', 'awaiting_delivery');

-- payment_response jobs are deliberately NOT unique per offer: each genuine
-- customer interaction (Pay Now click, method click, alias) legitimately
-- produces its own response; webhook-event dedupe prevents duplicates.

-- ─── 3. Provider delivery attempts ─────────────────────────────────────────

CREATE TABLE public.message_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.message_jobs(id) ON DELETE CASCADE,
  attempt_number INT NOT NULL CHECK (attempt_number >= 1),
  -- Unique local correlation identity, attached to the Meta request as
  -- biz_opaque_callback_data so status callbacks can resolve this attempt.
  local_correlation_id TEXT NOT NULL UNIQUE,
  -- Auditability snapshot of the recipient actually used (the job itself
  -- always resolves the CURRENT recipient at execution time).
  recipient TEXT NOT NULL,
  phone_number_id TEXT,
  logical_template_key TEXT,
  meta_template_name TEXT,
  meta_media_id TEXT,
  document_filename TEXT,
  wamid TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'preparing' CHECK (status IN (
    'preparing', 'submitting', 'accepted', 'sent', 'delivered', 'read',
    'failed', 'ambiguous'
  )),
  meta_error_code TEXT,
  meta_error_type TEXT,
  meta_error_message TEXT,
  submitted_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (job_id, attempt_number)
);

COMMENT ON TABLE public.message_deliveries IS
  'Provider delivery attempts (execution/job state and provider delivery state are different concepts). A job can have multiple attempts only when a new attempt is genuinely safe and justified; attempt history is preserved, never overwritten.';

CREATE INDEX idx_message_deliveries_job ON public.message_deliveries (job_id);
CREATE INDEX idx_message_deliveries_wamid ON public.message_deliveries (wamid)
  WHERE wamid IS NOT NULL;
CREATE INDEX idx_message_deliveries_status ON public.message_deliveries (status);
CREATE INDEX idx_message_deliveries_created ON public.message_deliveries (created_at DESC);

-- ─── 4. Meta template registry ─────────────────────────────────────────────

CREATE TABLE public.message_templates (
  logical_key TEXT PRIMARY KEY
    CHECK (logical_key IN (
      'sale_invoice', 'sale_invoice_payable', 'purchase_bill',
      'proforma_quotation', 'payment_received', 'payment_sent',
      'payment_reminder', 'payment_reminder_payable',
      'payment_statement_in', 'payment_statement_out'
    )),
  meta_template_id TEXT,
  meta_template_name TEXT,
  version INT NOT NULL DEFAULT 1,
  language TEXT NOT NULL DEFAULT 'en_US',
  requested_category TEXT NOT NULL DEFAULT 'UTILITY'
    CHECK (requested_category IN ('UTILITY', 'MARKETING', 'AUTHENTICATION')),
  actual_category TEXT,
  status TEXT NOT NULL DEFAULT 'missing' CHECK (status IN (
    'missing', 'pending', 'approved', 'rejected', 'paused', 'disabled'
  )),
  has_document_header BOOLEAN NOT NULL DEFAULT true,
  has_pay_button BOOLEAN NOT NULL DEFAULT false,
  desired_spec_hash TEXT NOT NULL DEFAULT '',
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.message_templates IS
  'Durable registry of the ten FUSIONONE logical templates. The code-defined template manifest is the DESIRED spec (desired_spec_hash); Meta is authoritative for remote status. DB text is never the desired specification.';

CREATE INDEX idx_message_templates_status ON public.message_templates (status);

-- ─── 5. Durable webhook event inbox ────────────────────────────────────────

CREATE TABLE public.message_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'status', 'inbound_button', 'inbound_interactive', 'inbound_text',
    'echo', 'account_update', 'coexistence', 'unhandled'
  )),
  phone_number_id TEXT,
  wamid TEXT,
  sender_wa_id TEXT,
  normalized_payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN (
    'received', 'processing', 'processed', 'skipped', 'failed'
  )),
  attempts INT NOT NULL DEFAULT 0,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  last_error TEXT
);

COMMENT ON TABLE public.message_webhook_events IS
  'Normalized durable webhook inbox. Only actionable normalized events are persisted (delivery status, payment actions, integration/coexistence state, dedupe/audit). Ordinary unrelated customer chat is acknowledged then discarded — this is not a chat archive.';

CREATE INDEX idx_message_webhook_events_status ON public.message_webhook_events (status);
CREATE INDEX idx_message_webhook_events_wamid ON public.message_webhook_events (wamid)
  WHERE wamid IS NOT NULL;
CREATE INDEX idx_message_webhook_events_received ON public.message_webhook_events (received_at DESC);

-- ─── 6. Payment methods (owner-configured) ─────────────────────────────────

CREATE TABLE public.payment_methods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  method_type TEXT NOT NULL UNIQUE CHECK (method_type IN ('upi_qr', 'upi_id', 'bank_account')),
  enabled BOOLEAN NOT NULL DEFAULT false,
  display_order INT NOT NULL DEFAULT 0 CHECK (display_order BETWEEN 0 AND 9),
  display_label TEXT NOT NULL DEFAULT '',
  -- UPI ID configuration
  upi_id TEXT,
  payee_name TEXT,
  -- UPI QR configuration (private static merchant QR image, base64)
  qr_image_base64 TEXT,
  qr_mime_type TEXT,
  -- Bank account configuration
  account_holder TEXT,
  bank_name TEXT,
  account_number TEXT,
  ifsc TEXT,
  branch TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A method may only be ENABLED when its full configuration is present:
  -- the DB itself enforces "enabled ⇒ complete".
  CONSTRAINT payment_methods_enabled_valid CHECK (
    NOT enabled
    OR (
      method_type = 'upi_qr'
      AND NULLIF(qr_image_base64, '') IS NOT NULL
      AND qr_mime_type IN ('image/png', 'image/jpeg')
    )
    OR (
      method_type = 'upi_id'
      AND NULLIF(upi_id, '') IS NOT NULL
      AND NULLIF(payee_name, '') IS NOT NULL
    )
    OR (
      method_type = 'bank_account'
      AND NULLIF(account_holder, '') IS NOT NULL
      AND NULLIF(bank_name, '') IS NOT NULL
      AND NULLIF(account_number, '') IS NOT NULL
      AND NULLIF(ifsc, '') IS NOT NULL
    )
  ),
  -- Fields must stay within the method's own shape (QR rows carry no bank
  -- data, etc.).
  CONSTRAINT payment_methods_shape CHECK (
    (method_type = 'upi_qr' AND account_holder IS NULL AND bank_name IS NULL
      AND account_number IS NULL AND ifsc IS NULL AND branch IS NULL
      AND upi_id IS NULL AND payee_name IS NULL)
    OR (method_type = 'upi_id' AND qr_image_base64 IS NULL AND qr_mime_type IS NULL
      AND account_holder IS NULL AND bank_name IS NULL AND account_number IS NULL
      AND ifsc IS NULL AND branch IS NULL)
    OR (method_type = 'bank_account' AND qr_image_base64 IS NULL AND qr_mime_type IS NULL
      AND upi_id IS NULL AND payee_name IS NULL)
  )
);

COMMENT ON TABLE public.payment_methods IS
  'Owner-configured payment methods offered through the Pay Now flow (static UPI QR / UPI ID / bank account). The QR image is a private asset (base64 in-row); it is never exposed through a public URL.';

INSERT INTO public.payment_methods (method_type, display_order, display_label) VALUES
  ('upi_qr', 0, 'UPI QR'),
  ('upi_id', 1, 'UPI ID'),
  ('bank_account', 2, 'Bank Account');

-- ─── 7. Payment offers (Pay Now) ───────────────────────────────────────────

CREATE TABLE public.payment_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SHA-256 digest of the random opaque token (the raw token never stored).
  token_digest TEXT NOT NULL UNIQUE,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  source_job_id UUID REFERENCES public.message_jobs(id) ON DELETE SET NULL,
  source_delivery_id UUID REFERENCES public.message_deliveries(id) ON DELETE SET NULL,
  -- Snapshot of the intended recipient at offer creation (sender validation).
  recipient_snapshot TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'prepared' CHECK (state IN (
    'prepared', 'offered', 'active', 'closed'
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  closed_reason TEXT
);

COMMENT ON TABLE public.payment_offers IS
  'Invoice-specific Pay Now offers. The button payload carries only a random opaque token; the digest is stored (never the raw token). State: prepared (before send) → offered (Meta accepted) → active (customer engaged) → closed.';

CREATE INDEX idx_payment_offers_sale ON public.payment_offers (sale_id);
CREATE INDEX idx_payment_offers_delivery ON public.payment_offers (source_delivery_id)
  WHERE source_delivery_id IS NOT NULL;
CREATE INDEX idx_payment_offers_state ON public.payment_offers (state);

-- Late cycle-safe FK from jobs to offers.
ALTER TABLE public.message_jobs
  ADD CONSTRAINT message_jobs_payment_offer_fk
  FOREIGN KEY (payment_offer_id) REFERENCES public.payment_offers(id)
  ON DELETE CASCADE;

-- ─── 8. Payment sessions ───────────────────────────────────────────────────

CREATE TABLE public.payment_sessions (
  wa_id TEXT PRIMARY KEY,
  payment_offer_id UUID NOT NULL REFERENCES public.payment_offers(id) ON DELETE CASCADE,
  activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

COMMENT ON TABLE public.payment_sessions IS
  'One active payment session per WhatsApp sender identity: which exact invoice payment flow the customer most recently explicitly activated (Pay Now). The 24-hour expiry mirrors the Meta customer-service window.';

-- ─── 9. Integration metadata (non-secret) ──────────────────────────────────

CREATE TABLE public.message_integration (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton SMALLINT NOT NULL DEFAULT 1
    CONSTRAINT message_integration_singleton_key CHECK (singleton = 1),
  waba_id TEXT,
  phone_number_id TEXT,
  display_phone TEXT,
  integration_mode TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (integration_mode IN ('not_configured', 'test', 'coexistence')),
  is_on_biz_app BOOLEAN,
  platform_type TEXT,
  account_status TEXT,
  last_health_check_at TIMESTAMPTZ,
  last_webhook_at TIMESTAMPTZ,
  last_successful_send_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.message_integration IS
  'Safe non-secret Meta integration metadata. The access token and App Secret are NEVER persisted here — they live in operator-managed backend secrets/environment only.';

CREATE UNIQUE INDEX message_integration_singleton ON public.message_integration (singleton);

INSERT INTO public.message_integration (integration_mode) VALUES ('not_configured');

-- ─── 10. RLS + grants ──────────────────────────────────────────────────────

ALTER TABLE public.message_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_integration ENABLE ROW LEVEL SECURITY;

-- message_settings: shared read; owner-only write (same model as the old
-- whatsapp_settings).
CREATE POLICY "message_settings_read" ON public.message_settings
  FOR SELECT TO authenticated
  USING (private.can_access_app());
CREATE POLICY "message_settings_insert" ON public.message_settings
  FOR INSERT TO authenticated
  WITH CHECK (private.is_owner());
CREATE POLICY "message_settings_update" ON public.message_settings
  FOR UPDATE TO authenticated
  USING (private.is_owner())
  WITH CHECK (private.is_owner());

-- message_jobs / deliveries / templates / integration: status display for
-- app users. No write policies: state is SYSTEM-owned (backend service
-- role; the browser can never mutate it).
CREATE POLICY "message_jobs_read" ON public.message_jobs
  FOR SELECT TO authenticated
  USING (private.can_access_app());
CREATE POLICY "message_deliveries_read" ON public.message_deliveries
  FOR SELECT TO authenticated
  USING (private.can_access_app());
CREATE POLICY "message_templates_read" ON public.message_templates
  FOR SELECT TO authenticated
  USING (private.can_access_app());
CREATE POLICY "message_integration_read" ON public.message_integration
  FOR SELECT TO authenticated
  USING (private.can_access_app());

-- payment_methods: OWNER-ONLY read (bank details must never leak to
-- ordinary app users or passive summaries). All writes happen through
-- owner-authorized backend routes under the service role.
CREATE POLICY "payment_methods_read" ON public.payment_methods
  FOR SELECT TO authenticated
  USING (private.is_owner());

-- payment_offers / payment_sessions / message_webhook_events: no
-- authenticated policies at all — webhook-driven internal state, service
-- role only (RLS with no policies = deny-all for authenticated).

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.message_settings FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.message_jobs FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.message_deliveries FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.message_templates FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.message_webhook_events FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.payment_methods FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.payment_offers FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.payment_sessions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.message_integration FROM anon, authenticated;

-- ─── 11. Job runtime RPCs ──────────────────────────────────────────────────

-- Drop the old-signature completion RPC (4 args) before creating the new
-- one (6 args) so no dead variant survives.
DROP FUNCTION IF EXISTS public.complete_message_job(uuid, text, text, text);

-- 11a. claim_due_message_jobs — atomic due-job claim (FOR UPDATE SKIP
-- LOCKED). Two scheduler executions (or two processes) can never claim the
-- same job.
CREATE OR REPLACE FUNCTION public.claim_due_message_jobs(
  p_worker text,
  p_batch_size int DEFAULT 5,
  p_lease_seconds int DEFAULT 300,
  p_job_id uuid DEFAULT NULL
) RETURNS SETOF public.message_jobs
LANGUAGE sql AS $$
  UPDATE public.message_jobs AS j SET
    status = 'processing',
    claimed_by = p_worker,
    claimed_at = now(),
    claim_expires_at = now() + make_interval(secs => GREATEST(30, p_lease_seconds)),
    started_at = COALESCE(j.started_at, now()),
    attempts = j.attempts + 1,
    updated_at = now()
  WHERE j.id IN (
    SELECT c.id FROM public.message_jobs c
     WHERE c.status = 'pending'
       AND c.run_at <= now()
       AND (p_job_id IS NULL OR c.id = p_job_id)
     ORDER BY c.run_at
     LIMIT GREATEST(1, LEAST(p_batch_size, 25))
     FOR UPDATE SKIP LOCKED
  )
  RETURNING j.*;
$$;

-- 11b. recover_expired_message_jobs — continuous crash recovery. A claimed
-- job whose lease expired is either made retryable again or terminally
-- failed. CRITICAL: if the job already has a provider delivery attempt in
-- flight or beyond (submitting/accepted/sent/delivered/read/ambiguous), the
-- process may have died AFTER Meta accepted but BEFORE the wamid was
-- persisted — such jobs become AMBIGUOUS (never blindly resent).
CREATE OR REPLACE FUNCTION public.recover_expired_message_jobs()
RETURNS TABLE (id uuid, status text, attempts int)
LANGUAGE sql AS $$
  WITH expired AS (
    SELECT e.id FROM public.message_jobs e
     WHERE e.status = 'processing' AND e.claim_expires_at < now()
     FOR UPDATE SKIP LOCKED
  ),
  in_flight AS (
    SELECT DISTINCT m.job_id
      FROM public.message_deliveries m
     WHERE m.status IN ('submitting', 'accepted', 'sent', 'delivered', 'read', 'ambiguous')
  )
  UPDATE public.message_jobs AS j SET
    status = CASE
      WHEN j.id IN (SELECT job_id FROM in_flight) THEN 'ambiguous'
      WHEN j.attempts >= j.max_attempts THEN 'failed'
      ELSE 'pending'
    END,
    run_at = CASE
      WHEN j.id IN (SELECT job_id FROM in_flight) THEN j.run_at
      WHEN j.attempts >= j.max_attempts THEN j.run_at
      ELSE now() + make_interval(secs => LEAST(3600::double precision, 60 * power(2, GREATEST(j.attempts - 1, 0))))
    END,
    claimed_by = NULL,
    claimed_at = NULL,
    claim_expires_at = NULL,
    last_error_category = CASE WHEN j.id IN (SELECT job_id FROM in_flight) THEN 'ambiguous' ELSE j.last_error_category END,
    last_error_message = CASE
      WHEN j.id IN (SELECT job_id FROM in_flight)
        THEN 'claim expired with an in-flight provider attempt — ambiguous (possible Meta acceptance before crash)'
      ELSE 'claim expired before completion (worker crash or stall) — recovered'
    END,
    updated_at = now()
  FROM (
    SELECT id FROM expired
  ) ex
  WHERE j.id = ex.id
  RETURNING j.id, j.status, j.attempts;
$$;

-- 11c. complete_message_job — persist a job outcome (the executor's tail).
-- Outcomes:
--   submitted → awaiting_delivery (Meta accepted; wamid handled separately
--               on the delivery row)
--   success   → succeeded (delivery evidence already stronger than accepted)
--   retry     → pending + durable exponential backoff
--   fail      → failed (terminal)
--   cancel    → cancelled (business object gone / no longer eligible)
--   ambiguous → ambiguous (possible Meta-boundary crossing, no auto retry)
CREATE OR REPLACE FUNCTION public.complete_message_job(
  p_job_id uuid,
  p_outcome text,
  p_error_category text DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_error_message text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  j public.message_jobs;
BEGIN
  IF p_outcome NOT IN ('submitted', 'success', 'retry', 'fail', 'cancel', 'ambiguous') THEN
    RAISE EXCEPTION 'Invalid message job outcome: %', p_outcome;
  END IF;

  SELECT * INTO j FROM public.message_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'job_not_found');
  END IF;
  IF j.status <> 'processing' THEN
    -- Completed/recovered/re-claimed elsewhere: never overwrite newer state.
    RETURN jsonb_build_object('updated', false, 'reason', 'not_processing', 'status', j.status);
  END IF;

  IF p_outcome = 'submitted' THEN
    UPDATE public.message_jobs SET
      status = 'awaiting_delivery', submitted_at = now(),
      claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
      last_error_category = NULL, last_error_code = NULL, last_error_message = NULL,
      updated_at = now()
    WHERE id = p_job_id;
  ELSIF p_outcome = 'success' THEN
    UPDATE public.message_jobs SET
      status = 'succeeded', completed_at = now(),
      claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
      last_error_category = NULL, last_error_code = NULL, last_error_message = NULL,
      updated_at = now()
    WHERE id = p_job_id;
  ELSIF p_outcome = 'retry' THEN
    UPDATE public.message_jobs SET
      status = 'pending',
      run_at = now() + make_interval(secs => LEAST(3600::double precision, 60 * power(2, GREATEST(j.attempts - 1, 0)))),
      claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
      last_error_category = p_error_category,
      last_error_code = p_error_code,
      last_error_message = p_error_message,
      updated_at = now()
    WHERE id = p_job_id;
  ELSIF p_outcome = 'ambiguous' THEN
    UPDATE public.message_jobs SET
      status = 'ambiguous', completed_at = now(),
      claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
      last_error_category = 'ambiguous',
      last_error_code = p_error_code,
      last_error_message = p_error_message,
      updated_at = now()
    WHERE id = p_job_id;
  ELSE
    UPDATE public.message_jobs SET
      status = CASE p_outcome WHEN 'fail' THEN 'failed' ELSE 'cancelled' END,
      completed_at = now(),
      claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
      last_error_category = p_error_category,
      last_error_code = p_error_code,
      last_error_message = p_error_message,
      updated_at = now()
    WHERE id = p_job_id;
  END IF;

  RETURN jsonb_build_object(
    'updated', true,
    'status', CASE p_outcome
      WHEN 'submitted' THEN 'awaiting_delivery'
      WHEN 'success' THEN 'succeeded'
      WHEN 'retry' THEN 'pending'
      WHEN 'ambiguous' THEN 'ambiguous'
      WHEN 'fail' THEN 'failed'
      ELSE 'cancelled'
    END
  );
END;
$$;

-- 11d. retry_message_job — the OWNER-ONLY "Retry anyway" action for failed
-- or ambiguous jobs (explicit confirmation required at the API layer).
-- Returns the job to pending; execution will create a NEW provider attempt
-- (the old attempt's history is preserved). Duplicate risk is the owner's
-- explicit decision.
CREATE OR REPLACE FUNCTION public.retry_message_job(
  p_job_id uuid
) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  j public.message_jobs;
BEGIN
  SELECT * INTO j FROM public.message_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'job_not_found');
  END IF;
  IF j.status NOT IN ('failed', 'ambiguous', 'cancelled') THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'not_retryable', 'status', j.status);
  END IF;

  UPDATE public.message_jobs SET
    status = 'pending',
    run_at = now(),
    attempts = 0,
    claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
    completed_at = NULL, submitted_at = NULL,
    last_error_category = NULL, last_error_code = NULL, last_error_message = NULL,
    updated_at = now()
  WHERE id = p_job_id;

  RETURN jsonb_build_object('updated', true, 'status', 'pending');
END;
$$;

-- 11e. cancel_message_job — owner/user cancellation of a PENDING job.
CREATE OR REPLACE FUNCTION public.cancel_message_job(
  p_job_id uuid
) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  j public.message_jobs;
BEGIN
  SELECT * INTO j FROM public.message_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'job_not_found');
  END IF;
  IF j.status <> 'pending' THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'not_pending', 'status', j.status);
  END IF;

  UPDATE public.message_jobs SET
    status = 'cancelled', completed_at = now(),
    last_error_category = 'cancelled',
    last_error_message = 'cancelled by user',
    updated_at = now()
  WHERE id = p_job_id;

  RETURN jsonb_build_object('updated', true, 'status', 'cancelled');
END;
$$;

-- ─── 12. Delivery-state reducer (monotonic) + job coupling ─────────────────

-- The ONE place provider status webhooks mutate delivery/job state.
-- Progression: accepted < sent < delivered < read. Never regress. A `read`
-- arriving before a locally observed `delivered` implies delivery and
-- completes the job. `failed` is an alternate branch (never overwrites
-- delivered/read). Reminder counting happens EXACTLY ONCE — guarded by the
-- row lock + the old-status transition check.
CREATE OR REPLACE FUNCTION public.advance_message_delivery(
  p_delivery_id uuid,
  p_new_status text,
  p_event_timestamp timestamptz DEFAULT NULL,
  p_wamid text DEFAULT NULL,
  p_error jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  d public.message_deliveries;
  v_old_status text;
  v_new_effective text;
  v_rank int;
  v_old_rank int;
  v_transitioned_to_delivered boolean := false;
  v_job public.message_jobs;
  v_cfg record;
  v_sale record;
  v_next_job_id uuid;
  v_ts timestamptz := COALESCE(p_event_timestamp, now());
BEGIN
  IF p_new_status NOT IN ('accepted', 'sent', 'delivered', 'read', 'failed', 'ambiguous') THEN
    RAISE EXCEPTION 'Invalid delivery status: %', p_new_status;
  END IF;

  SELECT * INTO d FROM public.message_deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'delivery_not_found');
  END IF;
  v_old_status := d.status;

  -- Resolve the wamid if provided and not yet known (never overwrite).
  IF p_wamid IS NOT NULL AND d.wamid IS NULL THEN
    UPDATE public.message_deliveries SET wamid = p_wamid, updated_at = now()
     WHERE id = p_delivery_id AND wamid IS NULL;
  END IF;

  IF p_new_status = 'failed' THEN
    -- Terminal provider failure — but NEVER regress a stronger state.
    IF v_old_status IN ('delivered', 'read') THEN
      RETURN jsonb_build_object('updated', false, 'reason', 'no_regression',
        'old_status', v_old_status, 'new_status', p_new_status);
    END IF;
    UPDATE public.message_deliveries SET
      status = 'failed', failed_at = COALESCE(failed_at, v_ts),
      meta_error_code = COALESCE(p_error->>'code', meta_error_code),
      meta_error_type = COALESCE(p_error->>'type', meta_error_type),
      meta_error_message = COALESCE(p_error->>'message', meta_error_message),
      updated_at = now()
    WHERE id = p_delivery_id;
    v_new_effective := 'failed';
  ELSIF p_new_status = 'ambiguous' THEN
    IF v_old_status IN ('accepted', 'sent', 'delivered', 'read') THEN
      -- Stronger evidence exists: ambiguity is superseded.
      RETURN jsonb_build_object('updated', false, 'reason', 'superseded',
        'old_status', v_old_status, 'new_status', p_new_status);
    END IF;
    UPDATE public.message_deliveries SET
      status = 'ambiguous', updated_at = now()
    WHERE id = p_delivery_id;
    v_new_effective := 'ambiguous';
  ELSE
    -- Monotonic forward progression.
    v_rank := CASE p_new_status
      WHEN 'accepted' THEN 2 WHEN 'sent' THEN 3
      WHEN 'delivered' THEN 4 WHEN 'read' THEN 5 END;
    v_old_rank := CASE v_old_status
      WHEN 'preparing' THEN 0 WHEN 'submitting' THEN 1 WHEN 'accepted' THEN 2
      WHEN 'sent' THEN 3 WHEN 'delivered' THEN 4 WHEN 'read' THEN 5 ELSE -1 END;
    IF v_rank <= v_old_rank THEN
      RETURN jsonb_build_object('updated', false, 'reason', 'no_regression',
        'old_status', v_old_status, 'new_status', p_new_status);
    END IF;

    UPDATE public.message_deliveries SET
      status = p_new_status,
      submitted_at = CASE WHEN p_new_status = 'accepted' THEN COALESCE(submitted_at, v_ts) ELSE submitted_at END,
      sent_at = CASE WHEN p_new_status IN ('sent', 'delivered', 'read')
                     THEN COALESCE(sent_at, v_ts) ELSE sent_at END,
      -- read implies delivered: complete the delivery evidence too.
      delivered_at = CASE WHEN p_new_status IN ('delivered', 'read')
                          THEN COALESCE(delivered_at, v_ts) ELSE delivered_at END,
      read_at = CASE WHEN p_new_status = 'read' THEN COALESCE(read_at, v_ts) ELSE read_at END,
      updated_at = now()
    WHERE id = p_delivery_id;
    v_new_effective := p_new_status;

    IF p_new_status IN ('delivered', 'read')
       AND v_old_status NOT IN ('delivered', 'read') THEN
      v_transitioned_to_delivered := true;
    END IF;
  END IF;

  -- ── Job coupling ─────────────────────────────────────────────────────
  SELECT * INTO v_job FROM public.message_jobs WHERE id = d.job_id FOR UPDATE;

  IF v_job.id IS NOT NULL THEN
    IF v_transitioned_to_delivered AND v_job.status NOT IN ('succeeded', 'cancelled') THEN
      UPDATE public.message_jobs SET
        status = 'succeeded', completed_at = now(),
        updated_at = now()
      WHERE id = v_job.id;
    ELSIF v_new_effective = 'failed' AND v_job.status NOT IN ('succeeded', 'cancelled') THEN
      UPDATE public.message_jobs SET
        status = 'failed', completed_at = now(),
        last_error_category = 'provider_delivery_failed',
        last_error_code = COALESCE(p_error->>'code', 'unknown'),
        last_error_message = COALESCE(p_error->>'message', 'provider reported delivery failure'),
        updated_at = now()
      WHERE id = v_job.id;
    END IF;

    -- Reminder counting + chain advance: EXACTLY ONCE per delivered-or-read
    -- transition (this call owns the transition iff v_transitioned_to_delivered).
    IF v_transitioned_to_delivered AND v_job.job_type = 'reminder' AND v_job.sale_id IS NOT NULL THEN
      UPDATE public.reminder_settings
         SET reminders_sent = reminders_sent + 1, last_reminder_at = v_ts, updated_at = now()
       WHERE sale_id = v_job.sale_id
      RETURNING * INTO v_cfg;

      IF v_cfg IS NOT NULL AND v_cfg.enabled THEN
        SELECT (ss.status = 'active') AS is_active, ss.due AS due
          INTO v_sale FROM public.sales ss WHERE ss.id = v_job.sale_id;
        IF COALESCE(v_sale.is_active, false) AND COALESCE(v_sale.due, 0) > 0
           AND v_cfg.reminders_sent < v_cfg.max_reminders THEN
          INSERT INTO public.message_jobs (job_type, trigger_source, sale_id, run_at)
          VALUES ('reminder', 'system', v_job.sale_id, v_ts + make_interval(days => v_cfg.frequency_days))
          ON CONFLICT (sale_id) WHERE job_type = 'reminder' AND status IN ('pending', 'processing', 'awaiting_delivery')
            DO NOTHING
          RETURNING id INTO v_next_job_id;
        END IF;
      END IF;
    END IF;
  END IF;

  -- last_successful_send_at: Meta accepting our /messages call.
  IF v_new_effective = 'accepted' OR (v_new_effective IN ('sent','delivered','read') AND v_old_status IN ('preparing','submitting')) THEN
    UPDATE public.message_integration SET last_successful_send_at = v_ts, updated_at = now()
     WHERE singleton = 1;
  END IF;

  RETURN jsonb_build_object(
    'updated', true,
    'old_status', v_old_status,
    'new_status', v_new_effective,
    'job_status', (SELECT status FROM public.message_jobs WHERE id = d.job_id),
    'next_job_created', v_next_job_id IS NOT NULL,
    'transitioned_to_delivered', v_transitioned_to_delivered
  );
END;
$$;

-- ─── 13. Webhook inbox + payment session helpers ───────────────────────────

-- Idempotent webhook-event insert (dedupe_key unique).
CREATE OR REPLACE FUNCTION private.record_webhook_event(
  p_dedupe_key text,
  p_event_type text,
  p_phone_number_id text,
  p_wamid text,
  p_sender_wa_id text,
  p_normalized jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.message_webhook_events (
    dedupe_key, event_type, phone_number_id, wamid, sender_wa_id, normalized_payload
  ) VALUES (
    p_dedupe_key, p_event_type, p_phone_number_id, p_wamid, p_sender_wa_id, p_normalized
  )
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_id;

  UPDATE public.message_integration SET last_webhook_at = now(), updated_at = now()
   WHERE singleton = 1;

  RETURN jsonb_build_object('inserted', v_id IS NOT NULL, 'id', v_id);
END;
$$;

-- Upsert the ONE active payment session for a sender (Pay Now activation
-- or refresh). Replaces any previous session for the same sender.
CREATE OR REPLACE FUNCTION private.touch_payment_session(
  p_wa_id text,
  p_payment_offer_id uuid
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, private
AS $$
  INSERT INTO public.payment_sessions (wa_id, payment_offer_id, activated_at, last_activity_at, expires_at)
  VALUES (p_wa_id, p_payment_offer_id, now(), now(), now() + interval '24 hours')
  ON CONFLICT (wa_id) DO UPDATE SET
    payment_offer_id = EXCLUDED.payment_offer_id,
    activated_at = now(),
    last_activity_at = now(),
    expires_at = now() + interval '24 hours';
$$;

-- ─── 14. Reminder configuration + send-now (repointed) ─────────────────────

CREATE OR REPLACE FUNCTION public.upsert_reminder_config(
  p_sale_id uuid,
  p_enabled boolean,
  p_frequency_days int,
  p_max_reminders int
) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  s record;
  cfg record;
  next_job_id uuid;
  cancelled_count int;
BEGIN
  IF p_frequency_days IS NULL OR p_frequency_days < 1 OR p_frequency_days > 365 THEN
    RAISE EXCEPTION 'frequency_days must be between 1 and 365';
  END IF;
  IF p_max_reminders IS NULL OR p_max_reminders < 1 OR p_max_reminders > 50 THEN
    RAISE EXCEPTION 'max_reminders must be between 1 and 50';
  END IF;

  SELECT status, due INTO s FROM public.sales WHERE id = p_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found';
  END IF;

  INSERT INTO public.reminder_settings (sale_id, enabled, frequency_days, max_reminders)
  VALUES (p_sale_id, p_enabled, p_frequency_days, p_max_reminders)
  ON CONFLICT (sale_id) DO UPDATE SET
    enabled = EXCLUDED.enabled,
    frequency_days = EXCLUDED.frequency_days,
    max_reminders = EXCLUDED.max_reminders,
    updated_at = now()
  RETURNING * INTO cfg;

  next_job_id := NULL;
  IF cfg.enabled AND s.status = 'active' AND s.due > 0 AND cfg.reminders_sent < cfg.max_reminders THEN
    -- First reminder = one frequency period after enabling (never immediate).
    INSERT INTO public.message_jobs (job_type, trigger_source, sale_id, run_at)
    VALUES ('reminder', 'system', p_sale_id, now() + make_interval(days => cfg.frequency_days))
    ON CONFLICT (sale_id) WHERE job_type = 'reminder' AND status IN ('pending', 'processing', 'awaiting_delivery')
      DO NOTHING
    RETURNING id INTO next_job_id;
  ELSE
    -- Disabled or no longer eligible: stop the chain. Pending jobs are
    -- cancelled; an in-flight job is left to settle — its final
    -- pre-submission revalidation re-checks eligibility.
    UPDATE public.message_jobs
       SET status = 'cancelled', completed_at = now(),
           last_error_category = 'cancelled',
           last_error_message = 'reminders disabled or invoice no longer eligible',
           updated_at = now()
     WHERE sale_id = p_sale_id AND job_type = 'reminder' AND status = 'pending';
    GET DIAGNOSTICS cancelled_count = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'config', cfg,
    'job_created', next_job_id IS NOT NULL,
    'jobs_cancelled', COALESCE(cancelled_count, 0),
    'sale_status', s.status,
    'sale_due', s.due
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.trigger_reminder_now(
  p_sale_id uuid
) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  s record;
  j public.message_jobs;
BEGIN
  SELECT status, due INTO s FROM public.sales WHERE id = p_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale not found';
  END IF;
  IF s.status <> 'active' OR s.due <= 0 THEN
    RAISE EXCEPTION 'Invoice is not eligible for a reminder';
  END IF;

  -- Pull the scheduled reminder forward to NOW, or create the single
  -- correct intent when no chain job exists.
  INSERT INTO public.message_jobs (job_type, trigger_source, sale_id, run_at)
  VALUES ('reminder', 'manual', p_sale_id, now())
  ON CONFLICT (sale_id) WHERE job_type = 'reminder' AND status IN ('pending', 'processing', 'awaiting_delivery')
    DO UPDATE SET run_at = LEAST(now(), message_jobs.run_at),
                  trigger_source = 'manual', updated_at = now()
  RETURNING * INTO j;

  RETURN jsonb_build_object('job', j);
END;
$$;

-- ─── 15. Messages overview (richer read model) ─────────────────────────────

CREATE OR REPLACE FUNCTION public.messages_overview()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'pending', count(*) FILTER (WHERE status = 'pending'),
    'processing', count(*) FILTER (WHERE status = 'processing'),
    'awaitingDelivery', count(*) FILTER (WHERE status = 'awaiting_delivery'),
    'succeeded', count(*) FILTER (WHERE status = 'succeeded'),
    'failed', count(*) FILTER (WHERE status = 'failed'),
    'ambiguous', count(*) FILTER (WHERE status = 'ambiguous'),
    'oldestPendingAgeSeconds',
      COALESCE(EXTRACT(EPOCH FROM (now() - MIN(run_at) FILTER (WHERE status = 'pending')))::bigint, 0),
    'sentToday',
      count(*) FILTER (
        WHERE status = 'succeeded'
          AND completed_at >= (
            (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata'))
              AT TIME ZONE 'Asia/Kolkata'
          )
      )
  )
  FROM public.message_jobs
$$;

COMMENT ON FUNCTION public.messages_overview() IS
  'Messaging overview counts (pending, processing, awaitingDelivery, succeeded, failed, ambiguous, oldestPendingAgeSeconds, sentToday) over message_jobs — one-call read model for the UI.';

-- ─── 16. Transactional auto-send bridges ───────────────────────────────────

-- private.create_auto_invoice_job: called INSIDE create_sale /
-- create_purchase / create_proforma — the auto-send intent is born in the
-- SAME authoritative transaction as the business document. A browser crash
-- after commit can never lose the intended automatic message.
CREATE OR REPLACE FUNCTION private.create_auto_invoice_job(
  p_doc_type text,
  p_ref_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_enabled boolean;
BEGIN
  IF p_doc_type NOT IN ('sale', 'purchase', 'proforma') OR p_ref_id IS NULL THEN
    RAISE EXCEPTION 'create_auto_invoice_job: invalid arguments (doc_type=%, ref_id=%)', p_doc_type, p_ref_id;
  END IF;

  SELECT CASE p_doc_type
           WHEN 'sale' THEN auto_send_sale
           WHEN 'purchase' THEN auto_send_purchase
           ELSE auto_send_proforma
         END
    INTO v_enabled
    FROM public.message_settings
    LIMIT 1;

  IF COALESCE(v_enabled, false) THEN
    INSERT INTO public.message_jobs (job_type, trigger_source, run_at,
      sale_id, purchase_id, proforma_id)
    VALUES ('invoice_send', 'automatic', now(),
      CASE WHEN p_doc_type = 'sale' THEN p_ref_id END,
      CASE WHEN p_doc_type = 'purchase' THEN p_ref_id END,
      CASE WHEN p_doc_type = 'proforma' THEN p_ref_id END)
    ON CONFLICT DO NOTHING; -- partial unique indexes per doc type
  END IF;
END;
$$;

COMMENT ON FUNCTION private.create_auto_invoice_job(text, uuid) IS
  'Transactional auto-send intent creation for Sale/Purchase/Proforma creation RPCs — evaluated in the SAME database transaction as the business document.';

-- private.create_auto_receipt_job: unchanged semantics, repointed to
-- message_settings + the rebuilt message_jobs. Called INSIDE receive_payment
-- / pay_purchase (subsequent payments only — the RPCs already guard that).
CREATE OR REPLACE FUNCTION private.create_auto_receipt_job(
  p_direction text,
  p_payment_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private
AS $$
DECLARE
  v_enabled boolean;
BEGIN
  IF p_direction NOT IN ('in', 'out') OR p_payment_id IS NULL THEN
    RAISE EXCEPTION 'create_auto_receipt_job: invalid arguments (direction=%, payment_id=%)', p_direction, p_payment_id;
  END IF;

  SELECT CASE p_direction
           WHEN 'in' THEN auto_send_receipt_in
           ELSE auto_send_receipt_out
         END
    INTO v_enabled
    FROM public.message_settings
    LIMIT 1;

  IF COALESCE(v_enabled, false) THEN
    IF p_direction = 'in' THEN
      INSERT INTO public.message_jobs (job_type, trigger_source, run_at, payment_in_id)
      VALUES ('receipt', 'automatic', now(), p_payment_id)
      ON CONFLICT (payment_in_id) WHERE job_type = 'receipt' AND status IN ('pending', 'processing', 'awaiting_delivery')
        DO NOTHING;
    ELSE
      INSERT INTO public.message_jobs (job_type, trigger_source, run_at, payment_out_id)
      VALUES ('receipt', 'automatic', now(), p_payment_id)
      ON CONFLICT (payment_out_id) WHERE job_type = 'receipt' AND status IN ('pending', 'processing', 'awaiting_delivery')
        DO NOTHING;
    END IF;
  END IF;
END;
$$;

-- ─── 17. Grants (service-role execution model) ─────────────────────────────

REVOKE EXECUTE ON FUNCTION public.claim_due_message_jobs(text, int, int, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recover_expired_message_jobs() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.complete_message_job(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.retry_message_job(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cancel_message_job(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.advance_message_delivery(uuid, text, timestamptz, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.upsert_reminder_config(uuid, boolean, int, int) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trigger_reminder_now(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.record_webhook_event(text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.touch_payment_session(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.create_auto_invoice_job(text, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_due_message_jobs(text, int, int, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.recover_expired_message_jobs() TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_message_job(uuid, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.retry_message_job(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_message_job(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.advance_message_delivery(uuid, text, timestamptz, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.upsert_reminder_config(uuid, boolean, int, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.trigger_reminder_now(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION private.record_webhook_event(text, text, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION private.touch_payment_session(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION private.create_auto_receipt_job(text, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.messages_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.messages_overview() TO authenticated;

-- NOTE: retry/cancel/trigger_reminder_now are invoked by the backend under
-- the service-role client (after route-level authorization), so they need
-- no authenticated grant. create_auto_receipt_job keeps its authenticated
-- grant because receive_payment/pay_purchase execute under the caller's
-- JWT (RLS-enforced business RPCs).

-- ─── 18. Transactional auto-send wiring (patched canonical RPCs) ────────────

-- create_sale: live canonical body + transactional auto-send intent.
CREATE OR REPLACE FUNCTION public.create_sale(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_fy public.financial_years;
  v_fy_id uuid;
  v_sy text;
  v_ey text;
  v_proforma public.proforma_invoices%ROWTYPE;
  v_party_id uuid;
  v_date date;
  v_discount numeric;
  v_paid numeric;
  v_bank uuid;
  v_mode uuid;
  v_item jsonb;
  v_ti jsonb;
  v_item_ids uuid[];
  v_in_stock_count integer;
  v_dup_imei text;
  v_bad_imei text;
  v_missing_required text;
  v_sale_id uuid;
  v_bill_no text;
  v_pur_bill text;
  v_purchase_id uuid;
  v_inv_id uuid;
  v_n_trade_ins integer;
  v_n_items integer;
  v_n_payload_items integer;
  v_total numeric := 0;
  v_trade_in_credit numeric := 0;
  v_final_total numeric;
  v_due numeric;
  v_i integer;
  v_line record;
  v_line_value numeric;
  v_count integer;
  v_resolved_items jsonb := '[]'::jsonb;  -- [{inventory_item_id, sold_price}]
BEGIN
  -- ════════════════════════════════════════════════════════════════
  -- MODE RESOLUTION: proforma conversion loads the commercial content
  -- from the database; normal mode takes it from the payload.
  -- ════════════════════════════════════════════════════════════════
  IF payload ? 'proforma_id' THEN
    SELECT * INTO v_proforma
      FROM public.proforma_invoices
     WHERE id = (payload->>'proforma_id')::uuid
       FOR UPDATE;                                   -- conversion lock
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Proforma not found';
    END IF;
    IF v_proforma.status <> 'active' THEN
      RAISE EXCEPTION 'Only an active proforma can be converted (current status: %)', v_proforma.status;
    END IF;

    v_fy_id := v_proforma.financial_year_id;
    v_party_id := v_proforma.party_id;
    v_discount := v_proforma.discount;

    -- Every quoted line must be fulfilled exactly once, by the right
    -- device, at the QUOTED value (server-enforced price snapshot).
    SELECT count(*) INTO v_n_items
      FROM public.proforma_invoice_items
     WHERE proforma_invoice_id = v_proforma.id;

    IF v_n_items = 0 THEN
      RAISE EXCEPTION 'Proforma has no items to convert';
    END IF;

    v_n_payload_items := private.jsonb_array_len(payload->'items');
    IF v_n_payload_items <> v_n_items THEN
      RAISE EXCEPTION 'Every quoted item must be fulfilled to convert the proforma (expected %, got %)',
        v_n_items, v_n_payload_items;
    END IF;

    -- Coverage must be one-to-one: each quoted line fulfilled exactly once.
    SELECT count(DISTINCT (elem->>'proforma_item_id')::uuid) INTO v_count
      FROM jsonb_array_elements(payload->'items') AS elem;
    IF v_count <> v_n_items THEN
      RAISE EXCEPTION 'Each quoted item must be fulfilled exactly once';
    END IF;

    -- Validate each fulfillment against its quoted line.
    FOR v_i IN 1 .. v_n_items LOOP
      v_item := payload->'items'->(v_i - 1);
      SELECT * INTO v_line
        FROM public.proforma_invoice_items
       WHERE id = (v_item->>'proforma_item_id')::uuid
         AND proforma_invoice_id = v_proforma.id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Quoted item % does not belong to this proforma', v_item->>'proforma_item_id';
      END IF;
      IF v_line.qty <> 1 THEN
        RAISE EXCEPTION 'Quoted lines with a quantity other than 1 cannot be converted — edit the quotation first';
      END IF;
      IF v_line.inventory_item_id IS NOT NULL
         AND v_line.inventory_item_id <> (v_item->>'inventory_item_id')::uuid THEN
        RAISE EXCEPTION 'Quoted device cannot be substituted with another inventory item';
      END IF;
      -- Quoted value = the preserved price snapshot.
      v_line_value := v_line.value;
      v_resolved_items := v_resolved_items || jsonb_build_object(
        'inventory_item_id', (v_item->>'inventory_item_id')::uuid,
        'sold_price', v_line_value
      );
      v_total := v_total + v_line_value;
    END LOOP;
  ELSE
    v_fy_id := (payload->>'financial_year_id')::uuid;
    v_party_id := (payload->>'party_id')::uuid;
    v_discount := COALESCE(NULLIF(payload->>'discount', '')::numeric, 0);
    v_n_items := private.jsonb_array_len(payload->'items');
    IF v_n_items = 0 THEN
      RAISE EXCEPTION 'A sale requires at least one item';
    END IF;
    FOR v_i IN 1 .. v_n_items LOOP
      v_item := payload->'items'->(v_i - 1);
      IF (v_item->>'sold_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Sold price cannot be negative';
      END IF;
      v_total := v_total + (v_item->>'sold_price')::numeric;
      v_resolved_items := v_resolved_items || jsonb_build_object(
        'inventory_item_id', (v_item->>'inventory_item_id')::uuid,
        'sold_price', (v_item->>'sold_price')::numeric
      );
    END LOOP;
  END IF;

  -- ════════════════════════════════════════════════════════════════
  -- Common invariants (both modes).
  -- ════════════════════════════════════════════════════════════════
  SELECT * INTO v_fy FROM public.financial_years WHERE id = v_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF v_fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;
  IF v_fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  v_date := (payload->>'date')::date;
  IF v_date IS NULL OR v_date < v_fy.start_date OR v_date > v_fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', v_fy.start_date, v_fy.end_date;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = v_party_id) THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bank_accounts WHERE id = (payload->>'bank_account_id')::uuid) THEN
    RAISE EXCEPTION 'Bank account not found';
  END IF;
  v_bank := (payload->>'bank_account_id')::uuid;
  v_mode := NULLIF(payload->>'payment_mode_id', '')::uuid;
  IF v_mode IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.payment_modes WHERE id = v_mode) THEN
    RAISE EXCEPTION 'Payment mode not found';
  END IF;

  IF v_discount < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  -- Each device can only be sold once (checked before availability so the
  -- error names the actual problem).
  SELECT count(DISTINCT (elem->>'inventory_item_id')::uuid) INTO v_count
    FROM jsonb_array_elements(v_resolved_items) AS elem;
  IF v_count <> v_n_items THEN
    RAISE EXCEPTION 'The same device cannot be sold twice';
  END IF;

  -- All devices to sell must currently be in stock (globally — canonical
  -- devices: the acquisition year does not restrict the sale year).
  SELECT array_agg((elem->>'inventory_item_id')::uuid) INTO v_item_ids
    FROM jsonb_array_elements(v_resolved_items) AS elem;
  SELECT count(DISTINCT x) INTO v_in_stock_count
    FROM unnest(v_item_ids) AS x
   JOIN public.inventory_items i ON i.id = x AND i.status = 'in_stock';
  IF v_in_stock_count <> v_n_items THEN
    RAISE EXCEPTION 'One or more selected items are no longer available in stock.';
  END IF;

  -- Trade-in devices: real identity, valid IMEI, no duplicates.
  v_n_trade_ins := private.jsonb_array_len(payload->'trade_ins');
  IF v_n_trade_ins > 0 THEN
    FOR v_i IN 1 .. v_n_trade_ins LOOP
      v_ti := payload->'trade_ins'->(v_i - 1);
      v_missing_required := NULL;
      IF btrim(COALESCE(v_ti->>'brand', '')) = '' THEN v_missing_required := 'brand';
      ELSIF btrim(COALESCE(v_ti->>'model', '')) = '' THEN v_missing_required := 'model';
      ELSIF btrim(COALESCE(v_ti->>'imei', '')) = '' THEN v_missing_required := 'IMEI';
      ELSIF btrim(COALESCE(v_ti->>'ram_rom', '')) = '' THEN v_missing_required := 'RAM/ROM';
      ELSIF btrim(COALESCE(v_ti->>'color', '')) = '' THEN v_missing_required := 'color';
      END IF;
      IF v_missing_required IS NOT NULL THEN
        RAISE EXCEPTION 'Trade-in % is required', v_missing_required;
      END IF;
      IF v_ti->>'imei' !~ '^[0-9]{15}$' THEN
        RAISE EXCEPTION 'Trade-in IMEI % is invalid: it must be exactly 15 digits', v_ti->>'imei';
      END IF;
      IF (v_ti->>'credit_value')::numeric < 0 THEN
        RAISE EXCEPTION 'Trade-in credit value cannot be negative';
      END IF;
      IF v_ti ? 'mrp' AND v_ti->>'mrp' <> '' AND (v_ti->>'mrp')::numeric < 0 THEN
        RAISE EXCEPTION 'Trade-in MRP cannot be negative';
      END IF;
    END LOOP;

    -- No duplicate IMEI within the payload.
    SELECT t.value->>'imei' INTO v_bad_imei
      FROM jsonb_array_elements(payload->'trade_ins') WITH ORDINALITY AS t(value, tord),
           jsonb_array_elements(payload->'trade_ins') WITH ORDINALITY AS u(value, uord)
     WHERE tord <> uord AND t.value->>'imei' = u.value->>'imei'
     LIMIT 1;
    IF v_bad_imei IS NOT NULL THEN
      RAISE EXCEPTION 'Duplicate trade-in IMEI in the request: %', v_bad_imei;
    END IF;

    -- No trade-in IMEI already in stock anywhere.
    SELECT imei INTO v_dup_imei
      FROM public.inventory_items
     WHERE imei IN (SELECT elem->>'imei' FROM jsonb_array_elements(payload->'trade_ins') AS elem)
       AND status = 'in_stock'
     LIMIT 1;
    IF v_dup_imei IS NOT NULL THEN
      RAISE EXCEPTION 'Trade-In IMEI % already in stock in the system.', v_dup_imei;
    END IF;
  END IF;

  -- Server-computed money (never client arithmetic).
  FOR v_i IN 1 .. v_n_trade_ins LOOP
    v_trade_in_credit := v_trade_in_credit + ((payload->'trade_ins'->(v_i - 1)->>'credit_value')::numeric);
  END LOOP;

  v_final_total := GREATEST(0, v_total - v_discount - v_trade_in_credit);
  v_paid := COALESCE(NULLIF(payload->>'paid', '')::numeric, 0);
  IF v_paid < 0 THEN
    RAISE EXCEPTION 'Paid amount cannot be negative';
  END IF;
  IF v_paid > v_final_total THEN
    RAISE EXCEPTION 'Paid amount cannot exceed the final total';
  END IF;
  v_due := GREATEST(0, v_final_total - v_paid);

  -- ════════════════════════════════════════════════════════════════
  -- Write path (one transaction — identical for both modes).
  -- ════════════════════════════════════════════════════════════════
  v_sy := public.fy_start_year_full(v_fy);
  v_ey := public.fy_end_year_2(v_fy);
  v_bill_no := 'SAL-' || v_sy || '-' || v_ey || '-' || lpad((v_fy.sale_counter + 1)::text, 4, '0');

  UPDATE public.financial_years
     SET sale_counter = v_fy.sale_counter + 1,
         purchase_counter = v_fy.purchase_counter + v_n_trade_ins
   WHERE id = v_fy.id;

  INSERT INTO public.sales (
    bill_number, party_id, total, discount, trade_in_credit, final_total,
    paid, due, bank_account_id, payment_mode_id, date, financial_year_id,
    status, proforma_id
  ) VALUES (
    v_bill_no, v_party_id, v_total, v_discount, v_trade_in_credit, v_final_total,
    v_paid, v_due, v_bank, v_mode, v_date, v_fy.id,
    'active', CASE WHEN payload ? 'proforma_id' THEN (payload->>'proforma_id')::uuid ELSE NULL END
  ) RETURNING id INTO v_sale_id;

  INSERT INTO public.sale_items (sale_id, inventory_item_id, sold_price)
  SELECT v_sale_id,
         (elem->>'inventory_item_id')::uuid,
         (elem->>'sold_price')::numeric
    FROM jsonb_array_elements(v_resolved_items) AS elem;

  UPDATE public.inventory_items SET status = 'sold' WHERE id = ANY(v_item_ids);

  -- Trade-ins: ONE inventory identity per physical device; the trade_in
  -- row records the transactional relationship only.
  FOR v_i IN 1 .. v_n_trade_ins LOOP
    v_ti := payload->'trade_ins'->(v_i - 1);
    -- Hidden acquisition purchase numbers continue from the PRE-update
    -- counter (preserved behavior: first bill = counter + 1).
    v_pur_bill := 'PUR-TRD-' || v_sy || '-' || v_ey || '-' ||
                  lpad((v_fy.purchase_counter + v_i)::text, 4, '0');

    INSERT INTO public.purchases (
      bill_number, party_id, total, paid, due, bank_account_id,
      date, financial_year_id, status
    ) VALUES (
      v_pur_bill, v_party_id,
      (v_ti->>'credit_value')::numeric,
      (v_ti->>'credit_value')::numeric,
      0, v_bank, v_date, v_fy.id, 'active'
    ) RETURNING id INTO v_purchase_id;

    -- The physical device: its identity lives HERE (inventory), nowhere else.
    INSERT INTO public.inventory_items (
      brand, model, imei, ram_rom, color, purchase_price, base_selling_price,
      status, source, financial_year_id
    ) VALUES (
      btrim(v_ti->>'brand'), btrim(v_ti->>'model'), v_ti->>'imei',
      btrim(v_ti->>'ram_rom'), btrim(v_ti->>'color'),
      (v_ti->>'credit_value')::numeric, (v_ti->>'credit_value')::numeric,
      'in_stock', 'trade_in', v_fy.id
    ) RETURNING id INTO v_inv_id;

    -- item_cost = credit value (the trade-in line's recorded cost —
    -- identical to the device's purchase_price, snapshotted on the bill).
    INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
    VALUES (v_purchase_id, v_inv_id, (v_ti->>'credit_value')::numeric);

    INSERT INTO public.trade_ins (
      sale_id, inventory_item_id, credit_value, mrp
    ) VALUES (
      v_sale_id, v_inv_id,
      (v_ti->>'credit_value')::numeric,
      NULLIF(v_ti->>'mrp', '')::numeric
    );
  END LOOP;

  -- Payment-at-creation (canonical accounting path, unchanged).
  IF v_paid > 0 THEN
    INSERT INTO public.account_transactions (
      bank_account_id, payment_mode_id, type, amount, date,
      reference_type, reference_id, financial_year_id
    ) VALUES (
      v_bank, v_mode, 'credit', v_paid, v_date, 'sale', v_sale_id, v_fy.id
    );
    INSERT INTO public.payments_in (
      sale_id, party_id, amount, bank_account_id, payment_mode_id, date, financial_year_id
    ) VALUES (
      v_sale_id, v_party_id, v_paid, v_bank, v_mode, v_date, v_fy.id
    );
  END IF;

  -- Proforma conversion completes atomically with the sale.
  IF payload ? 'proforma_id' THEN
    UPDATE public.proforma_invoices
       SET status = 'converted'
     WHERE id = v_proforma.id;
  END IF;

  -- Transactional auto-send intent (same authoritative transaction as the sale).
  PERFORM private.create_auto_invoice_job('sale', v_sale_id);

  RETURN jsonb_build_object('sale_id', v_sale_id, 'bill_number', v_bill_no);
END;
$function$;

-- create_purchase: live canonical body + transactional auto-send intent.
CREATE OR REPLACE FUNCTION public.create_purchase(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  fy public.financial_years;
  sy text;
  ey text;
  elem jsonb;
  i integer;
  n integer;
  dup_imei text;
  purchase_id uuid;
  bill_no text;
  v_total numeric;
  v_paid numeric;
  -- Existing-device linkage (Type A lines).
  v_existing_ids uuid[];
  v_existing_count integer;
  v_inv public.inventory_items%ROWTYPE;
  v_resolved_imeis text[];
  v_resolved_dup text;
  v_confirmed_cost numeric;
BEGIN
  SELECT * INTO fy FROM public.financial_years WHERE id = (payload->>'financial_year_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  IF (payload->>'date')::date IS NULL
     OR (payload->>'date')::date < fy.start_date
     OR (payload->>'date')::date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', fy.start_date, fy.end_date;
  END IF;

  n := private.jsonb_array_len(payload->'items');
  IF n = 0 THEN
    RAISE EXCEPTION 'A purchase requires at least one item';
  END IF;

  -- Per-line validation (fail BEFORE any write). Two explicit line types:
  -- Type A carries inventory_item_id (an existing device — identity comes
  -- from its inventory record, only the confirmed acquisition cost is
  -- entered); Type B is a complete new-device description.
  FOR i IN 1 .. n LOOP
    elem := payload->'items'->(i - 1);
    IF elem ? 'inventory_item_id' THEN
      IF (elem->>'purchase_price')::numeric IS NULL OR (elem->>'purchase_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Purchase price on item % must be a non-negative amount', i;
      END IF;
      IF btrim(coalesce(elem->>'inventory_item_id', '')) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'Item % references an invalid inventory item', i;
      END IF;
    ELSE
      IF btrim(coalesce(elem->>'brand', '')) = '' THEN
        RAISE EXCEPTION 'Brand is required on item %', i;
      END IF;
      IF btrim(coalesce(elem->>'model', '')) = '' THEN
        RAISE EXCEPTION 'Model is required on item %', i;
      END IF;
      IF btrim(coalesce(elem->>'imei', '')) = '' OR btrim(elem->>'imei') !~ '^[0-9]{15}$' THEN
        RAISE EXCEPTION 'IMEI on item % is invalid: it must be exactly 15 digits', i;
      END IF;
      IF btrim(coalesce(elem->>'ram_rom', '')) = '' THEN
        RAISE EXCEPTION 'RAM/ROM is required on item %', i;
      END IF;
      IF btrim(coalesce(elem->>'color', '')) = '' THEN
        RAISE EXCEPTION 'Color is required on item %', i;
      END IF;
      IF (elem->>'purchase_price')::numeric IS NULL OR (elem->>'purchase_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Purchase price on item % must be a non-negative amount', i;
      END IF;
      IF (elem->>'base_selling_price')::numeric IS NULL OR (elem->>'base_selling_price')::numeric < 0 THEN
        RAISE EXCEPTION 'Base selling price on item % must be a non-negative amount', i;
      END IF;
    END IF;
  END LOOP;

  -- No duplicate existing-device reference within the payload itself.
  SELECT t.value->>'inventory_item_id' INTO v_resolved_dup
    FROM jsonb_array_elements(payload->'items') WITH ORDINALITY AS t(value, tord),
         jsonb_array_elements(payload->'items') WITH ORDINALITY AS u(value, uord)
   WHERE tord <> uord
     AND t.value->>'inventory_item_id' IS NOT NULL
     AND t.value->>'inventory_item_id' = u.value->>'inventory_item_id'
   LIMIT 1;
  IF v_resolved_dup IS NOT NULL THEN
    RAISE EXCEPTION 'The same existing device cannot be added to a purchase twice';
  END IF;

  -- No duplicate IMEI within the payload's new-device lines.
  SELECT t.value->>'imei' INTO dup_imei
    FROM jsonb_array_elements(payload->'items') WITH ORDINALITY AS t(value, tord),
         jsonb_array_elements(payload->'items') WITH ORDINALITY AS u(value, uord)
   WHERE tord <> uord AND t.value->>'imei' = u.value->>'imei'
   LIMIT 1;
  IF dup_imei IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate IMEI % in the request', dup_imei;
  END IF;

  -- Collect the existing-device line references.
  SELECT array_agg(DISTINCT (e.value->>'inventory_item_id')::uuid) INTO v_existing_ids
    FROM jsonb_array_elements(payload->'items') AS e
   WHERE e.value ? 'inventory_item_id';
  v_existing_count := coalesce(array_length(v_existing_ids, 1), 0);

  IF v_existing_count > 0 THEN
    -- Lock and revalidate every referenced device AFTER the FY-row lock.
    -- With canonical devices the acquisition year no longer restricts
    -- linkage: an undocumented device from ANY year can be documented by a
    -- bill dated in this (open) year.
    FOR i IN 1 .. n LOOP
      elem := payload->'items'->(i - 1);
      IF NOT (elem ? 'inventory_item_id') THEN
        CONTINUE;
      END IF;
      SELECT * INTO v_inv FROM public.inventory_items
       WHERE id = (elem->>'inventory_item_id')::uuid FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Item %: the selected inventory device no longer exists.', i;
      END IF;
      IF v_inv.source <> 'purchase' THEN
        RAISE EXCEPTION 'Item % (IMEI %) was acquired through a trade-in and cannot be added to a supplier purchase.', i, v_inv.imei;
      END IF;
      IF private.inventory_lineage_documented(ARRAY[v_inv.id]) THEN
        RAISE EXCEPTION 'Item % (IMEI %): its acquisition has already been recorded or is no longer eligible. Remove it from this bill and refresh the page.', i, v_inv.imei;
      END IF;
    END LOOP;
  END IF;

  -- Resolved IMEI set: existing-device IMEIs + new-device payload IMEIs.
  v_resolved_imeis := COALESCE(ARRAY(
    SELECT btrim(x.imei)
      FROM (
        SELECT i2.imei FROM public.inventory_items i2
         WHERE i2.id = ANY (COALESCE(v_existing_ids, '{}'::uuid[]))
        UNION ALL
        SELECT e.value->>'imei'
          FROM jsonb_array_elements(payload->'items') AS e
         WHERE NOT (e.value ? 'inventory_item_id')
      ) x
     WHERE btrim(x.imei) <> ''
  ), '{}');

  SELECT r.imei INTO v_resolved_dup
    FROM unnest(v_resolved_imeis) WITH ORDINALITY AS r(imei, ord)
   GROUP BY r.imei HAVING count(*) > 1
   LIMIT 1;
  IF v_resolved_dup IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate IMEI % in the request', v_resolved_dup;
  END IF;

  -- No IMEI already in stock, except the referenced devices themselves (a
  -- line may document exactly the in-stock row it references).
  SELECT imei INTO dup_imei
    FROM public.inventory_items
   WHERE imei = ANY (v_resolved_imeis)
     AND status = 'in_stock'
     AND NOT (id = ANY (COALESCE(v_existing_ids, '{}'::uuid[])))
   LIMIT 1;
  IF dup_imei IS NOT NULL THEN
    RAISE EXCEPTION 'IMEI % is already in stock in the database.', dup_imei;
  END IF;

  -- Server-authoritative totals (sum over BOTH line types).
  SELECT sum((e->>'purchase_price')::numeric) INTO v_total
    FROM jsonb_array_elements(payload->'items') AS e;
  v_paid := COALESCE(NULLIF(payload->>'paid', '')::numeric, 0);
  IF v_paid < 0 THEN
    RAISE EXCEPTION 'Paid amount cannot be negative';
  END IF;
  IF v_paid > v_total THEN
    RAISE EXCEPTION 'Paid amount cannot exceed the purchase total';
  END IF;

  -- Bill number + counter (format PUR-2026-27-0001).
  sy := public.fy_start_year_full(fy);
  ey := public.fy_end_year_2(fy);
  bill_no := 'PUR-' || sy || '-' || ey || '-' || lpad((fy.purchase_counter + 1)::text, 4, '0');

  UPDATE public.financial_years SET purchase_counter = fy.purchase_counter + 1 WHERE id = fy.id;

  INSERT INTO public.purchases (
    bill_number, party_id, total, paid, due, bank_account_id, payment_mode_id,
    date, financial_year_id, status
  ) VALUES (
    bill_no,
    (payload->>'party_id')::uuid,
    v_total,
    v_paid,
    v_total - v_paid,
    (payload->>'bank_account_id')::uuid,
    NULLIF(payload->>'payment_mode_id', '')::uuid,
    (payload->>'date')::date,
    fy.id,
    'active'
  ) RETURNING id INTO purchase_id;

  -- Existing-device lines: create the purchase relationship WITHOUT
  -- inserting another inventory row; the device's authoritative acquisition
  -- cost becomes the confirmed supplier bill cost. The device's status,
  -- identity, acquisition year, and any existing sale relationships are
  -- untouched (a sold device stays sold; an undocumented device keeps the
  -- year it entered stock).
  FOR i IN 1 .. n LOOP
    elem := payload->'items'->(i - 1);
    IF NOT (elem ? 'inventory_item_id') THEN
      CONTINUE;
    END IF;
    v_confirmed_cost := (elem->>'purchase_price')::numeric;
    INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
      VALUES (purchase_id, (elem->>'inventory_item_id')::uuid, v_confirmed_cost);
    UPDATE public.inventory_items SET purchase_price = v_confirmed_cost
     WHERE id = (elem->>'inventory_item_id')::uuid;
  END LOOP;

  -- New-device lines: exactly one inventory row per new physical device and
  -- its purchase relationship, with the bill's line cost snapshotted.
  WITH ins AS (
    INSERT INTO public.inventory_items (
      brand, model, imei, ram_rom, color, purchase_price, base_selling_price,
      status, source, financial_year_id
    )
    SELECT btrim(e->>'brand'), btrim(e->>'model'), btrim(e->>'imei'),
           btrim(e->>'ram_rom'), btrim(e->>'color'),
           (e->>'purchase_price')::numeric, (e->>'base_selling_price')::numeric,
           'in_stock', 'purchase', fy.id
      FROM jsonb_array_elements(payload->'items') AS e
     WHERE NOT (e.value ? 'inventory_item_id')
    RETURNING id, purchase_price
  )
  INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
  SELECT purchase_id, ins.id, ins.purchase_price FROM ins;

  IF v_paid > 0 THEN
    INSERT INTO public.account_transactions (
      bank_account_id, payment_mode_id, type, amount, date,
      reference_type, reference_id, financial_year_id
    ) VALUES (
      (payload->>'bank_account_id')::uuid,
      NULLIF(payload->>'payment_mode_id', '')::uuid,
      'debit',
      v_paid,
      (payload->>'date')::date,
      'purchase',
      purchase_id,
      fy.id
    );

    INSERT INTO public.payments_out (
      purchase_id, party_id, amount, bank_account_id, payment_mode_id, date, financial_year_id
    ) VALUES (
      purchase_id,
      (payload->>'party_id')::uuid,
      v_paid,
      (payload->>'bank_account_id')::uuid,
      NULLIF(payload->>'payment_mode_id', '')::uuid,
      (payload->>'date')::date,
      fy.id
    );
  END IF;

  -- Transactional auto-send intent (same authoritative transaction as the purchase).
  PERFORM private.create_auto_invoice_job('purchase', purchase_id);

  RETURN jsonb_build_object('purchase_id', purchase_id, 'bill_number', bill_no);
END;
$function$;

-- create_proforma: live canonical body + transactional auto-send intent.
CREATE OR REPLACE FUNCTION public.create_proforma(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  fy public.financial_years;
  sy text;
  ey text;
  bill_no text;
  proforma_id uuid;
  v_count integer;
  v_total numeric := 0;
  v_credit numeric := 0;
  v_final numeric;
  ti jsonb;
BEGIN
  SELECT * INTO fy FROM public.financial_years
   WHERE id = (payload->>'financial_year_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot operate on a closed financial year';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'This financial year has not been opened yet';
  END IF;

  IF (payload->>'date')::date IS NULL
     OR (payload->>'date')::date < fy.start_date
     OR (payload->>'date')::date > fy.end_date THEN
    RAISE EXCEPTION 'Date must be within the financial year (% to %)', fy.start_date, fy.end_date;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = (payload->>'party_id')::uuid) THEN
    RAISE EXCEPTION 'Customer not found';
  END IF;

  IF COALESCE((payload->>'discount')::numeric, 0) < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  IF private.jsonb_array_len(payload->'items') = 0 THEN
    RAISE EXCEPTION 'A quotation needs at least one item';
  END IF;

  SELECT count(*) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem
     WHERE (elem->>'inventory_item_id')::uuid IS NULL
        OR (elem->>'rate')::numeric < 0;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Each quoted item needs an inventory item and a non-negative rate';
  END IF;

  -- Quoted devices are REAL in-stock devices of the whole current stock
  -- (canonical devices: any acquisition year — the year of the quotation
  -- does not restrict the year the device entered stock).
  SELECT count(*) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem
     WHERE NOT EXISTS (
       SELECT 1 FROM public.inventory_items i
        WHERE i.id = (elem->>'inventory_item_id')::uuid
          AND i.status = 'in_stock'
     );
  IF v_count > 0 THEN
    RAISE EXCEPTION 'One or more quoted items are no longer available in stock.';
  END IF;

  SELECT count(DISTINCT (elem->>'inventory_item_id')::uuid) INTO v_count
    FROM jsonb_array_elements(payload->'items') AS elem;
  IF v_count <> private.jsonb_array_len(payload->'items') THEN
    RAISE EXCEPTION 'The same device cannot be quoted twice';
  END IF;

  IF private.jsonb_array_len(payload->'trade_ins') > 0 THEN
    FOR ti IN SELECT * FROM jsonb_array_elements(payload->'trade_ins') LOOP
      IF btrim(COALESCE(ti->>'description', '')) = '' THEN
        RAISE EXCEPTION 'Trade-in description is required';
      END IF;
      IF (ti->>'rate')::numeric < 0 THEN
        RAISE EXCEPTION 'Trade-in rate cannot be negative';
      END IF;
      IF ti ? 'qty' AND NULLIF(ti->>'qty', '') IS NOT NULL
         AND (NULLIF(ti->>'qty', ''))::int < 1 THEN
        RAISE EXCEPTION 'Trade-in quantity must be a whole number of at least 1';
      END IF;
    END LOOP;
  END IF;

  sy := public.fy_start_year_full(fy);
  ey := public.fy_end_year_2(fy);
  bill_no := 'PI-' || sy || '-' || ey || '-' || lpad((fy.proforma_counter + 1)::text, 4, '0');

  UPDATE public.financial_years SET proforma_counter = fy.proforma_counter + 1 WHERE id = fy.id;

  INSERT INTO public.proforma_invoices (
    bill_number, party_id, total, discount, trade_in_credit, final_total,
    date, financial_year_id, status
  ) VALUES (
    bill_no,
    (payload->>'party_id')::uuid,
    0, 0, 0, 0,   -- placeholder, recomputed below in the same transaction
    (payload->>'date')::date,
    fy.id,
    'active'
  ) RETURNING id INTO proforma_id;

  INSERT INTO public.proforma_invoice_items (
    proforma_invoice_id, inventory_item_id, description, qty, rate, discount, value
  )
  SELECT proforma_id, (elem->>'inventory_item_id')::uuid, NULL, 1,
         (elem->>'rate')::numeric, 0, (elem->>'rate')::numeric
    FROM jsonb_array_elements(payload->'items') AS elem;

  IF jsonb_array_length(payload->'items') > 0 THEN
    SELECT sum(value) INTO v_total FROM public.proforma_invoice_items
     WHERE proforma_invoice_id = proforma_id;
  ELSE
    v_total := 0;
  END IF;

  IF private.jsonb_array_len(payload->'trade_ins') > 0 THEN
    INSERT INTO public.proforma_trade_ins (proforma_invoice_id, description, qty, rate, value)
    SELECT proforma_id, elem->>'description',
           COALESCE(NULLIF(elem->>'qty', '')::int, 1),
           (elem->>'rate')::numeric,
           COALESCE(NULLIF(elem->>'qty', '')::int, 1) * (elem->>'rate')::numeric
      FROM jsonb_array_elements(payload->'trade_ins') AS elem;
    SELECT sum(value) INTO v_credit FROM public.proforma_trade_ins
     WHERE proforma_invoice_id = proforma_id;
  END IF;

  v_final := GREATEST(0, v_total - COALESCE((payload->>'discount')::numeric, 0) - COALESCE(v_credit, 0));

  UPDATE public.proforma_invoices
     SET total = v_total,
         discount = COALESCE((payload->>'discount')::numeric, 0),
         trade_in_credit = COALESCE(v_credit, 0),
         final_total = v_final
   WHERE id = proforma_id;

  -- Transactional auto-send intent (same authoritative transaction as the proforma).
  PERFORM private.create_auto_invoice_job('proforma', proforma_id);

  RETURN jsonb_build_object('proforma_id', proforma_id, 'bill_number', bill_no);
END;
$function$;

-- Grants follow the pre-existing model (authenticated + service_role).
REVOKE EXECUTE ON FUNCTION public.create_sale(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_sale(jsonb) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.create_purchase(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase(jsonb) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.create_proforma(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_proforma(jsonb) TO authenticated, service_role;
