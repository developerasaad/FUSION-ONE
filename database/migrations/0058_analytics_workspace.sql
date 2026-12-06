-- ─────────────────────────────────────────────────────────────────────────────
-- 0058 — Analytics workspace RPCs for the Go server (R6)
--
-- Consolidates the sequential analytics reads into three read-only STABLE
-- SQL functions so each surface costs ONE round trip (~300 ms each on the
-- TEST pooler) instead of 13–20:
--
--   * public.analytics_workspace(fy_id)  — the FY row + the 13 fold
--     collections + the two current-outstanding collections (was 13 + 2 + 1
--     sequential queries in analytics/fold.go + outstanding.go + loadFY);
--   * public.notices_feed()              — the five notice-detector
--     collections + the FY list (was 5 + 1 in analytics/notices.go +
--     Service.Notices);
--   * public.financial_year_closing_snapshot(fy_id) — the five closing
--     record reads (was 1 + 4 in analytics/closing.go).
--
-- PARITY CONTRACT (guarded by database/tools/reports-parity — the fold
-- deep-equality + per-surface metrics + notices feed):
--   * Every collection's ORDER BY replicates the Go loader query verbatim,
--     including the absence of tie-breaks (parties stays ORDER BY name ASC
--     only — no id tie-break — exactly like fold.go; closing account
--     balances stay un-ordered, exactly like closing.go).
--   * Ordering keys that were DATE/timestamptz columns now order by the
--     identical ::text rendering: ISO date text and fixed-session
--     timestamp text are chronological, so the row order is unchanged.
--   * Every text-formatted value keeps its explicit ::text cast.
--   * NULL shapes preserved: LEFT JOIN misses and nullable columns stay
--     JSON null (the Go row shapes use pointers there), and zero-row
--     aggregations stay NULL — jsonb_agg over no rows yields NULL, which
--     decodes to a Go nil slice and marshals as null, exactly like the
--     pre-RPC loaders' empty collections. They are NEVER coalesced to '[]'.
--   * inventory_items stays GLOBAL (no FY filter) and the outstanding
--     collections stay FY-independent (loaded even for closed years).
--   * purchases carry no is_virtual key: it stays a Go derivation over the
--     decoded purchase items (the shared virtual-acquisition rule).
--   * A NULL fy_id (LoadOutstanding's FY-independent call) yields fy NULL
--     and empty FY-scoped collections; the FY-independent collections are
--     unaffected.
--
-- SECURITY INVOKER — the messages_overview() precedent (0009): the
-- functions run as the caller (fusion_app), so every read passes the same
-- RLS policies as today's direct queries. SECURITY DEFINER would bypass
-- RLS (the function owner bypasses row security), which in particular
-- would defeat the notices.read gate on message_jobs — 0051 §2 created
-- message_jobs_app_read FOR SELECT TO fusion_app USING
-- private.has_app_permission('notices.read'), the second authorization
-- challenge for the notices feed. The analytics reads keep their
-- permissive app_read policies (0042/0043) evaluated the same way.
--
-- No new table grants: 0042/0043/0044/0051 already cover every table
-- these functions read.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. public.analytics_workspace(fy_id uuid) ═══════════════════════════════
-- The workspace payload: 'fy' (NULL when fy_id matches no financial year —
-- the Go caller maps that to its FY-not-found error), the 13 fold
-- collections under the Fold JSON keys, and the two current-outstanding
-- collections. jsonb_agg → NULL over zero rows (never '[]').

CREATE OR REPLACE FUNCTION public.analytics_workspace(fy_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'fy', (SELECT to_jsonb(f)
             FROM (SELECT id, start_date::text AS start_date,
                          end_date::text AS end_date, status
                     FROM public.financial_years WHERE id = fy_id) f),

    -- Sales (fold.go:19-26): s.date ASC, s.bill_number ASC.
    'sales', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC, t.bill_number ASC)
                FROM (SELECT s.id AS id, s.bill_number AS bill_number,
                             s.date::text AS date, s.party_id AS party_id,
                             p.name AS party_name,
                             s.total AS total, s.discount AS discount,
                             s.trade_in_credit AS trade_in_credit,
                             s.final_total AS final_total, s.paid AS paid,
                             s.due AS due, s.status AS status,
                             s.created_at::text AS created_at,
                             s.proforma_id AS proforma_id
                        FROM public.sales s
                        LEFT JOIN public.parties p ON p.id = s.party_id
                       WHERE s.financial_year_id = fy_id) t),

    -- Sale items (fold.go:46-53): s.date ASC, s.bill_number ASC, si.sale_id ASC.
    'saleItems', (SELECT jsonb_agg(jsonb_build_object(
                                  'sale_id', t.sale_id,
                                  'sold_price', t.sold_price,
                                  'inventory_items', t.inventory_items)
                                  ORDER BY t.date ASC, t.bill_number ASC, t.sale_id ASC)
                    FROM (SELECT si.sale_id AS sale_id, si.sold_price AS sold_price,
                                 s.date::text AS date, s.bill_number AS bill_number,
                                 jsonb_build_object(
                                   'id', inv.id, 'brand', inv.brand,
                                   'model', inv.model, 'imei', inv.imei,
                                   'ram_rom', inv.ram_rom, 'color', inv.color,
                                   'base_selling_price', inv.base_selling_price,
                                   'purchase_price', inv.purchase_price,
                                   'status', inv.status, 'source', inv.source) AS inventory_items
                            FROM public.sale_items si
                            JOIN public.sales s
                              ON s.id = si.sale_id AND s.financial_year_id = fy_id
                            LEFT JOIN public.inventory_items inv
                              ON inv.id = si.inventory_item_id) t),

    -- Trade-ins (fold.go:75-81): s.date ASC, s.bill_number ASC, ti.id ASC.
    'tradeIns', (SELECT jsonb_agg(jsonb_build_object(
                                 'id', t.id, 'sale_id', t.sale_id,
                                 'inventory_item_id', t.inventory_item_id,
                                 'credit_value', t.credit_value, 'mrp', t.mrp,
                                 'inventory_items', t.inventory_items)
                                 ORDER BY t.date ASC, t.bill_number ASC, t.id ASC)
                   FROM (SELECT ti.id AS id, ti.sale_id AS sale_id,
                                ti.inventory_item_id AS inventory_item_id,
                                ti.credit_value AS credit_value, ti.mrp AS mrp,
                                s.date::text AS date, s.bill_number AS bill_number,
                                jsonb_build_object(
                                  'id', inv.id, 'brand', inv.brand,
                                  'model', inv.model, 'imei', inv.imei,
                                  'status', inv.status, 'source', inv.source) AS inventory_items
                           FROM public.trade_ins ti
                           JOIN public.sales s
                             ON s.id = ti.sale_id AND s.financial_year_id = fy_id
                           LEFT JOIN public.inventory_items inv
                             ON inv.id = ti.inventory_item_id) t),

    -- Purchases (fold.go:102-108): pu.date ASC, pu.bill_number ASC.
    -- No is_virtual key: derived in Go over the decoded purchase items.
    'purchases', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC, t.bill_number ASC)
                    FROM (SELECT pu.id AS id, pu.bill_number AS bill_number,
                                 pu.date::text AS date, pu.party_id AS party_id,
                                 p.name AS party_name,
                                 pu.total AS total, pu.paid AS paid, pu.due AS due,
                                 pu.status AS status,
                                 pu.created_at::text AS created_at
                            FROM public.purchases pu
                            LEFT JOIN public.parties p ON p.id = pu.party_id
                           WHERE pu.financial_year_id = fy_id) t),

    -- Purchase items (fold.go:128-135):
    --   pu.date ASC, pu.bill_number ASC, pi.purchase_id ASC.
    'purchaseItems', (SELECT jsonb_agg(jsonb_build_object(
                                     'purchase_id', t.purchase_id,
                                     'item_cost', t.item_cost,
                                     'inventory_items', t.inventory_items)
                                     ORDER BY t.date ASC, t.bill_number ASC, t.purchase_id ASC)
                        FROM (SELECT pi.purchase_id AS purchase_id,
                                     pi.item_cost AS item_cost,
                                     pu.date::text AS date, pu.bill_number AS bill_number,
                                     jsonb_build_object(
                                       'id', inv.id, 'brand', inv.brand,
                                       'model', inv.model, 'imei', inv.imei,
                                       'ram_rom', inv.ram_rom, 'color', inv.color,
                                       'purchase_price', inv.purchase_price,
                                       'source', inv.source) AS inventory_items
                                FROM public.purchase_items pi
                                JOIN public.purchases pu
                                  ON pu.id = pi.purchase_id AND pu.financial_year_id = fy_id
                                LEFT JOIN public.inventory_items inv
                                  ON inv.id = pi.inventory_item_id) t),

    -- Payments in (fold.go:163-173): pi.date ASC.
    'paymentsIn', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                     FROM (SELECT pi.id AS id, pi.sale_id AS sale_id,
                                  pi.party_id AS party_id, p.name AS party_name,
                                  pi.amount AS amount, pi.date::text AS date,
                                  pi.created_at::text AS created_at,
                                  pi.bank_account_id AS bank_account_id,
                                  pi.payment_mode_id AS payment_mode_id,
                                  s.bill_number AS sale_bill_number,
                                  ba.name AS bank_name, ba.is_cash AS bank_is_cash,
                                  pm.name AS mode_name
                             FROM public.payments_in pi
                             LEFT JOIN public.parties p ON p.id = pi.party_id
                             LEFT JOIN public.sales s ON s.id = pi.sale_id
                             LEFT JOIN public.bank_accounts ba ON ba.id = pi.bank_account_id
                             LEFT JOIN public.payment_modes pm ON pm.id = pi.payment_mode_id
                            WHERE pi.financial_year_id = fy_id) t),

    -- Payments out (fold.go:192-202): po.date ASC.
    'paymentsOut', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                      FROM (SELECT po.id AS id, po.purchase_id AS purchase_id,
                                   po.party_id AS party_id, p.name AS party_name,
                                   po.amount AS amount, po.date::text AS date,
                                   po.created_at::text AS created_at,
                                   po.bank_account_id AS bank_account_id,
                                   po.payment_mode_id AS payment_mode_id,
                                   pu.bill_number AS purchase_bill_number,
                                   ba.name AS bank_name, ba.is_cash AS bank_is_cash,
                                   pm.name AS mode_name
                              FROM public.payments_out po
                              LEFT JOIN public.parties p ON p.id = po.party_id
                              LEFT JOIN public.purchases pu ON pu.id = po.purchase_id
                              LEFT JOIN public.bank_accounts ba ON ba.id = po.bank_account_id
                              LEFT JOIN public.payment_modes pm ON pm.id = po.payment_mode_id
                             WHERE po.financial_year_id = fy_id) t),

    -- Account ledger (fold.go:222-227): date ASC, created_at ASC.
    'accountTransactions', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC, t.created_at ASC)
                              FROM (SELECT tx.id AS id, tx.bank_account_id AS bank_account_id,
                                           tx.payment_mode_id AS payment_mode_id,
                                           tx.type AS type, tx.amount AS amount,
                                           tx.date::text AS date,
                                           tx.reference_type AS reference_type,
                                           tx.reference_id AS reference_id,
                                           tx.notes AS notes,
                                           tx.transfer_group_id AS transfer_group_id,
                                           tx.created_at::text AS created_at
                                      FROM public.account_transactions tx
                                     WHERE tx.financial_year_id = fy_id) t),

    -- The GLOBAL canonical inventory set (fold.go:246-250): created_at ASC.
    'inventory', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.created_at ASC)
                    FROM (SELECT inv.id AS id, inv.brand AS brand, inv.model AS model,
                                 inv.imei AS imei, inv.ram_rom AS ram_rom,
                                 inv.color AS color, inv.purchase_price AS purchase_price,
                                 inv.base_selling_price AS base_selling_price,
                                 inv.status AS status, inv.source AS source,
                                 inv.created_at::text AS created_at,
                                 inv.financial_year_id AS financial_year_id
                            FROM public.inventory_items inv) t),

    -- Proformas (fold.go:269-274): pf.date ASC.
    'proformas', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                    FROM (SELECT pf.id AS id, pf.bill_number AS bill_number,
                                 pf.date::text AS date, pf.status AS status,
                                 pf.final_total AS final_total, pf.party_id AS party_id,
                                 p.name AS party_name
                            FROM public.proforma_invoices pf
                            LEFT JOIN public.parties p ON p.id = pf.party_id
                           WHERE pf.financial_year_id = fy_id) t),

    -- Directory tables (fold.go:292-341): name ASC each; parties has NO
    -- id tie-break — replicated verbatim.
    'bankAccounts', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.name ASC)
                       FROM (SELECT id, name, is_cash
                               FROM public.bank_accounts) t),
    'paymentModes', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.name ASC)
                       FROM (SELECT id, name, bank_account_id
                               FROM public.payment_modes) t),
    'parties', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.name ASC)
                  FROM (SELECT id, name, number FROM public.parties) t),

    -- Current outstanding (outstanding.go:14-44): FY-independent,
    -- active documents with due > 0; s.date ASC / pu.date ASC.
    'outstandingReceivables', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                                 FROM (SELECT s.id AS sale_id,
                                              s.bill_number AS bill_number,
                                              s.party_id AS party_id,
                                              p.name AS party_name,
                                              s.date::text AS date,
                                              s.financial_year_id AS financial_year_id,
                                              s.final_total AS final_total,
                                              s.paid AS paid, s.due AS due
                                         FROM public.sales s
                                         LEFT JOIN public.parties p ON p.id = s.party_id
                                        WHERE s.status = 'active' AND s.due > 0) t),
    'outstandingPayables', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                              FROM (SELECT pu.id AS purchase_id,
                                           pu.bill_number AS bill_number,
                                           pu.party_id AS party_id,
                                           p.name AS party_name,
                                           pu.date::text AS date,
                                           pu.financial_year_id AS financial_year_id,
                                           pu.total AS total,
                                           pu.paid AS paid, pu.due AS due
                                      FROM public.purchases pu
                                      LEFT JOIN public.parties p ON p.id = pu.party_id
                                     WHERE pu.status = 'active' AND pu.due > 0) t)
  )
$$;

COMMENT ON FUNCTION public.analytics_workspace(uuid) IS
  'Analytics workspace read model: the FY row, the 13 fold collections (Fold JSON keys), and the two current-outstanding collections — one-call payload for the dashboard, the analytics tabs, and the report exports (R6).';

REVOKE ALL ON FUNCTION public.analytics_workspace(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.analytics_workspace(uuid) TO fusion_app;

-- ═══ 2. public.notices_feed() ═══════════════════════════════════════════════
-- The notices detector payload: the five cross-FY collections under the
-- NoticesData JSON keys plus the FY list. failedJobs keeps the
-- failed/ambiguous scan capped at 50 (run_at ASC).

CREATE OR REPLACE FUNCTION public.notices_feed()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'sales', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                FROM (SELECT s.id AS id, s.bill_number AS bill_number,
                             s.date::text AS date, s.due AS due, s.status AS status,
                             s.party_id AS party_id, p.name AS party_name
                        FROM public.sales s
                        LEFT JOIN public.parties p ON p.id = s.party_id
                       WHERE s.status = 'active') t),
    'purchases', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                    FROM (SELECT pu.id AS id, pu.bill_number AS bill_number,
                                 pu.date::text AS date, pu.due AS due, pu.status AS status,
                                 pu.party_id AS party_id, p.name AS party_name
                            FROM public.purchases pu
                            LEFT JOIN public.parties p ON p.id = pu.party_id
                           WHERE pu.status = 'active') t),
    'stock', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.created_at ASC)
                FROM (SELECT id, brand, model, imei, source, status,
                             created_at::text AS created_at, purchase_price
                        FROM public.inventory_items
                       WHERE status = 'in_stock') t),
    'proformas', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.date ASC)
                    FROM (SELECT pf.id AS id, pf.bill_number AS bill_number,
                                 pf.date::text AS date, pf.status AS status,
                                 pf.final_total AS final_total, pf.party_id AS party_id,
                                 p.name AS party_name
                            FROM public.proforma_invoices pf
                            LEFT JOIN public.parties p ON p.id = pf.party_id
                           WHERE pf.status = 'active') t),
    'failedJobs', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.run_at ASC)
                     FROM (SELECT j.id AS id, j.job_type AS job_type, j.status AS status,
                                  j.run_at::text AS run_at, j.attempts AS attempts,
                                  j.last_error_message AS last_error_message,
                                  s.bill_number AS sales,
                                  pu.bill_number AS purchases,
                                  pf.bill_number AS proforma_invoices
                             FROM public.message_jobs j
                             LEFT JOIN public.sales s ON s.id = j.sale_id
                             LEFT JOIN public.purchases pu ON pu.id = j.purchase_id
                             LEFT JOIN public.proforma_invoices pf ON pf.id = j.proforma_id
                            WHERE j.status IN ('failed', 'ambiguous')
                            ORDER BY j.run_at ASC
                            LIMIT 50) t),
    'financialYears', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.start_date ASC)
                         FROM (SELECT id, start_date::text AS start_date,
                                      end_date::text AS end_date, status
                                 FROM public.financial_years) t)
  )
$$;

COMMENT ON FUNCTION public.notices_feed() IS
  'Notices detector read model: the five cross-FY collections (active sales/purchases, global in-stock, unconverted proformas, failed/ambiguous message jobs capped at 50) plus the financial-year list — one-call payload for the notice feed (R6).';

REVOKE ALL ON FUNCTION public.notices_feed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.notices_feed() TO fusion_app;

-- ═══ 3. public.financial_year_closing_snapshot(fy_id uuid) ═══════════════════
-- The frozen closing record: header + account balances + receivables +
-- payables + inventory in one call. Returns NULL when the year has no
-- closing record (not closed) — the Go caller maps that to a nil snapshot.

CREATE OR REPLACE FUNCTION public.financial_year_closing_snapshot(fy_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH h AS (
    SELECT c.id, c.financial_year_id, c.closed_at::text AS closed_at, c.closed_by,
           c.total_receivables, c.total_payables,
           c.closing_inventory_count, c.closing_inventory_value,
           c.blocking_error_count, c.warning_count, c.info_count,
           c.sale_counter, c.purchase_counter, c.proforma_counter, c.synthesized
      FROM public.financial_year_closings c
     WHERE c.financial_year_id = fy_id
  )
  SELECT jsonb_build_object(
    'header', to_jsonb(h),
    -- closing.go:33-35: no ORDER BY — replicated (un-ordered aggregate).
    'accountBalances', (SELECT jsonb_agg(jsonb_build_object(
                                          'bank_account_id', b.bank_account_id,
                                          'balance', b.balance))
                          FROM public.closing_account_balances b
                         WHERE b.closing_id = h.id),
    'receivables', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.sale_date ASC)
                      FROM (SELECT cr.sale_id AS sale_id, cr.party_id AS party_id,
                                   cr.bill_number AS bill_number,
                                   cr.sale_date::text AS sale_date, cr.amount AS amount
                              FROM public.closing_receivables cr
                             WHERE cr.closing_id = h.id) t),
    'payables', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.purchase_date ASC)
                   FROM (SELECT cp.purchase_id AS purchase_id, cp.party_id AS party_id,
                                cp.bill_number AS bill_number,
                                cp.purchase_date::text AS purchase_date, cp.amount AS amount
                           FROM public.closing_payables cp
                          WHERE cp.closing_id = h.id) t),
    'inventory', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.brand ASC)
                    FROM (SELECT ci.inventory_item_id AS inventory_item_id,
                                 ci.brand AS brand, ci.model AS model, ci.imei AS imei,
                                 ci.ram_rom AS ram_rom, ci.color AS color,
                                 ci.purchase_price AS purchase_price,
                                 ci.snapshot_value AS snapshot_value,
                                 ci.source AS source, ci.status AS status,
                                 ci.acquisition_fy_id AS acquisition_fy_id
                            FROM public.closing_inventory_items ci
                           WHERE ci.closing_id = h.id) t)
  )
    FROM h
$$;

COMMENT ON FUNCTION public.financial_year_closing_snapshot(uuid) IS
  'Closing-record read model: the frozen header, account balances, receivables, payables, and inventory of one closed financial year — one-call payload for closed-year positions (NULL when the year has no closing record) (R6).';

REVOKE ALL ON FUNCTION public.financial_year_closing_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.financial_year_closing_snapshot(uuid) TO fusion_app;
