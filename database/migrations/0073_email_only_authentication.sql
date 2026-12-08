-- ─────────────────────────────────────────────────────────────────────────────
-- 0073 — Email-only authentication: the cutover to one email identity, one
-- OTP transport, and transaction-scoped email-ownership proofs.
--
-- THE CANONICAL MIGRATION CHAIN IS THE AUTHORITY: this migration enacts the
-- email-only authentication model:
--   * Phone numbers become ORDINARY PROFILE TEXT on users (optional,
--     editable, clearable, non-unique, no verification state). The
--     phone_verified_at / preferred_mfa_channel security columns, the
--     phone uniqueness index and the phone-shape security constraints are
--     retired.
--   * Authentication is email-only: auth transactions carry five purposes
--     (login_mfa, password_reset, onboarding, email_change, step_up);
--     challenges are email-channel only; sessions authenticate through
--     email MFA only. Historical whatsapp channel/purpose values remain
--     readable as truthful evidence, but only in RESOLVED rows — the
--     constraints below make an ACTIVE phone_change transaction, an
--     unresolved whatsapp challenge, or a live whatsapp-MFA session
--     structurally impossible.
--   * TRANSACTION-SCOPED OWNERSHIP PROOF (the onboarding defect fix):
--     auth_transactions gain verified_destination + verified_at — the
--     exact email proven inside THIS transaction. First-password creation
--     is authorized by that proof alone; a fresh transaction never
--     inherits another transaction's proof.
--   * SESSION BINDING: step_up and email_change transactions record the
--     initiating application session (initiating_session_id) — a
--     different session can never inherit the proof.
--   * ONE LIVE TRANSACTION PER (user, purpose): a partial unique index
--     now enforces the invariant the cancel-then-insert pattern could
--     only approximate (two concurrent creates can no longer both
--     insert).
--   * EXACT DESTINATION BINDING: auth_challenges.destination stores the
--     authoritative security destination (the exact email the code was
--     bound to); the masked column stays display-only.
--
-- CUTOVER (every live row belongs to the previous authentication model):
--   1. every unresolved challenge is superseded;
--   2. every live auth transaction is cancelled ('auth_model_cutover') —
--      historical WhatsApp OTPs can never authorize a new operation;
--   3. live WhatsApp-MFA sessions are revoked ('whatsapp_mfa_retired');
--   4. recent_verification_at is cleared on every retained live session —
--      the previous model's proofs never satisfy the new step-up window;
--      historical whatsapp authentication provenance stays untouched as
--      evidence.
--   5. maintain_user_alerts eligibility becomes ACTUAL account readiness
--      (verified email AND password) — legacy accounts with a password
--      but an unverified email remain setup-pending instead of silently
--      counting as complete.
--
-- AUTH MODEL: RLS posture unchanged; the users column grants for the
-- dropped security columns disappear with the columns (the ordinary
-- phone_number UPDATE grant from 0063 survives); the auth tables keep
-- their table-level grants which cover the new columns.
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Cutover of the live authentication state (before constraints) ═══════

-- Every unresolved challenge of the previous model dies first (its
-- transaction is cancelled below — a superseded challenge can never
-- verify anything).
UPDATE public.auth_challenges
   SET superseded_at = coalesce(superseded_at, now())
 WHERE consumed_at IS NULL
   AND superseded_at IS NULL;

-- Cancel every live authentication transaction: they were all created
-- under the previous (multichannel) model. This includes any live
-- phone_change transactions — their purpose value stays readable as
-- history only.
UPDATE public.auth_transactions
   SET cancelled_at = now(),
       completion_reason = 'auth_model_cutover',
       updated_at = now()
 WHERE completed_at IS NULL
   AND cancelled_at IS NULL;

-- Revoke sessions that authenticated through WhatsApp MFA; keep their
-- provenance untouched as truthful evidence (the constraint below allows
-- the historical value only on revoked rows).
UPDATE public.app_sessions
   SET revoked_at = now(),
       revoked_reason = 'whatsapp_mfa_retired'
 WHERE mfa_channel = 'whatsapp'
   AND revoked_at IS NULL;

-- Clear the previous model's recent-verification proofs on every
-- retained live session (email-MFA sessions stay; their step-up window
-- restarts empty under the email-only model).
UPDATE public.app_sessions
   SET recent_verification_at = NULL
 WHERE revoked_at IS NULL;

-- ═══ 2. users: phone_number becomes ordinary profile text ═══════════════════

-- The security-state columns and their constraints retire. The values
-- stored in phone_number SURVIVE untouched as ordinary profile text.
ALTER TABLE public.users
    DROP CONSTRAINT IF EXISTS users_preferred_mfa_requires_verified_phone,
    DROP CONSTRAINT IF EXISTS users_preferred_mfa_channel_shape,
    DROP CONSTRAINT IF EXISTS users_phone_e164_shape;
DROP INDEX IF EXISTS public.users_phone_number_unique;
ALTER TABLE public.users
    DROP COLUMN IF EXISTS phone_verified_at,
    DROP COLUMN IF EXISTS preferred_mfa_channel;

-- The ordinary profile shape: optional, ≤32 characters, no control
-- characters. Duplicates across accounts are allowed; empty input is
-- stored as NULL (normalized by the application contract).
ALTER TABLE public.users
    ADD CONSTRAINT users_phone_profile_shape CHECK (
        phone_number IS NULL
        OR (char_length(phone_number) BETWEEN 1 AND 32
            AND phone_number !~ '[[:cntrl:]]')
    );

-- ═══ 3. auth_transactions: proof binding + session binding ═════════════════

-- The transaction-scoped email-ownership proof: the exact email whose
-- ownership was proven INSIDE this transaction (onboarding verification,
-- email-change confirmation). Single-use: the consuming operation
-- completes the transaction.
ALTER TABLE public.auth_transactions
    ADD COLUMN verified_destination text,
    ADD COLUMN verified_at timestamptz,
    ADD COLUMN initiating_session_id uuid
        REFERENCES public.app_sessions(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.auth_transactions.verified_destination IS
    'The exact email proven inside this transaction (single-use ownership proof; NULL until the OTP verification records it).';
COMMENT ON COLUMN public.auth_transactions.verified_at IS
    'When verified_destination was proven (transaction-scoped; bounded by the transaction lifetime).';
COMMENT ON COLUMN public.auth_transactions.initiating_session_id IS
    'The application session that initiated this transaction (step_up / email_change binding; NULL for browser-cookie-only flows).';

-- The purpose domain loses phone_change for ACTIVE rows: historical
-- phone_change rows are resolved (cancelled by the cutover above, or
-- already completed) and remain readable as truthful evidence.
ALTER TABLE public.auth_transactions
    DROP CONSTRAINT IF EXISTS auth_transactions_purpose_check;
ALTER TABLE public.auth_transactions
    ADD CONSTRAINT auth_transactions_purpose_check CHECK (
        purpose IN ('login_mfa', 'password_reset', 'onboarding', 'email_change', 'step_up')
        OR (purpose = 'phone_change' AND (completed_at IS NOT NULL OR cancelled_at IS NOT NULL))
    );

-- ONE live transaction per (user, purpose): the partial unique index the
-- cancel-then-insert pattern could only approximate. Concurrent creates
-- now serialize/lose at the index; the application handles the conflict
-- by cancelling the rival and retrying once.
CREATE UNIQUE INDEX IF NOT EXISTS auth_transactions_one_live
    ON public.auth_transactions (user_id, purpose)
    WHERE completed_at IS NULL AND cancelled_at IS NULL;

-- ═══ 4. auth_challenges: exact destination binding + email-only ═════════════

-- The authoritative security destination (the exact email the code is
-- bound to). destination_masked stays display-only; verification
-- revalidates against this column.
ALTER TABLE public.auth_challenges
    ADD COLUMN destination text;
COMMENT ON COLUMN public.auth_challenges.destination IS
    'The exact email destination this challenge is bound to (display-irrelevant authoritative identity; NULL only for pre-0073 history).';

-- New rows are email-channel only; historical whatsapp challenges remain
-- readable — and the cutover superseded every unresolved one, so the
-- historical value only ever appears on consumed/superseded rows.
ALTER TABLE public.auth_challenges
    DROP CONSTRAINT IF EXISTS auth_challenges_channel_check;
ALTER TABLE public.auth_challenges
    ADD CONSTRAINT auth_challenges_channel_check CHECK (
        channel = 'email'
        OR (channel = 'whatsapp' AND (consumed_at IS NOT NULL OR superseded_at IS NOT NULL))
    );

-- ═══ 5. app_sessions: email-only LIVE authentication ════════════════════════

-- A live (unrevoked) session can only have authenticated through email
-- MFA; historical whatsapp values remain on revoked evidence rows.
ALTER TABLE public.app_sessions
    DROP CONSTRAINT IF EXISTS app_sessions_mfa_channel_shape;
ALTER TABLE public.app_sessions
    ADD CONSTRAINT app_sessions_mfa_channel_shape CHECK (
        mfa_channel IS NULL
        OR mfa_channel = 'email'
        OR (mfa_channel = 'whatsapp' AND revoked_at IS NOT NULL)
    );

-- ═══ 6. Setup-pending eligibility: actual account readiness ════════════════

-- maintain_user_alerts is redefined: setup remains pending until the
-- account is READY (active + verified email + password) — legacy accounts
-- with a password but an unverified email no longer silently resolve the
-- oversight condition. (0067's body stays immutable history.)
CREATE OR REPLACE FUNCTION private.maintain_user_alerts(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status  text;
  v_role     text;
  v_pw_set   boolean;
  v_created  timestamptz;
  v_email    text;
  v_name     text;
  v_verified boolean;
BEGIN
  SELECT u.status, u.user_type, (u.password_hash IS NOT NULL),
         (u.email_verified_at IS NOT NULL),
         u.created_at, u.email, u.display_name
    INTO v_status, v_role, v_pw_set, v_verified, v_created, v_email, v_name
    FROM public.users u
   WHERE u.id = p_user_id;

  IF NOT FOUND THEN
    PERFORM private.resolve_alert('user_setup_pending:' || p_user_id, 'source_deleted');
    PERFORM private.resolve_alert('owner_role_granted:' || p_user_id, 'source_deleted');
    RETURN;
  END IF;

  IF v_status = 'active' AND NOT (v_pw_set AND v_verified) THEN
    PERFORM private.upsert_open_alert(
      'user_setup_pending:' || p_user_id,
      'users', 'user_setup_pending', 'user-setup-pending',
      'user', p_user_id::text, NULL,
      'warning', NULL, NULL,
      (((v_created AT TIME ZONE 'Asia/Kolkata')::date + 7)::timestamp
         AT TIME ZONE 'Asia/Kolkata'),
      NULL,
      jsonb_build_object(
        'email', v_email,
        'display_name', v_name,
        'anchor_date', to_char((v_created AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
        'deadline_days', 7
      ),
      'users_page', NULL,
      1
    );
  ELSE
    PERFORM private.resolve_alert(
      'user_setup_pending:' || p_user_id,
      CASE WHEN (v_pw_set AND v_verified) THEN 'setup_completed' ELSE 'user_' || v_status END
    );
  END IF;

  IF v_status = 'active' AND v_role = 'owner' THEN
    PERFORM private.upsert_open_alert(
      'owner_role_granted:' || p_user_id,
      'users', 'owner_role_granted', 'security-incidents',
      'user', p_user_id::text, NULL,
      'critical', NULL, NULL,
      now(),
      NULL,
      jsonb_build_object(
        'email', v_email,
        'display_name', v_name
      ),
      'users_page', NULL,
      1
    );
  ELSE
    PERFORM private.resolve_alert('owner_role_granted:' || p_user_id, 'owner_role_revoked');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.maintain_user_alerts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.maintain_user_alerts(uuid) TO fusion_app;
