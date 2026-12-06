-- ============================================================
-- FUSIONONE — 0032 Service-role trigger execution grants
-- ============================================================
-- The backend's service-role client (system-owned message state, webhook
-- processing, integration tooling) must be able to write through the
-- private-schema trigger functions when it performs privileged inserts
-- (test fixtures, system maintenance). The service role is already the
-- server-side trust boundary (secret key, RLS bypass), so granting EXECUTE
-- on the private trigger functions is consistent with its privileges.

-- Collect every trigger function in the private schema and grant EXECUTE.
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT DISTINCT p.oid AS fn_oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_trigger g
      JOIN pg_proc p ON p.oid = g.tgfoid
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'private' AND NOT g.tgisinternal
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION private.%I(%s) TO service_role', fn.proname, fn.args);
  END LOOP;
END;
$$;
