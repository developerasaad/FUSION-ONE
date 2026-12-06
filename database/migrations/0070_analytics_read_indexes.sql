-- ─────────────────────────────────────────────────────────────────────────────
-- 0070 — Query indexes for the real-time analytics read architecture (REARCH-3)
--
-- The purpose-built analytics/report reads (REARCH-3) introduced new
-- access patterns the existing index set does not serve. Each index
-- below is justified by an inspected predicate of the new queries
-- (EXPLAIN-verified against the live baseline before this migration:
-- whole-table Seq Scans for the FY+date predicates; the child-table
-- joins driven from full Seq Scans because the FK columns carry no
-- index):
--
--   * payments_in / payments_out (financial_year_id, date):
--     the money flows / monthly-trend / payment-methods / money-register
--     queries — `WHERE financial_year_id = $1 AND date BETWEEN $2 AND $3`
--     (payments are attributed to the payment-date FY). These tables had
--     NO financial_year_id index at all (only the sale/purchase FK
--     indexes) — every FY-scoped payment read degraded to a whole-table
--     scan as history accumulates.
--
--   * account_transactions (financial_year_id, date):
--     the Money Register report (the authoritative ledger, period
--     filtered). The existing composite led with bank_account_id —
--     unusable for the FY+date shape; only the separate (date) index
--     existed, leaving the FY filter unpruned.
--
--   * sale_items (sale_id) and purchase_items (purchase_id):
--     the FK join indexes. Every FY-scoped read that reaches the child
--     tables (top products, trade-in sheets, the per-bill item-name
--     aggregation LATERALs, the virtual-acquisition subquery) joins
--     FROM the parent BY the child's FK column; without these indexes
--     the planner must scan the entire child table per query, reading
--     unrelated history — exactly what the read architecture forbids.
--
-- NOT added (deliberately, per the audit): composite (financial_year_id,
-- date) on sales/purchases (the existing single-column fy/date indexes
-- already cover those predicates; the dashboard's latest-N activity
-- reads bitmap-and them at these selectivities), and partial outstanding
-- indexes (`status='active' AND due>0`) — the outstanding position is
-- bounded by open dues (a business-bounded set) and the existing status
-- indexes serve it; speculative partials are exactly what this
-- rearchitecture forbids.
--
-- Forward-only. No data changes. Indexes do not affect RLS.
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE INDEX idx_payments_in_fy_date ON public.payments_in (financial_year_id, date);

CREATE INDEX idx_payments_out_fy_date ON public.payments_out (financial_year_id, date);

CREATE INDEX idx_account_tx_fy_date ON public.account_transactions (financial_year_id, date);

CREATE INDEX idx_sale_items_sale ON public.sale_items (sale_id);

CREATE INDEX idx_purchase_items_purchase ON public.purchase_items (purchase_id);

COMMENT ON INDEX public.idx_payments_in_fy_date IS 'Analytics read architecture (0070): FY + period predicates of the payment-flow queries (payment-date FY attribution).';
COMMENT ON INDEX public.idx_payments_out_fy_date IS 'Analytics read architecture (0070): FY + period predicates of the payment-out flow queries.';
COMMENT ON INDEX public.idx_account_tx_fy_date IS 'Analytics read architecture (0070): FY + period predicates of the Money Register (authoritative ledger) report reads.';
COMMENT ON INDEX public.idx_sale_items_sale IS 'Analytics read architecture (0070): the FK join index — FY-scoped parent-to-child reads (top products, item sheets, name aggregation, the virtual-acquisition subquery).';
COMMENT ON INDEX public.idx_purchase_items_purchase IS 'Analytics read architecture (0070): the FK join index — FY-scoped parent-to-child reads (item-cost sheets, name aggregation, the virtual-acquisition subquery).';
