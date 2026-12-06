-- ─────────────────────────────────────────────────────────────────────────────
-- 0037 — Worker eligibility, retry bounds, deterministic scheduling.
--
-- The next-phase reliability migration (final architecture plan §20/§50):
-- makes the durable job lifecycle itself enforce the invariants that were
-- previously trusted to worker-side discipline:
--
--   1. claim_due_message_jobs never claims an exhausted pending job
--      (attempts < max_attempts becomes an authoritative claim filter);
--   2. complete_message_job terminates 'retry' at the budget
--      (attempts >= max_attempts → terminal failed / RETRY_EXHAUSTED —
--      no infinite automatic retries), and gains a 'release' outcome that
--      returns a job to pending WITHOUT consuming the claim's attempt
--      (worker-wide failures: runtime-invariant META_NOT_CONFIGURED after
--      an eligible start, definitive provider-wide authentication
--      rejections — the job is not at fault and must be preserved);
--   3. recover_expired_message_jobs labels budget-exhaustion terminally
--      failed rows with the exact retry_exhausted error facts;
--   4. advance_message_delivery clamps the next reminder chain step to
--      database time: run_at = GREATEST(event time, now()) + frequency —
--      a delayed/backdated webhook can never schedule an immediately-due
--      duplicate reminder;
--   5. the message_integration telemetry singleton is re-ensured (drift
--      repair for databases where the row was removed after 0036);
--   6. proven-dead webhook inbox residue is removed: the record_webhook_event
--      RPC (bypassed by the live direct batched INSERT in intake.ts — zero
--      callers verified) and the never-written 'skipped' inbox status value.
--
-- No business schema changes. No Production migration (TEST/current version
-- only). RLS and the supabase_realtime publication are untouched.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1. Claim filter: exhausted pending jobs are unclaimable ─────────────────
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
       AND c.attempts < c.max_attempts
       AND (p_job_id IS NULL OR c.id = p_job_id)
     ORDER BY c.run_at
     LIMIT GREATEST(1, LEAST(p_batch_size, 25))
     FOR UPDATE SKIP LOCKED
  )
  RETURNING j.*;
$$;

COMMENT ON FUNCTION public.claim_due_message_jobs(text,int,int,uuid) IS
  'Atomically claim due PENDING jobs (FOR UPDATE SKIP LOCKED). Only jobs inside the automatic retry budget (attempts < max_attempts) are claimable; owner-confirmed retry_message_job is the one path that resets the budget.';

-- ─── 2. complete_message_job: retry bound + release outcome ──────────────────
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
  IF p_outcome NOT IN ('submitted', 'success', 'retry', 'fail', 'cancel', 'ambiguous', 'release') THEN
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
  ELSIF p_outcome = 'release' THEN
    -- Worker-wide condition (runtime invariant or definitive provider-wide
    -- authentication failure): THIS JOB IS NOT AT FAULT. Return it to
    -- pending, due now, and roll back the claim's attempt increment so the
    -- full automatic budget survives; the durable error facts record the
    -- exact condition for operators.
    UPDATE public.message_jobs SET
      status = 'pending',
      run_at = now(),
      attempts = GREATEST(j.attempts - 1, 0),
      claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
      last_error_category = COALESCE(p_error_category, 'runtime_invariant'),
      last_error_code = p_error_code,
      last_error_message = p_error_message,
      updated_at = now()
    WHERE id = p_job_id;
  ELSIF p_outcome = 'retry' THEN
    IF j.attempts >= j.max_attempts THEN
      -- Authoritative budget bound: the automatic retry system may NEVER
      -- retry past max_attempts (only the owner-confirmed retry_message_job
      -- path intentionally resets the budget).
      UPDATE public.message_jobs SET
        status = 'failed', completed_at = now(),
        claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
        last_error_category = 'retry_exhausted',
        last_error_code = 'RETRY_EXHAUSTED',
        last_error_message = COALESCE(
          p_error_message,
          'The message reached the automatic retry limit.'),
        updated_at = now()
      WHERE id = p_job_id;
    ELSE
      UPDATE public.message_jobs SET
        status = 'pending',
        run_at = now() + make_interval(secs => LEAST(3600::double precision, 60 * power(2, GREATEST(j.attempts - 1, 0)))),
        claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL,
        last_error_category = p_error_category,
        last_error_code = p_error_code,
        last_error_message = p_error_message,
        updated_at = now()
      WHERE id = p_job_id;
    END IF;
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
      WHEN 'retry' THEN CASE WHEN j.attempts >= j.max_attempts THEN 'failed' ELSE 'pending' END
      WHEN 'release' THEN 'pending'
      WHEN 'ambiguous' THEN 'ambiguous'
      WHEN 'fail' THEN 'failed'
      ELSE 'cancelled'
    END
  );
END;
$$;

COMMENT ON FUNCTION public.complete_message_job(uuid,text,text,text,text) IS
  'Persist a job execution outcome: submitted→awaiting_delivery, success, retry (bounded by max_attempts — exhausted retries terminate as failed/RETRY_EXHAUSTED), release (worker-wide failure: back to pending with the claim attempt rolled back — the job is preserved), fail, cancel, ambiguous (no auto retry).';

-- ─── 3. Lease-expiry recovery: exact exhaustion error facts ──────────────────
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
    last_error_category = CASE
      WHEN j.id IN (SELECT job_id FROM in_flight) THEN 'ambiguous'
      WHEN j.attempts >= j.max_attempts THEN 'retry_exhausted'
      ELSE j.last_error_category
    END,
    last_error_code = CASE
      WHEN j.id IN (SELECT job_id FROM in_flight) THEN j.last_error_code
      WHEN j.attempts >= j.max_attempts THEN 'RETRY_EXHAUSTED'
      ELSE j.last_error_code
    END,
    last_error_message = CASE
      WHEN j.id IN (SELECT job_id FROM in_flight)
        THEN 'claim expired with an in-flight provider attempt — ambiguous (possible Meta acceptance before crash)'
      WHEN j.attempts >= j.max_attempts
        THEN 'claim expired after the automatic retry limit was reached'
      ELSE 'claim expired before completion (worker crash or stall) — recovered'
    END,
    updated_at = now()
  FROM (
    SELECT id FROM expired
  ) ex
  WHERE j.id = ex.id
  RETURNING j.id, j.status, j.attempts;
$$;

-- ─── 4. Reminder chain: database-time authority (never schedule the past) ────
-- The next reminder's run_at uses GREATEST(effective event time, database
-- now()) + frequency: a delayed/backdated delivered callback can no longer
-- create an immediately-due duplicate reminder.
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
          -- Database time is the scheduling authority: the effective base is
          -- MAX(valid provider event time, database now()) so a delayed
          -- callback can never produce an already-due next reminder.
          INSERT INTO public.message_jobs (job_type, trigger_source, sale_id, run_at)
          VALUES ('reminder', 'system', v_job.sale_id,
                  GREATEST(v_ts, now()) + make_interval(days => v_cfg.frequency_days))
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

-- ─── 5. Telemetry singleton drift repair ─────────────────────────────────────
-- Re-ensure the row (0036 created it; deleted rows made the
-- last_webhook_at/last_successful_send_at updates silent no-ops until now).
-- The backend runtime also re-ensures it at every boot.
INSERT INTO public.message_integration (singleton) VALUES (1)
  ON CONFLICT (singleton) DO NOTHING;

-- ─── 6. Dead webhook inbox residue removal ───────────────────────────────────
-- record_webhook_event: zero live callers (the runtime's intake performs a
-- direct batched INSERT ... ON CONFLICT (dedupe_key) DO NOTHING over the
-- trusted pool — verified across backend/src). Grants die with the function.
DROP FUNCTION IF EXISTS public.record_webhook_event(text, text, text, text, text, jsonb);

-- 'skipped' inbox status: never written by any code path (statuses actually
-- written: received/processing/processed/failed). Remove it from the CHECK.
ALTER TABLE public.message_webhook_events
  DROP CONSTRAINT IF EXISTS message_webhook_events_status_check;
ALTER TABLE public.message_webhook_events
  ADD CONSTRAINT message_webhook_events_status_check
  CHECK (status IN ('received', 'processing', 'processed', 'failed'));

COMMENT ON CONSTRAINT message_webhook_events_status_check ON public.message_webhook_events IS
  'Inbox lifecycle: received → processing → processed | failed (claimed rows recover via lease expiry).';

-- PostgREST schema cache reload (dropped function + changed constraint).
NOTIFY pgrst, 'reload schema';
