-- ============================================================
-- FUSIONONE — 0031 Move webhook/session bridge RPCs to public
-- ============================================================
-- record_webhook_event + touch_payment_session were created in the private
-- schema, which the Supabase API (PostgREST) does not expose — the backend
-- calls them through the service-role REST client. Move them to public
-- (grants stay service-role only, so anon/authenticated cannot invoke them).

ALTER FUNCTION private.record_webhook_event(text, text, text, text, text, jsonb)
  SET SCHEMA public;
ALTER FUNCTION private.touch_payment_session(text, uuid)
  SET SCHEMA public;

REVOKE EXECUTE ON FUNCTION public.record_webhook_event(text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.touch_payment_session(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_event(text, text, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.touch_payment_session(text, uuid) TO service_role;

COMMENT ON FUNCTION public.record_webhook_event(text, text, text, text, text, jsonb) IS
  'Idempotent webhook-event inbox insert (dedupe_key unique) + integration last_webhook_at touch. Service-role only.';
COMMENT ON FUNCTION public.touch_payment_session(text, uuid) IS
  'Upsert the ONE active payment session for a sender (Pay Now activation/refresh; 24h window). Service-role only.';
