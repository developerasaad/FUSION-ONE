-- ─────────────────────────────────────────────────────────────────────────────
-- 0036 — Integration-state simplification (final architecture).
--
-- The backend environment is the ONE configuration authority for the Meta
-- Cloud API integration. message_integration becomes TELEMETRY ONLY: a
-- singleton of observed, non-secret operational facts (display phone,
-- account/coexistence observations, health/webhook/send timestamps). It is
-- never a credential or configuration fallback, and it never gates Meta
-- operations.
--
-- Scope is deliberately minimal:
--   * drop integration_mode (and its CHECK constraint + default) — the
--     'not_configured' / 'test' / 'coexistence' dual-integration model is
--     gone; configuration readiness is derived from the environment;
--   * ensure the telemetry singleton exists WITHOUT any onboarding having
--     happened (safe against both an existing populated row and a database
--     where the row was never created);
--   * update the table comment to the telemetry-only semantics.
--
-- No other messaging schema change. RLS, grants and the supabase_realtime
-- publication (added by 0028/0035) are untouched. No secrets are stored.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Remove the obsolete integration-mode state machine column.
ALTER TABLE public.message_integration
  DROP COLUMN IF EXISTS integration_mode;

-- 2. Ensure the telemetry singleton exists independently of onboarding.
INSERT INTO public.message_integration (singleton) VALUES (1)
  ON CONFLICT (singleton) DO NOTHING;

-- 3. Refresh the table comment to the final semantics.
COMMENT ON TABLE public.message_integration IS
  'Observed operational telemetry for the Meta Cloud API integration (singleton). The backend environment is the ONLY configuration authority (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WABA_ID, META_APP_ID, META_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_GRAPH_VERSION); this row records non-secret observations about that configuration — display phone number, observed account/coexistence facts, and last-health/webhook/successful-send timestamps. waba_id/phone_number_id columns are observed telemetry only and are NEVER used as runtime configuration fallbacks. No credential is ever stored here.';
