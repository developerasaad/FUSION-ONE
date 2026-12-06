-- ============================================================
-- FUSIONONE — 0034 DB-time job poking
-- ============================================================
-- Client-generated run_at timestamps (new Date().toISOString()) drift from
-- the database clock (observed ±3s between the app host and Supabase),
-- which can place a due-now job briefly in the DB's future — the claim
-- scan (run_at <= now()) then misses it. Every due-now transition now uses
-- the DATABASE clock.

CREATE OR REPLACE FUNCTION public.poke_message_job(
  p_job_id uuid,
  p_trigger text DEFAULT NULL
) RETURNS public.message_jobs
LANGUAGE plpgsql AS $$
DECLARE
  j public.message_jobs;
BEGIN
  IF p_trigger IS NOT NULL AND p_trigger NOT IN ('manual', 'automatic', 'system') THEN
    RAISE EXCEPTION 'invalid trigger source: %', p_trigger;
  END IF;
  UPDATE public.message_jobs
     SET run_at = now(),
         trigger_source = COALESCE(p_trigger, trigger_source),
         updated_at = now()
   WHERE id = p_job_id AND status = 'pending'
   RETURNING * INTO j;
  RETURN j;
END;
$$;

COMMENT ON FUNCTION public.poke_message_job(uuid, text) IS
  'Pull a PENDING job due-now using the DATABASE clock (client clocks drift). Service-role only.';

REVOKE EXECUTE ON FUNCTION public.poke_message_job(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.poke_message_job(uuid, text) TO service_role;
