-- ============================================================
-- FUSIONONE — 0033 Service-role USAGE on the private schema
-- ============================================================
-- Trigger functions live in `private` and EXECUTE alone is not enough:
-- executing them requires USAGE on the schema. The backend's service-role
-- client (system-owned message state / webhook processing / tooling)
-- needs both to write through the private trigger functions.

GRANT USAGE ON SCHEMA private TO service_role;
