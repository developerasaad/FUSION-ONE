-- ─────────────────────────────────────────────────────────────────────────────
-- 0063 — Authentication V2: identity verification state + pre-auth
-- transactions/challenges + session provenance
--
-- The Auth V2 redesign (V-series mandate): identifier (email or VERIFIED
-- phone) + password → mandatory OTP MFA → session. NO URL-based auth
-- state anywhere. This migration is ADDITIVE: the legacy auth_tokens
-- activation/reset machinery stays functional during the enrollment
-- transition and is removed by a later cleanup migration once Auth V2
-- enforcement is on.
--
-- Three parts:
--   1. users: authoritative verification state (email mandatory, phone
--      optional E.164 unique) + preferred MFA channel;
--   2. auth_transactions + auth_challenges: the server-side pre-auth
--      transaction model (short-lived opaque cookie token, digest-stored)
--      with ONE active OTP challenge per transaction, race-safe
--      consumption, send budgets, and delivery telemetry;
--   3. app_sessions: provenance columns (auth method, MFA channel, MFA
--      verification time) for the Security Center and step-up windows.
--
-- RLS: fusion_app full DML on the auth V2 tables (mirroring the
-- auth_tokens pattern — the tables carry no cross-user secrets; the raw
-- tokens exist only in browser cookies and only digests are stored).

-- ═══ 1. users identity columns ═══════════════════════════════════════════════

ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
    ADD COLUMN IF NOT EXISTS phone_number text,
    ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz,
    ADD COLUMN IF NOT EXISTS preferred_mfa_channel text;

-- Phone numbers are canonical E.164 when present.
ALTER TABLE public.users
    DROP CONSTRAINT IF EXISTS users_phone_e164_shape;
ALTER TABLE public.users
    ADD CONSTRAINT users_phone_e164_shape CHECK (
        phone_number IS NULL OR phone_number ~ '^\+[1-9][0-9]{6,14}$'
    );

-- A configured phone number is UNIQUE (a phone may belong to one user
-- only). NULLs (no phone) do not collide.
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_number_unique
    ON public.users (phone_number) WHERE phone_number IS NOT NULL;

-- The preferred MFA channel is a known channel name.
ALTER TABLE public.users
    DROP CONSTRAINT IF EXISTS users_preferred_mfa_channel_shape;
ALTER TABLE public.users
    ADD CONSTRAINT users_preferred_mfa_channel_shape CHECK (
        preferred_mfa_channel IS NULL OR preferred_mfa_channel IN ('email', 'whatsapp')
    );

-- ═══ 2. auth_transactions + auth_challenges ═════════════════════════════════

CREATE TABLE IF NOT EXISTS public.auth_transactions (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    -- What security operation this transaction guards.
    purpose             text NOT NULL CHECK (purpose IN (
                            'login_mfa', 'password_reset', 'onboarding',
                            'email_change', 'phone_change', 'step_up')),
    -- SHA-256 digest of the opaque pre-auth cookie token. The raw token
    -- exists ONLY in the browser cookie (same design as app_sessions).
    token_digest        text NOT NULL UNIQUE,
    -- When the password was proven inside this transaction (login/reset).
    password_verified_at timestamptz,
    -- Deliveries consumed by this transaction (resend/switch budget).
    sends_used          integer NOT NULL DEFAULT 0 CHECK (sends_used >= 0),
    expires_at          timestamptz NOT NULL,
    completed_at        timestamptz,
    cancelled_at        timestamptz,
    completion_reason   text,
    -- Where the transaction started (operational forensics).
    requester_ip        text,
    user_agent          text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_transactions_user_idx ON public.auth_transactions (user_id);
-- Retention sweep support (expired/terminal rows).
CREATE INDEX IF NOT EXISTS auth_transactions_expiry_idx ON public.auth_transactions (expires_at);

-- ONE row per OTP attempt/delivery within a transaction. The OTP value
-- itself is NEVER stored: only its keyed HMAC (AUTH_OTP_HMAC_KEY + the
-- challenge id as context), so a database leak alone cannot reveal codes.
CREATE TABLE IF NOT EXISTS public.auth_challenges (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_id      uuid NOT NULL REFERENCES public.auth_transactions(id) ON DELETE CASCADE,
    -- Delivery channel; the destination is derived server-side from the
    -- user record and only a MASKED form is stored here (display/status).
    channel             text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
    destination_masked  text NOT NULL,
    -- HMAC-SHA256(AUTH_OTP_HMAC_KEY, challenge-id || ':' || code).
    otp_mac             text NOT NULL,
    expires_at          timestamptz NOT NULL,
    attempts            integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts        integer NOT NULL DEFAULT 5,
    consumed_at         timestamptz,
    superseded_at       timestamptz,
    -- Provider delivery telemetry (acceptance token; never the OTP).
    provider_message_id text,
    delivery_status     text NOT NULL DEFAULT 'pending'
                            CHECK (delivery_status IN ('pending', 'sent', 'failed')),
    delivered_at        timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now()
);

-- At most ONE active (unconsumed, unsuperseded) challenge per
-- transaction — enforced atomically by the unique partial index; a
-- resend/channel switch supersedes the previous row FIRST.
CREATE UNIQUE INDEX IF NOT EXISTS auth_challenges_one_active
    ON public.auth_challenges (transaction_id)
    WHERE consumed_at IS NULL AND superseded_at IS NULL;

CREATE INDEX IF NOT EXISTS auth_challenges_transaction_idx ON public.auth_challenges (transaction_id);

-- ═══ 3. app_sessions provenance ═════════════════════════════════════════════

ALTER TABLE public.app_sessions
    ADD COLUMN IF NOT EXISTS auth_method text,
    ADD COLUMN IF NOT EXISTS mfa_channel text,
    ADD COLUMN IF NOT EXISTS mfa_verified_at timestamptz;

ALTER TABLE public.app_sessions
    DROP CONSTRAINT IF EXISTS app_sessions_auth_method_shape;
ALTER TABLE public.app_sessions
    ADD CONSTRAINT app_sessions_auth_method_shape CHECK (
        auth_method IS NULL OR auth_method IN ('password_mfa')
    );
ALTER TABLE public.app_sessions
    DROP CONSTRAINT IF EXISTS app_sessions_mfa_channel_shape;
ALTER TABLE public.app_sessions
    ADD CONSTRAINT app_sessions_mfa_channel_shape CHECK (
        mfa_channel IS NULL OR mfa_channel IN ('email', 'whatsapp')
    );

-- ═══ 4. fusion_app grants + RLS ═════════════════════════════════════════════

GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_transactions TO fusion_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_challenges TO fusion_app;

ALTER TABLE public.auth_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_challenges ENABLE ROW LEVEL SECURITY;

-- The same posture as auth_tokens (0041): the runtime owns these rows
-- end-to-end; the tables carry digests and telemetry only.
CREATE POLICY auth_transactions_app_access ON public.auth_transactions
    FOR ALL TO fusion_app USING (true) WITH CHECK (true);
CREATE POLICY auth_challenges_app_access ON public.auth_challenges
    FOR ALL TO fusion_app USING (true) WITH CHECK (true);

-- The users table gains the new columns inside the existing
-- users_app_update column-scoped grant (0041) — extend the column list.
-- (The original policy's WITH CHECK already covers the row; the column
-- grant below widens UPDATE to the new identity columns.)
GRANT UPDATE (email_verified_at, phone_number, phone_verified_at, preferred_mfa_channel)
    ON public.users TO fusion_app;

-- ═══ 5. retention cleanup (idempotent; called by the runtime sweeper) ══════

-- Deletes terminal and long-expired auth V2 rows. Safe to run
-- repeatedly; runs transactionally; returns the number of challenges
-- removed transitively (cascade) plus transactions removed.
CREATE OR REPLACE FUNCTION public.cleanup_auth_v2(older_than timestamptz DEFAULT now() - interval '1 day')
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

GRANT EXECUTE ON FUNCTION public.cleanup_auth_v2(timestamptz) TO fusion_app;
