-- ─────────────────────────────────────────────────────────────────────────────
-- 0065 — Final authentication cleanup: retire the link-based recovery
-- machinery and the pre-MFA session population.
--
-- This is the cutover migration for the canonical authentication system:
--   1. every still-live session minted by the retired password-only login
--      (auth_method NULL) is revoked — those users sign in again through
--      the mandatory password + OTP MFA flow;
--   2. auth_tokens (the single-use hashed activation/reset link tokens)
--      is dropped: password recovery is OTP-only, onboarding is OTP-only,
--      contact verification is OTP-only — there are no authentication
--      links anywhere;
--   3. the retention function is renamed to its canonical name
--      (cleanup_auth_transactions); the auth_v2-named original is
--      dropped.
--
-- Idempotent: every statement guards with IF EXISTS / null-guarded
-- updates.

-- ═══ 1. Revoke the pre-MFA session population ═════════════════════════════════

UPDATE public.app_sessions
   SET revoked_at = now(), revoked_reason = 'mfa_cutover'
 WHERE revoked_at IS NULL AND auth_method IS NULL;

-- ═══ 2. Drop the link-based recovery token table ═════════════════════════════

-- The policies, indexes, and fusion_app grants attached to the table are
-- dropped with it. No runtime code references it anymore.
DROP TABLE IF EXISTS public.auth_tokens;

-- ═══ 3. Canonical retention function name ════════════════════════════════════

CREATE OR REPLACE FUNCTION public.cleanup_auth_transactions(older_than timestamptz DEFAULT now() - interval '1 day')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    removed integer;
BEGIN
    DELETE FROM public.auth_transactions
     WHERE (completed_at IS NOT NULL AND completed_at < older_than)
        OR (cancelled_at IS NOT NULL AND cancelled_at < older_than)
        OR (expires_at < older_than);
    GET DIAGNOSTICS removed = ROW_COUNT;
    RETURN removed;
END;
$$;

GRANT EXECUTE ON FUNCTION public.cleanup_auth_transactions(timestamptz) TO fusion_app;

DROP FUNCTION IF EXISTS public.cleanup_auth_v2(timestamptz);
