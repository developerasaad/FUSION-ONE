-- ─────────────────────────────────────────────────────────────────────────────
-- 0074 — Link-free alert email contracts + the outbox idempotency and
-- outcome-semantics corrections.
--
-- THE CANONICAL MIGRATION CHAIN IS THE AUTHORITY: this migration enacts the
-- final link-free six-template email contracts inside the durable outbox and
-- fixes the two confirmed reliability defects of 0072:
--
-- DEFECT 1 — THE IDEMPOTENCY WINDOW ANCHOR: claim_due_alert_emails overwrote
-- claimed_at on EVERY claim, so the 24-hour window predicates measured
-- since the LAST attempt, not the FIRST — a retried-every-few-hours delivery
-- could stay forever inside a window whose first attempt long crossed
-- Resend's documented 24-hour key retention, and the eventual same-key
-- resend would silently become a duplicate email. The fix:
--   * first_attempted_at (IMMUTABLE): set once at the FIRST claim, never
--     advanced; all window predicates anchor to it;
--   * the effective window is 23 hours (one hour of safety margin inside
--     the provider's 24-hour retention so a request can never straddle
--     the deadline mid-flight);
--   * the deadline is enforced at CLAIM time and re-verified by the worker
--     BEFORE submission.
--   Previously attempted rows without reliable first-attempt evidence
--   (attempts > 1, where claimed_at is only the latest claim) are
--   quarantined conservatively — no timestamp is fabricated or inferred
--   from the latest claim, and nothing uncertain is auto-resent.
--
-- DEFECT 2 — OUTCOME VOCABULARY: status 'delivered' claimed inbox delivery
-- while it only ever recorded provider ACCEPTANCE. The truthful states are:
--   accepted  (confirmed provider acceptance, with the provider id),
--   failed    (definite permanent rejection, or definite rejection with an
--              exhausted budget, or a definitely-refused row whose window
--              expired),
--   pending   (retryable within the safe window),
--   quarantined (uncertain acceptance with an exhausted budget, uncertain
--              acceptance outside the idempotency window, or an
--              incompatible/ambiguous historical payload — operator review
--              is the only exit; never auto-resent),
--   delivering (claimed, lease-held, in flight).
-- delivered_at is renamed accepted_at (the acceptance witness).
-- uncertain_attempt tracks whether ANY previous attempt remains unresolved:
-- a later definite error never erases an earlier potentially accepted
-- request unless authoritative provider evidence resolves it.
--
-- LINK-FREE CONTRACTS: the six templates carry no APP_URL variable, no
-- links, no buttons. The outbox's own due-work sweep loses its application
-- URL parameter entirely, and the administrator-facing pending-account
-- oversight notification uses system-alert (TITLE/MESSAGE incident facts)
-- instead of the end-user-facing account-setup-reminder template — the
-- recipient-policy mismatch is corrected. Existing intent rows are
-- converted SAFELY:
--   * pending, never attempted → converted to the final link-free contract
--     (unattempted rows may refresh their payload: the idempotency key was
--     never submitted);
--   * previously attempted rows with incompatible (APP_URL) payloads →
--     quarantined (the payload is immutable once attempted);
--   * in-flight rows at cutover → quarantined (an unresolved attempt);
--   * accepted/failed/quarantined history → preserved as evidence.
--
-- AUTH MODEL: RLS posture unchanged; the private.* helpers keep
-- SECURITY DEFINER + SET search_path = '' with fusion_app-only execution.
-- Historical applied migrations are immutable — 0067/0072 function bodies
-- are superseded here by the new numbered forward migration only.
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. The cutover of existing outbox rows (order matters) ═════════════════

-- 1a. In-flight deliveries: the attempt is unresolved (a lease-held send
-- whose outcome never landed) — quarantine; the operator reviews. Never
-- auto-resend an uncertain acceptance.
UPDATE public.alert_email_deliveries
   SET status = 'quarantined',
       last_error = 'in flight at the link-free outbox cutover — unresolved attempt; operator review required',
       claim_expires_at = NULL,
       updated_at = now()
 WHERE status = 'delivering';

-- 1b. Unattempted admin-oversight rows of the old sweep (dedupe 'alert:<id>'
-- resolving to a reconstructable open alert): convert to the truthful
-- system-alert recipient semantics with TITLE/MESSAGE incident facts.
UPDATE public.alert_email_deliveries e
   SET template_alias = 'system-alert',
       template_variables = jsonb_build_object(
           'TITLE', 'FUSION ONE alert: invited user has not completed account setup',
           'MESSAGE', 'The invited account ' || coalesce(a.context->>'email', '(unknown)') ||
               ' has not completed email verification and password setup within 7 days of provisioning. ' ||
               'Open FUSION ONE and go to Profile, then Team & access, to resend the invitation or remove the account.'
       ),
       updated_at = now()
  FROM public.alerts a
 WHERE e.status = 'pending'
   AND e.attempts = 0
   AND e.template_alias = 'account-setup-reminder'
   AND e.dedupe_key = 'alert:' || a.id::text
   AND a.context->>'email' IS NOT NULL;

-- 1b2. Unattempted admin-oversight rows whose alert context is no longer
-- reconstructable (the alert row is gone or carries no email fact): the
-- incident facts for the system-alert conversion cannot be rebuilt —
-- quarantine instead of fabricating content.
UPDATE public.alert_email_deliveries e
   SET status = 'quarantined',
       last_error = 'alert context no longer reconstructable — operator review required',
       updated_at = now()
 WHERE e.status = 'pending'
   AND e.attempts = 0
   AND e.template_alias = 'account-setup-reminder'
   AND e.dedupe_key LIKE 'alert:%'
   AND NOT EXISTS (
         SELECT 1 FROM public.alerts a
          WHERE e.dedupe_key = 'alert:' || a.id::text
            AND a.context->>'email' IS NOT NULL
       );

-- 1c. Remaining unattempted pending rows with an APP_URL-only variable set:
-- the link-free conversion is exact ({} for the three setup/reset
-- templates; drop APP_URL for the alert templates that already carry
-- TITLE + MESSAGE).
UPDATE public.alert_email_deliveries
   SET template_variables = '{}'::jsonb,
       updated_at = now()
 WHERE status = 'pending'
   AND attempts = 0
   AND template_alias IN ('account-setup', 'account-setup-reminder', 'password-reset-notification')
   AND template_variables = jsonb_build_object('APP_URL', template_variables->'APP_URL');

UPDATE public.alert_email_deliveries
   SET template_variables = template_variables - 'APP_URL',
       updated_at = now()
 WHERE status = 'pending'
   AND attempts = 0
   AND template_alias IN ('security-alert', 'system-alert')
   AND template_variables ?& ARRAY['TITLE', 'MESSAGE']
   AND template_variables ? 'APP_URL';

-- 1d. Previously attempted pending rows with incompatible payloads: the
-- attempted payload is immutable; a link-free template cannot render it —
-- quarantine.
UPDATE public.alert_email_deliveries
   SET status = 'quarantined',
       last_error = 'previously attempted payload is incompatible with the link-free template contract — operator review required',
       updated_at = now()
 WHERE status = 'pending'
   AND attempts > 0
   AND template_variables ? 'APP_URL';

-- 1e. Previously attempted pending rows without reliable first-attempt
-- evidence (attempts > 1: claimed_at is only the LATEST claim): quarantine
-- conservatively — the first attempt may already be outside the provider's
-- idempotency retention, and no timestamp is fabricated.
UPDATE public.alert_email_deliveries
   SET status = 'quarantined',
       last_error = 'no reliable first-attempt evidence (multiple attempts) — operator review required before any resend',
       updated_at = now()
 WHERE status = 'pending'
   AND attempts > 1;

-- 1f. Any remaining unattempted row that still does not satisfy a known
-- final contract (unknown alias, missing/extra variables): quarantine.
UPDATE public.alert_email_deliveries
   SET status = 'quarantined',
       last_error = 'unattempted intent does not match any final link-free template contract — operator review required',
       updated_at = now()
 WHERE status = 'pending'
   AND attempts = 0
   AND NOT (
       (template_alias IN ('account-setup', 'account-setup-reminder', 'password-reset-notification')
            AND template_variables = '{}'::jsonb)
       OR (template_alias IN ('security-alert', 'system-alert')
            AND template_variables ?& ARRAY['TITLE', 'MESSAGE']
            AND jsonb_typeof(template_variables->'TITLE') = 'string'
            AND jsonb_typeof(template_variables->'MESSAGE') = 'string'
            AND char_length(template_variables->>'TITLE') BETWEEN 1 AND 200
            AND char_length(template_variables->>'MESSAGE') BETWEEN 1 AND 4000)
   );

-- ═══ 2. The immutable first-attempt witness + uncertainty flag ══════════════

ALTER TABLE public.alert_email_deliveries
    ADD COLUMN first_attempted_at timestamptz,
    ADD COLUMN uncertain_attempt boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.alert_email_deliveries.first_attempted_at IS
    'IMMUTABLE first external-submission attempt time (set at the first claim, never advanced) — the anchor for the provider idempotency window.';
COMMENT ON COLUMN public.alert_email_deliveries.uncertain_attempt IS
    'True when any previous attempt remains unresolved (potentially accepted) — a later definite error does not erase it; quarantined on exhaustion or window expiry.';

-- Backfill the reliable evidence only: rows with exactly ONE attempt have
-- claimed_at == that single attempt's time. Multi-attempt rows were
-- quarantined above (no inference). Never-attempted rows keep NULL until
-- their first claim sets it.
UPDATE public.alert_email_deliveries
   SET first_attempted_at = claimed_at
 WHERE attempts = 1
   AND claimed_at IS NOT NULL
   AND first_attempted_at IS NULL;

-- ═══ 3. Truthful outcome vocabulary ═════════════════════════════════════════

-- Provider acceptance is NOT inbox delivery: delivered_at becomes
-- accepted_at and the status value 'delivered' becomes 'accepted'. The
-- constraint swap is ordered drop → rename → re-add (the intermediate
-- value change would violate the old check; the new check would reject
-- the old value).
ALTER TABLE public.alert_email_deliveries
    RENAME COLUMN delivered_at TO accepted_at;
ALTER TABLE public.alert_email_deliveries
    DROP CONSTRAINT alert_email_deliveries_status_check;
UPDATE public.alert_email_deliveries
   SET status = 'accepted'
 WHERE status = 'delivered';
ALTER TABLE public.alert_email_deliveries
    ADD CONSTRAINT alert_email_deliveries_status_check
    CHECK (status IN ('pending', 'delivering', 'accepted', 'failed', 'quarantined'));

-- ═══ 4. The bounded claim: immutable first-attempt anchor ═══════════════════

DROP FUNCTION IF EXISTS private.claim_due_alert_emails(text, integer, integer);

-- claim_due_alert_emails: the SKIP LOCKED bounded claim. The returned
-- attempts value is the FENCING TOKEN of this claim generation. The claim:
--   * anchors first_attempted_at (set once at the FIRST claim — never
--     advanced on retries: the idempotency window measures from the first
--     external submission, not from the latest claim);
--   * refuses rows whose first attempt is beyond the effective window
--     (23h — one hour of safety margin inside the provider's 24-hour key
--     retention, so a request can never straddle the deadline mid-flight).
CREATE OR REPLACE FUNCTION private.claim_due_alert_emails(
  p_worker        text,
  p_lease_seconds integer,
  p_batch         integer
)
RETURNS TABLE (id uuid, recipient text, template_alias text,
               template_variables jsonb, idempotency_key text,
               attempts integer, max_attempts integer,
               first_attempted_at timestamptz, claim_expires_at timestamptz)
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
       AND (first_attempted_at IS NULL
            OR first_attempted_at > now() - interval '23 hours')
     ORDER BY run_at
     LIMIT GREATEST(1, LEAST(p_batch, 25))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.alert_email_deliveries d
     SET status = 'delivering',
         attempts = d.attempts + 1,
         claimed_by = p_worker,
         claimed_at = now(),
         first_attempted_at = coalesce(d.first_attempted_at, now()),
         claim_expires_at = now() + GREATEST(30, p_lease_seconds) * interval '1 second',
         updated_at = now()
    FROM due
   WHERE d.id = due.id
  RETURNING d.id, d.recipient, d.template_alias, d.template_variables,
            d.idempotency_key, d.attempts, d.max_attempts,
            d.first_attempted_at, d.claim_expires_at;
$$;

REVOKE EXECUTE ON FUNCTION private.claim_due_alert_emails(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.claim_due_alert_emails(text, integer, integer) TO fusion_app;

-- ═══ 5. The fenced outcome recordation ═══════════════════════════════════════

DROP FUNCTION IF EXISTS private.complete_alert_email(uuid, text, integer, text, text, integer, text);

-- complete_alert_email records the outcome fenced to the exact claim
-- generation (claimed_by + attempts-at-claim):
--   'accepted'        → terminal: the provider ACCEPTED (acceptance id
--                        recorded; acceptance is NOT inbox delivery);
--   'retry'           → definite transient refusal (rate/quota/network-
--                        definite classes): bounded exponential backoff
--                        (60s·2^attempt capped 1h, extended to the
--                        provider's Retry-After); exhaustion-aware;
--   'retry_uncertain'  → UNCERTAIN outcome (timeout / interrupted request /
--                        malformed success): same backoff, and
--                        uncertain_attempt latches TRUE — the unresolved
--                        attempt is never erased by later definite errors;
--                        exhaustion with uncertainty → QUARANTINED;
--   'fail'            → terminal definite rejection;
--   'window_expired'  → the worker re-verified the idempotency deadline
--                        before submission and found it gone: terminal,
--                        quarantined when uncertainty exists (or when the
--                        first-attempt witness is missing), failed
--                        otherwise.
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
DECLARE
  v_max        integer;
  v_uncertain  boolean;
BEGIN
  SELECT max_attempts, uncertain_attempt INTO v_max, v_uncertain
    FROM public.alert_email_deliveries WHERE id = p_id;

  IF p_outcome = 'accepted' THEN
    UPDATE public.alert_email_deliveries
       SET status = 'accepted',
           provider_message_id = p_provider_message_id,
           accepted_at = now(),
           claim_expires_at = NULL,
           last_error = NULL,
           updated_at = now()
     WHERE id = p_id
       AND status = 'delivering'
       AND claimed_by = p_worker
       AND attempts = p_attempt;

  ELSIF p_outcome IN ('retry', 'retry_uncertain') THEN
    -- The exhaustion invariant: a spent attempt budget is terminal.
    -- With UNCERTAINTY latched, the unresolved acceptance goes to
    -- operator review instead of a duplicate-risk resend.
    IF p_attempt >= v_max THEN
      UPDATE public.alert_email_deliveries
         SET status = CASE WHEN (v_uncertain OR p_outcome = 'retry_uncertain')
                          THEN 'quarantined' ELSE 'failed' END,
             last_error = left(coalesce(p_error, '') ||
                 CASE WHEN (v_uncertain OR p_outcome = 'retry_uncertain')
                      THEN ' (retry budget exhausted with an unresolved attempt — operator review required)'
                      ELSE ' (retry budget exhausted)' END, 500),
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
           uncertain_attempt = (v_uncertain OR p_outcome = 'retry_uncertain'),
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

  ELSIF p_outcome = 'window_expired' THEN
    UPDATE public.alert_email_deliveries
       SET status = CASE WHEN (v_uncertain OR first_attempted_at IS NULL)
                          THEN 'quarantined' ELSE 'failed' END,
           last_error = CASE WHEN (v_uncertain OR first_attempted_at IS NULL)
                          THEN 'idempotency window expired with an unresolved earlier attempt — operator review required'
                          ELSE 'idempotency window expired; no acceptance was ever recorded' END,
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

-- ═══ 6. Lease recovery + the first-attempt-anchored window sweep ═════════════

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
  -- exhaustion). first_attempted_at / uncertain_attempt SURVIVE — the
  -- immutable first-attempt witness and the uncertainty latch are exactly
  -- what a later retry decision needs.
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
     SET status = CASE WHEN uncertain_attempt THEN 'quarantined' ELSE 'failed' END,
         last_error = CASE WHEN uncertain_attempt
                       THEN 'claim expired after the retry limit was reached with an unresolved attempt — operator review required'
                       ELSE 'claim expired after the retry limit was reached' END,
         claim_expires_at = NULL,
         updated_at = now()
   WHERE status = 'delivering'
     AND claim_expires_at < now()
     AND attempts >= max_attempts;
  GET DIAGNOSTICS v_failed = ROW_COUNT;

  -- The idempotency-window sweep, anchored to the IMMUTABLE first attempt
  -- (23h effective window — one hour of safety margin inside the
  -- provider's 24-hour key retention). A pending row whose FIRST attempt
  -- is beyond the window cannot be retried under the same delivery
  -- identity without becoming a duplicate email: with uncertainty
  -- latched it is quarantined for operator review; a definitely-refused
  -- row (no acceptance ever recorded) fails honestly. A missing
  -- first-attempt witness on an attempted row is handled conservatively.
  UPDATE public.alert_email_deliveries
     SET status = CASE WHEN (uncertain_attempt OR first_attempted_at IS NULL)
                        THEN 'quarantined' ELSE 'failed' END,
         last_error = CASE WHEN (uncertain_attempt OR first_attempted_at IS NULL)
                        THEN 'idempotency window expired with an unresolved attempt — operator review required'
                        ELSE 'idempotency window expired before the retry could run' END,
         updated_at = now()
   WHERE status = 'pending'
     AND attempts > 0
     AND (first_attempted_at IS NULL
          OR first_attempted_at < now() - interval '23 hours');
  GET DIAGNOSTICS v_window = ROW_COUNT;

  RETURN v_recovered + v_failed + v_window;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.recover_expired_alert_emails() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.recover_expired_alert_emails() TO fusion_app;

-- ═══ 7. The link-free due-work sweep (no application URL) ═══════════════════

-- The old sweep required p_app_url and enqueued the END-USER-facing
-- account-setup-reminder template to the ADMINISTRATOR recipient. The
-- corrected contract: no parameter at all, and the oversight notification
-- is a system-alert with TITLE/MESSAGE incident facts (the recipient
-- policy, eligibility, scheduling and deduplication are unchanged).
DROP FUNCTION IF EXISTS private.enqueue_due_user_setup_emails(text);

CREATE OR REPLACE FUNCTION private.enqueue_due_user_setup_emails()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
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
             'system-alert',
             jsonb_build_object(
               'TITLE', 'FUSION ONE alert: invited user has not completed account setup',
               'MESSAGE', 'The invited account ' || coalesce(d.context->>'email', '(unknown)') ||
                 ' has not completed email verification and password setup within 7 days of provisioning. ' ||
                 'Open FUSION ONE and go to Profile, then Team & access, to resend the invitation or remove the account.'
             ),
             now()
           )
      FROM due d
  )
  SELECT count(*) INTO v_count FROM sent;

  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enqueue_due_user_setup_emails() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.enqueue_due_user_setup_emails() TO fusion_app;

-- ═══ 8. Retention follows the truthful vocabulary ═══════════════════════════

CREATE OR REPLACE FUNCTION private.cleanup_alert_retention()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_alerts    integer;
  v_outbox   integer;
BEGIN
  -- Resolved, non-sensitive alerts are archived 180 days after resolution
  -- (acknowledged ones are kept); sensitive-domain alerts are retained
  -- as audit history (the domain set matches the 0067 original).
  DELETE FROM public.alerts a
   WHERE a.status = 'resolved'
     AND a.resolved_at < now() - interval '180 days'
     AND a.domain NOT IN ('users', 'integrations')
     AND NOT EXISTS (
           SELECT 1 FROM public.alert_user_states s
            WHERE s.alert_id = a.id AND s.acknowledged_at IS NOT NULL
         );
  GET DIAGNOSTICS v_alerts = ROW_COUNT;

  -- Terminal outbox evidence (accepted/failed) is deleted after 90 days;
  -- quarantined rows are operator-review state and are never swept.
  DELETE FROM public.alert_email_deliveries e
   WHERE e.status IN ('accepted', 'failed')
     AND GREATEST(coalesce(e.accepted_at, e.updated_at), e.updated_at)
         < now() - interval '90 days';
  GET DIAGNOSTICS v_outbox = ROW_COUNT;

  RETURN v_alerts + v_outbox;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.cleanup_alert_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.cleanup_alert_retention() TO fusion_app;
