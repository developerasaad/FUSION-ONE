-- ─────────────────────────────────────────────────────────────────────────────
-- 0066 — Canonical authentication model: delivery attempts + recent
-- verification + preferred-channel invariant
--
-- Final authentication architecture (canonical mandate):
--   1. auth_challenge_deliveries — provider-level delivery history, ONE
--      challenge may be delivered through MANY transports (the SAME active
--      code through email and WhatsApp). Never stores the OTP; challenge
--      verification never depends on delivery rows.
--   2. app_sessions.recent_verification_at — server-authoritative recent
--      proof of identity (login MFA initializes it; later identity
--      verification refreshes it). Sensitive security operations require
--      it fresh; the backend owns the decision.
--   3. users preferred-channel invariant — a WhatsApp preference can never
--      survive without a verified phone (transactional DB truth).
--
-- Additive + constraint tightening; no data loss. Existing sessions'
-- recent verification is backfilled from their login MFA verification
-- (that proof IS the most recent identity verification for them).

-- ═══ 1. auth_challenge_deliveries ═══════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.auth_challenge_deliveries (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    challenge_id        uuid NOT NULL REFERENCES public.auth_challenges(id) ON DELETE CASCADE,
    -- transport: email / whatsapp / development (the dev capture delivery).
    transport           text NOT NULL CHECK (transport IN ('email', 'whatsapp', 'development')),
    destination_masked  text NOT NULL,
    -- Provider acceptance token (Brevo/WhatsApp message id); never the OTP.
    provider_message_id text,
    -- Attempted → accepted lifecycle for delivery telemetry.
    attempted_at        timestamptz NOT NULL DEFAULT now(),
    accepted_at         timestamptz,
    status              text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'failed')),
    -- Safe failure classification (provider error kind; no provider text).
    failure             text
);

CREATE INDEX IF NOT EXISTS auth_challenge_deliveries_challenge_idx
    ON public.auth_challenge_deliveries (challenge_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_challenge_deliveries TO fusion_app;

ALTER TABLE public.auth_challenge_deliveries ENABLE ROW LEVEL SECURITY;

CREATE POLICY auth_challenge_deliveries_app_access ON public.auth_challenge_deliveries
    FOR ALL TO fusion_app USING (true) WITH CHECK (true);

-- ═══ 2. app_sessions recent verification ════════════════════════════════════

ALTER TABLE public.app_sessions
    ADD COLUMN IF NOT EXISTS recent_verification_at timestamptz;

-- Backfill: for live sessions the login MFA proof is the most recent
-- identity verification (step-up refreshes it from now on).
UPDATE public.app_sessions
   SET recent_verification_at = mfa_verified_at
 WHERE recent_verification_at IS NULL
   AND mfa_verified_at IS NOT NULL;

-- ═══ 3. preferred-channel invariant ═════════════════════════════════════════

-- Normalize any legacy row that would violate the invariant (preference
-- atomically falls back to email), then pin it transactionally: a
-- WhatsApp preference REQUIRES a verified phone on the same row.
UPDATE public.users
   SET preferred_mfa_channel = 'email'
 WHERE preferred_mfa_channel = 'whatsapp'
   AND (phone_number IS NULL OR phone_verified_at IS NULL);

ALTER TABLE public.users
    DROP CONSTRAINT IF EXISTS users_preferred_mfa_requires_verified_phone;
ALTER TABLE public.users
    ADD CONSTRAINT users_preferred_mfa_requires_verified_phone CHECK (
        preferred_mfa_channel IS DISTINCT FROM 'whatsapp'
        OR (phone_number IS NOT NULL AND phone_verified_at IS NOT NULL)
    );
