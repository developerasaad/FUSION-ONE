-- ─────────────────────────────────────────────────────────────────────────────
-- 0072 — Resend email architecture: the template-based Alert outbox + the
-- OTP delivery reservation states.
--
-- THE CANONICAL MIGRATION CHAIN IS THE AUTHORITY: this migration evolves
-- the durable alert_email_deliveries outbox from provider-oriented
-- subject/body payloads to the canonical template-based intent, fixes the
-- confirmed reliability defects, and adds the 'sending' reservation states
-- the authentication delivery coordination requires.
--
-- Reliability defects fixed here (all confirmed against 0067's shapes):
--   * RETRY EXHAUSTION STRANDING: the claim query excludes rows with
--     attempts >= max_attempts, but complete_alert_email's 'retry' path
--     returned such rows to pending anyway — an unclaimable forever-pending
--     row. The retry path is now exhaustion-aware (terminal 'failed').
--     Pre-existing stranded rows (pending + attempts >= max) are corrected
--     to 'failed' during this migration.
--   * CLAIM FENCING: complete_alert_email matched only (id, status) — a
--     stale worker could complete/retry a delivery a NEWER claim owned.
--     Completion is now fenced to the exact claim generation
--     (claimed_by + attempts-at-claim).
--   * IDEMPOTENCY WINDOW: Resend deduplicates an Idempotency-Key for 24
--     hours; a retry of the same delivery identity after that window is a
--     NEW email. Rows whose last attempt is beyond the window fail for
--     operator review instead of blindly re-sending.
--   * PAYLOAD IMMUTABILITY: an attempted delivery's payload is never
--     silently overwritten by a later enqueue of the same dedupe key
--     (only UNATTEMPTED pending rows refresh).
--
-- BREVO CUTOVER (the durable record's provider transition):
--   * delivered rows: KEPT as historical acceptance evidence.
--   * failed rows: KEPT (terminal, already honest).
--   * pending rows with attempts >= max_attempts: reclassified 'failed'
--     (they were stranded by the exhaustion defect).
--   * every other pending/delivering row (unattempted, previously
--     attempted, in-flight/ambiguous): 'quarantined' for explicit operator
--     review — the subject/body prose cannot be converted to template
--     variables without fabrication, and a resend through the new
--     provider can never be deduplicated against an unknown Brevo
--     acceptance. Nothing is silently discarded.
--
-- AUTH MODEL: RLS posture unchanged; the private.* helpers keep
-- SECURITY DEFINER + SET search_path = '' with fusion_app-only execution.
-- Historical applied migrations are immutable — 0067's function bodies
-- are superseded here by the new numbered forward migration only.
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. alert_email_deliveries: the template-based durable intent ═══════════

-- The legacy provider-oriented payload becomes nullable historical
-- evidence (kept for accepted/failed history; new rows leave it NULL).
ALTER TABLE public.alert_email_deliveries
    ALTER COLUMN subject DROP NOT NULL,
    ALTER COLUMN body DROP NOT NULL;

ALTER TABLE public.alert_email_deliveries
    ADD COLUMN template_alias      text,
    ADD COLUMN template_variables  jsonb,
    ADD COLUMN idempotency_key     text;

-- The new state for rows the cutover cannot classify safely (operator
-- review; the worker never claims them).
ALTER TABLE public.alert_email_deliveries
    DROP CONSTRAINT alert_email_deliveries_status_check;
ALTER TABLE public.alert_email_deliveries
    ADD CONSTRAINT alert_email_deliveries_status_check
    CHECK (status IN ('pending','delivering','delivered','failed','quarantined'));

-- The last-attempt time (claimed_at) survives across retry returns to
-- pending — it is the attempted-payload/witness for the idempotency
-- window. claim_expires_at alone marks the ACTIVE lease.

-- ═══ 2. The Brevo cutover + stranded-row repair ═════════════════════════════
-- ORDER MATTERS: the reclassifications below run BEFORE the
-- alert_email_template_intent_check constraint is added — every
-- pre-migration pending/delivering row lacks the template intent (it is
-- the NEW contract), so adding the validating constraint first would
-- abort the migration on exactly the live databases this cutover exists
-- for. After 2a/2b no row remains in a live state and the constraint
-- holds trivially.

-- 2a. Repair the exhaustion-stranded rows (0067's defect).
UPDATE public.alert_email_deliveries
   SET status = 'failed',
       last_error = coalesce(last_error, 'retry exhaustion repaired by migration 0072'),
       updated_at = now()
 WHERE status = 'pending'
   AND attempts >= max_attempts;

-- 2b. Quarantine every remaining pending/delivering row: the legacy
-- subject/body cannot become template variables without fabrication and a
-- Resend retry can never deduplicate against an unknown Brevo outcome.
-- Operator review is explicit; nothing is dropped.
UPDATE public.alert_email_deliveries
   SET status = 'quarantined',
       last_error = 'Brevo-to-Resend cutover: unresolvable legacy delivery — '
                 || 'review and re-send through the new template if still relevant',
       updated_at = now()
 WHERE status IN ('pending','delivering');

-- The durable intent contract: a live (pending/delivering) row must carry
-- the canonical template intent and its stable delivery identity. Added
-- AFTER the cutover classifications (see section 2) — new rows must carry
-- the intent, and no legacy row can sit in a live state anymore.
ALTER TABLE public.alert_email_deliveries
    ADD CONSTRAINT alert_email_template_intent_check
    CHECK (
      status NOT IN ('pending','delivering')
      OR (template_alias IS NOT NULL
          AND template_variables IS NOT NULL
          AND idempotency_key IS NOT NULL
          AND jsonb_typeof(template_variables) = 'object')
    );

CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_email_idempotency_key
    ON public.alert_email_deliveries (idempotency_key) WHERE idempotency_key IS NOT NULL;

-- ═══ 3. The enqueue contract (template intent) ═══════════════════════════════

-- enqueue_alert_email records one deduplicated administrator email as
-- the canonical template intent. The recipient policy (first active
-- verified owner, else store email) and the dedupe key discipline live
-- here, as before. The stable delivery identity (the provider
-- idempotency key) is derived ONCE from the row's own identity.
--
-- Payload immutability: an UNATTEMPTED pending row may refresh its
-- intent (the deduped condition's latest facts); once ANY attempt was
-- made the payload never changes silently.
CREATE OR REPLACE FUNCTION private.enqueue_alert_email(
  p_dedupe_key      text,
  p_alert_id        uuid,
  p_template_alias  text,
  p_variables        jsonb,
  p_run_at           timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_recipient text := private.alert_recipient_email();
  v_id         uuid := gen_random_uuid();
BEGIN
  IF v_recipient IS NULL OR v_recipient = '' THEN
    RETURN; -- no administrator recipient resolvable — no email possible
  END IF;
  IF p_template_alias IS NULL OR p_template_alias = '' THEN
    RAISE EXCEPTION 'enqueue_alert_email: a template alias is required';
  END IF;
  IF p_variables IS NULL OR jsonb_typeof(p_variables) <> 'object' THEN
    RAISE EXCEPTION 'enqueue_alert_email: template variables must be a JSON object';
  END IF;

  INSERT INTO public.alert_email_deliveries
    (id, alert_id, dedupe_key, recipient,
     template_alias, template_variables, idempotency_key, run_at)
  VALUES
    (v_id, p_alert_id, p_dedupe_key, v_recipient,
     p_template_alias, p_variables,
     'fusionone-alert-email:' || v_id,
     GREATEST(p_run_at, now()))
  ON CONFLICT (dedupe_key) DO UPDATE
     SET template_alias     = EXCLUDED.template_alias,
         template_variables = EXCLUDED.template_variables,
         idempotency_key    = public.alert_email_deliveries.idempotency_key,
         updated_at         = now()
   WHERE public.alert_email_deliveries.status = 'pending'
     AND public.alert_email_deliveries.attempts = 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enqueue_alert_email(text, uuid, text, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.enqueue_alert_email(text, uuid, text, jsonb, timestamptz) TO fusion_app;

-- The legacy subject/body enqueue signature is replaced by the template
-- contract above; historical migrations that called it stay immutable,
-- so the old signature must not linger as a callable dead path.
DROP FUNCTION IF EXISTS private.enqueue_alert_email(text, uuid, text, text, timestamptz);

-- ═══ 4. The bounded claim (fencing token = claimed_by + attempts) ═══════════

-- The claim's return shape changes with the template intent, so the
-- 0067 function is dropped and recreated (a CREATE OR REPLACE cannot
-- change a return type). Historical 0067 stays immutable history.
DROP FUNCTION IF EXISTS private.claim_due_alert_emails(text, integer, integer);

-- claim_due_alert_emails: the SKIP LOCKED bounded claim. The returned
-- attempts value is the FENCING TOKEN of this claim generation — the
-- caller must pass it back to complete_alert_email; a stale worker (an
-- expired, recovered and re-claimed delivery) can then never complete or
-- overwrite the newer claim's outcome.
--
-- Rows whose last attempt is beyond Resend's 24-hour idempotency window
-- are never claimed (a retry there is a NEW email, not a deduplicated
-- one) — recover_expired_alert_emails fails them for operator review.
CREATE OR REPLACE FUNCTION private.claim_due_alert_emails(
  p_worker        text,
  p_lease_seconds integer,
  p_batch         integer
)
RETURNS TABLE (id uuid, recipient text, template_alias text,
               template_variables jsonb, idempotency_key text,
               attempts integer, max_attempts integer, claim_expires_at timestamptz)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH due AS (
    SELECT id
      FROM public.alert_email_deliveries
     WHERE status = 'pending'
       AND run_at <= now()
       AND attempts < max_attempts
       AND (claimed_at IS NULL OR claimed_at > now() - interval '24 hours')
     ORDER BY run_at
     LIMIT GREATEST(1, LEAST(p_batch, 25))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.alert_email_deliveries d
     SET status = 'delivering',
         attempts = d.attempts + 1,
         claimed_by = p_worker,
         claimed_at = now(),
         claim_expires_at = now() + GREATEST(30, p_lease_seconds) * interval '1 second',
         updated_at = now()
    FROM due
   WHERE d.id = due.id
  RETURNING d.id, d.recipient, d.template_alias, d.template_variables,
            d.idempotency_key, d.attempts, d.max_attempts, d.claim_expires_at;
$$;

REVOKE EXECUTE ON FUNCTION private.claim_due_alert_emails(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.claim_due_alert_emails(text, integer, integer) TO fusion_app;

-- ═══ 5. The fenced, exhaustion-aware outcome ════════════════════════════════

-- complete_alert_email records the delivery outcome fenced to the exact
-- claim generation (claimed_by + attempts-at-claim):
--   'delivered' → terminal success: the provider acceptance id recorded;
--   'retry'     → transient failure: bounded exponential backoff
--                 (60s·2^attempt, capped 1h), extended to the provider's
--                 Retry-After when one was honored (p_retry_after_seconds,
--                 capped identically). EXHAUSTION-AWARE: when the attempt
--                 budget is spent the row goes terminal 'failed' — it can
--                 never return to an unclaimable pending state;
--   'fail'      → terminal failure (definite provider rejection).
CREATE OR REPLACE FUNCTION private.complete_alert_email(
  p_id                  uuid,
  p_worker              text,
  p_attempt             integer,
  p_outcome             text,
  p_provider_message_id text,
  p_retry_after_seconds integer,
  p_error               text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_outcome = 'delivered' THEN
    UPDATE public.alert_email_deliveries
       SET status = 'delivered',
           provider_message_id = p_provider_message_id,
           delivered_at = now(),
           claim_expires_at = NULL,
           last_error = NULL,
           updated_at = now()
     WHERE id = p_id
       AND status = 'delivering'
       AND claimed_by = p_worker
       AND attempts = p_attempt;
  ELSIF p_outcome = 'retry' THEN
    -- The exhaustion invariant: an attempt budget that is spent is
    -- terminal — never a return to an unclaimable pending state.
    IF p_attempt >= (SELECT max_attempts FROM public.alert_email_deliveries WHERE id = p_id) THEN
      UPDATE public.alert_email_deliveries
         SET status = 'failed',
             last_error = left(coalesce(p_error, '') || ' (retry budget exhausted)', 500),
             claim_expires_at = NULL,
             updated_at = now()
       WHERE id = p_id
         AND status = 'delivering'
         AND claimed_by = p_worker
         AND attempts = p_attempt;
      RETURN;
    END IF;
    UPDATE public.alert_email_deliveries
       SET status = 'pending',
           run_at = now() + LEAST(3600, GREATEST(
                      60 * power(2, greatest(p_attempt - 1, 0)),
                      GREATEST(coalesce(p_retry_after_seconds, 0), 0)
                    )) * interval '1 second',
           last_error = left(coalesce(p_error, ''), 500),
           claim_expires_at = NULL,
           updated_at = now()
     WHERE id = p_id
       AND status = 'delivering'
       AND claimed_by = p_worker
       AND attempts = p_attempt;
  ELSIF p_outcome = 'fail' THEN
    UPDATE public.alert_email_deliveries
       SET status = 'failed',
           last_error = left(coalesce(p_error, ''), 500),
           claim_expires_at = NULL,
           updated_at = now()
     WHERE id = p_id
       AND status = 'delivering'
       AND claimed_by = p_worker
       AND attempts = p_attempt;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.complete_alert_email(uuid, text, integer, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.complete_alert_email(uuid, text, integer, text, text, integer, text) TO fusion_app;

-- The legacy unfenced signature is replaced by the fenced contract above.
DROP FUNCTION IF EXISTS private.complete_alert_email(uuid, text, text, text);

-- ═══ 6. Lease recovery + the idempotency-window sweep ════════════════════════

CREATE OR REPLACE FUNCTION private.recover_expired_alert_emails()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_recovered integer;
  v_failed   integer;
  v_window   integer;
BEGIN
  -- A crashed worker's live claims return to pending (or fail on
  -- exhaustion), as before. claimed_at/claimed_by SURVIVE as the
  -- last-attempt witness (the payload-immutability and window evidence).
  UPDATE public.alert_email_deliveries
     SET status = 'pending',
         run_at = now(),
         claim_expires_at = NULL,
         updated_at = now()
   WHERE status = 'delivering'
     AND claim_expires_at < now()
     AND attempts < max_attempts;
  GET DIAGNOSTICS v_recovered = ROW_COUNT;

  UPDATE public.alert_email_deliveries
     SET status = 'failed',
         last_error = 'claim expired after the retry limit was reached',
         claim_expires_at = NULL,
         updated_at = now()
   WHERE status = 'delivering'
     AND claim_expires_at < now()
     AND attempts >= max_attempts;
  GET DIAGNOSTICS v_failed = ROW_COUNT;

  -- The idempotency-window sweep: a pending row whose last attempt is
  -- beyond Resend's 24-hour key retention cannot be retried under the
  -- same delivery identity without becoming a duplicate email — fail it
  -- for operator review instead of blindly re-sending.
  UPDATE public.alert_email_deliveries
     SET status = 'failed',
         last_error = 'idempotency window expired before the retry could run',
         updated_at = now()
   WHERE status = 'pending'
     AND attempts > 0
     AND claimed_at < now() - interval '24 hours';
  GET DIAGNOSTICS v_window = ROW_COUNT;

  RETURN v_recovered + v_failed + v_window;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.recover_expired_alert_emails() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.recover_expired_alert_emails() TO fusion_app;

-- ═══ 7. The due-work sweep: user-setup reminders (template intent) ══════════

-- APP_URL is passed by the Go worker (the configured application origin);
-- the title/message facts ride the account-setup-reminder template.
CREATE OR REPLACE FUNCTION private.enqueue_due_user_setup_emails(
  p_app_url text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_app_url IS NULL OR p_app_url = '' THEN
    RAISE EXCEPTION 'enqueue_due_user_setup_emails: the application URL is required';
  END IF;
  WITH due AS MATERIALIZED (
    SELECT a.id, a.context
      FROM public.alerts a
     WHERE a.alert_type = 'user_setup_pending'
       AND a.status = 'open'
       AND a.visible_at <= now()
       AND NOT EXISTS (
             SELECT 1 FROM public.alert_email_deliveries e
              WHERE e.dedupe_key = 'alert:' || a.id
           )
     ORDER BY a.visible_at
     LIMIT 50
  ),
  sent AS MATERIALIZED (
    SELECT private.enqueue_alert_email(
             'alert:' || d.id, d.id,
             'account-setup-reminder',
             jsonb_build_object(
               'APP_URL', p_app_url
             ),
             now()
           )
      FROM due d
  )
  SELECT count(*) INTO v_count FROM sent;

  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enqueue_due_user_setup_emails(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.enqueue_due_user_setup_emails(text) TO fusion_app;

-- The legacy no-argument signature is replaced by the origin-aware one.
DROP FUNCTION IF EXISTS private.enqueue_due_user_setup_emails();

-- ═══ 8. The messaging incident emails (template intent) ══════════════════════

-- maintain_message_job_alert_by_id's consolidated incident emails ride
-- the system-alert template. APP_URL is left to the published template's
-- configured fallback (this maintenance path has no origin knowledge by
-- design — the messaging runtime never sees the frontend origin).
CREATE OR REPLACE FUNCTION private.maintain_message_job_alert_by_id(
  p_job_id       uuid,
  p_enqueue_mail boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job        public.message_jobs;
  v_label      text;
  v_target     text;
  v_bucket     bigint;
  v_dedupe     text;
  v_run_at     timestamptz;
  v_count      integer;
  v_samples    text;
BEGIN
  SELECT jm.* INTO v_job FROM public.message_jobs jm WHERE jm.id = p_job_id;
  IF NOT FOUND THEN
    PERFORM private.resolve_alert('message_job_failed:'    || p_job_id, 'source_deleted');
    PERFORM private.resolve_alert('message_job_ambiguous:' || p_job_id, 'source_deleted');
    RETURN;
  END IF;

  -- Display target: the first available bill number (sale/purchase/
  -- proforma directly, receipt jobs via their payment's document).
  SELECT COALESCE(
           (SELECT s.bill_number FROM public.sales s
             WHERE s.id = v_job.sale_id),
           (SELECT pu.bill_number FROM public.purchases pu
             WHERE pu.id = v_job.purchase_id),
           (SELECT pf.bill_number FROM public.proforma_invoices pf
             WHERE pf.id = v_job.proforma_id),
           (SELECT s.bill_number
              FROM public.payments_in pi
              JOIN public.sales s ON s.id = pi.sale_id
             WHERE pi.id = v_job.payment_in_id),
           (SELECT pu.bill_number
              FROM public.payments_out po
              JOIN public.purchases pu ON pu.id = po.purchase_id
             WHERE po.id = v_job.payment_out_id)
         )
    INTO v_target;

  v_label := CASE v_job.job_type
               WHEN 'invoice_send'    THEN 'Invoice'
               WHEN 'reminder'        THEN 'Payment Reminder'
               WHEN 'receipt'         THEN 'Payment Receipt'
               WHEN 'statement'       THEN 'Payment Statement'
               WHEN 'payment_details' THEN 'Payment details'
               ELSE 'Message'
             END;

  IF v_job.status = 'failed' THEN
    PERFORM private.upsert_open_alert(
      'message_job_failed:' || v_job.id,
      'messaging', 'message_job_failed', 'failed-message-jobs',
      'message_job', v_job.id::text, NULL,
      'warning', NULL, NULL,
      now(),
      NULL,
      jsonb_build_object(
        'job_type',   v_job.job_type,
        'label',      v_label,
        'target',     v_target,
        'category',   v_job.last_error_category,
        'error_code', v_job.last_error_code,
        'error',      left(coalesce(v_job.last_error_message, ''), 300),
        'run_at',     to_char(v_job.run_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'),
        'attempts',   v_job.attempts
      ),
      'messages_page', NULL,
      1
    );

    IF p_enqueue_mail THEN
      -- Consolidated incident email: one per (error category, 15-minute
      -- window), message refreshed as failures accumulate; the individual
      -- alerts stay individual.
      v_bucket := floor(extract(epoch FROM now()) / 900)::bigint;
      v_dedupe := 'msgfail:' || coalesce(v_job.last_error_category, 'unknown') || ':' || v_bucket;
      v_run_at := to_timestamp((v_bucket + 1) * 900) + interval '60 seconds';

      SELECT count(*),
             (SELECT string_agg(t.target, ', ')
                FROM (SELECT a.context->>'target' AS target
                        FROM public.alerts a
                       WHERE a.group_key = 'failed-message-jobs'
                         AND a.status = 'open'
                         AND a.opened_at >= to_timestamp(v_bucket * 900)
                       ORDER BY a.opened_at DESC
                       LIMIT 5) t)
        INTO v_count, v_samples
        FROM public.alerts a
       WHERE a.group_key = 'failed-message-jobs'
         AND a.status = 'open'
         AND a.opened_at >= to_timestamp(v_bucket * 900);

      PERFORM private.enqueue_alert_email(
        v_dedupe, NULL,
        'system-alert',
        jsonb_build_object(
          'TITLE', 'FUSION ONE alert: ' || v_count || ' customer message' ||
                    CASE WHEN v_count = 1 THEN '' ELSE 's' END || ' failed delivery',
          'MESSAGE',
            v_count || ' customer message(s) failed WhatsApp delivery' ||
            CASE WHEN v_count = 1 THEN '' ELSE 's' END ||
            ' (category: ' || coalesce(v_job.last_error_category, 'unknown') || '). ' ||
            CASE WHEN v_samples IS NOT NULL AND v_samples <> ''
                   THEN 'Most recent: ' || v_samples || '. '
                 ELSE '' END ||
            'Open FUSION ONE and go to Messages to review and retry.'
        ),
        v_run_at
      );
    END IF;

  ELSIF v_job.status = 'ambiguous' THEN
    PERFORM private.upsert_open_alert(
      'message_job_ambiguous:' || v_job.id,
      'messaging', 'message_job_ambiguous', 'ambiguous-message-jobs',
      'message_job', v_job.id::text, NULL,
      'warning', NULL, NULL,
      now(),
      NULL,
      jsonb_build_object(
        'job_type',   v_job.job_type,
        'label',      v_label,
        'target',     v_target,
        'category',   v_job.last_error_category,
        'error_code', v_job.last_error_code,
        'error',      left(coalesce(v_job.last_error_message, ''), 300),
        'run_at',     to_char(v_job.run_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')
      ),
      'messages_page', NULL,
      1
    );

    IF p_enqueue_mail THEN
      v_bucket := floor(extract(epoch FROM now()) / 900)::bigint;
      v_dedupe := 'msgambiguous:' || v_bucket;
      v_run_at := to_timestamp((v_bucket + 1) * 900) + interval '60 seconds';

      SELECT count(*),
             (SELECT string_agg(t.target, ', ')
                FROM (SELECT a.context->>'target' AS target
                        FROM public.alerts a
                       WHERE a.group_key = 'ambiguous-message-jobs'
                         AND a.status = 'open'
                         AND a.opened_at >= to_timestamp(v_bucket * 900)
                       ORDER BY a.opened_at DESC
                       LIMIT 5) t)
        INTO v_count, v_samples
        FROM public.alerts a
       WHERE a.group_key = 'ambiguous-message-jobs'
         AND a.status = 'open'
         AND a.opened_at >= to_timestamp(v_bucket * 900);

      PERFORM private.enqueue_alert_email(
        v_dedupe, NULL,
        'system-alert',
        jsonb_build_object(
          'TITLE', 'FUSION ONE alert: ' || v_count || ' message delivery outcome unclear',
          'MESSAGE',
            v_count || ' WhatsApp message delivery outcome is ambiguous' ||
            CASE WHEN v_count = 1 THEN '' ELSE 's' END ||
            ' (delivery unconfirmed — Meta accepted or timed out without proof). ' ||
            CASE WHEN v_samples IS NOT NULL AND v_samples <> ''
                   THEN 'Most recent: ' || v_samples || '. '
                 ELSE '' END ||
            'Open FUSION ONE and go to Messages to verify before resending.'
        ),
        v_run_at
      );
    END IF;

  ELSE
    -- The job left the attention states: resolve whatever is open.
    PERFORM private.resolve_alert('message_job_failed:'    || v_job.id, 'job_left_failed');
    PERFORM private.resolve_alert('message_job_ambiguous:' || v_job.id, 'job_resolved');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_message_job_alert_by_id(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_message_job_alert_by_id(uuid, boolean) TO fusion_app;

-- ═══ 9. Authentication delivery reservation states ══════════════════════════

-- The durable OTP send reservation: a delivery row (and its challenge)
-- enter 'sending' at reservation time and resolve to 'sent'/'failed' at
-- finalization. The cooldown reads attempted_at regardless of status, so
-- an in-flight or crashed reservation still enforces the window.
ALTER TABLE public.auth_challenges
    DROP CONSTRAINT auth_challenges_delivery_status_check;
ALTER TABLE public.auth_challenges
    ADD CONSTRAINT auth_challenges_delivery_status_check
    CHECK (delivery_status IN ('pending','sending','sent','failed'));

ALTER TABLE public.auth_challenge_deliveries
    DROP CONSTRAINT auth_challenge_deliveries_status_check;
ALTER TABLE public.auth_challenge_deliveries
    ADD CONSTRAINT auth_challenge_deliveries_status_check
    CHECK (status IN ('sending','sent','failed'));

-- Legacy rows in 'pending' (never delivered under the old pre-send model)
-- resolve honestly to 'failed'.
UPDATE public.auth_challenges
   SET delivery_status = 'failed'
 WHERE delivery_status = 'pending';
