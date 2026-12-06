-- ─────────────────────────────────────────────────────────────────────────────
-- 0045 — Search-normalization function grants for fusion_app (M6 follow-up).
--
-- The parties generated columns (name_n / tokens_n / search_n, migration
-- 0012) evaluate private.search_norm and private.search_tokens on every
-- INSERT and UPDATE of the parties table — including writes made by the
-- Go runtime role. Those functions were granted only to the browser and
-- service roles when created; fusion_app needs EXECUTE for its party
-- writes to succeed. (The same applies to inventory_items' generated
-- columns, granted here together so the inventory milestone does not hit
-- the same wall: search_norm/search_tokens are shared.)
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

GRANT EXECUTE ON FUNCTION
  private.search_norm(text),
  private.search_tokens(text)
TO fusion_app;
