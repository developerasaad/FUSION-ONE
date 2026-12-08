-- Copyright (c) 2026 developerasaad
-- All rights reserved.
--
-- Dashboard read-architecture benchmark fixtures: a REPRESENTATIVE multi-FY
-- transaction volume with realistic date/status/due distributions, inserted
-- directly (the bench database is disposable and isolated from the baseline
-- database — it is rebuilt by the driver before every run).
--
-- The fixtures RESPECT the canonical database invariants (one open FY,
-- open-year-only writes, closed-year protection, unique in-stock IMEI):
-- each financial year is created open, receives its dated business data
-- and document items, then transitions to closed before the next year
-- opens — the application's own lifecycle shape, in the only order the
-- write guards permit.
--
-- Volumes (deliberately beyond the seeded baseline's ~10-document scale):
--   financial_years:      4 (three closed — the two oldest WITHOUT closing
--                          records (the missing-evidence case); 2025-26
--                          carries a genuine closing record) + the open year)
--   parties:              800
--   sales:                12,000  (6,000 open FY; rest closed years)
--   sale_items:           36,000  (3 phones per invoice)
--   purchases:            10,000  (~10% virtual acquisition bills)
--   purchase_items:       30,000
--   payments_in:          20,000
--   payments_out:        12,000
--   inventory_items:      15,000  (~30% in_stock, incl. trade-in source)
--
-- The generated money follows the same invariants as the application
-- (paid + due = final_total; due > 0 rows drive the outstanding reads).

BEGIN;

-- ── Reference fixtures ──────────────────────────────────────────────────────
INSERT INTO public.parties (id, name, number, created_at)
SELECT gen_random_uuid(),
       'Bench Party ' || g,
       '+919' || lpad(g::text, 7, '0'),
       now() - (g || ' days')::interval
  FROM generate_series(1, 800) g;

INSERT INTO public.bank_accounts (id, name, is_cash, created_at) VALUES
  (gen_random_uuid(), 'Bench Bank', false, now() - interval '1000 days'),
  (gen_random_uuid(), 'Bench Cash', true,  now() - interval '1000 days');

CREATE TEMP TABLE bench_accounts AS
SELECT id, row_number() OVER (ORDER BY created_at) AS ord FROM public.bank_accounts;

-- ── The per-year document loader (called while the year is OPEN) ────────────
CREATE OR REPLACE FUNCTION pg_temp.bench_docs(fy_id uuid, y_start date, y_end date,
                                              n_sales int, n_purchases int,
                                              n_pin int, n_pout int,
                                              make_closing boolean) RETURNS void AS $$
BEGIN
  -- Sales (1/12 cancelled; 1/3 fully outstanding, the rest 40% paid).
  INSERT INTO public.sales (id, bill_number, party_id, financial_year_id, date, status,
                             total, discount, trade_in_credit, final_total, paid, due,
                             bank_account_id, created_at)
  SELECT gen_random_uuid(),
         'SAL-BENCH-' || y_start::text || '-' || lpad(g::text, 5, '0'),
         (SELECT p.id FROM public.parties p WHERE p.name = 'Bench Party ' || (1 + (g * 2654435761) % 800)),
         fy_id,
         y_start + ((g * 7919) % (y_end - y_start))::int,
         CASE WHEN g % 12 = 0 THEN 'cancelled' ELSE 'active' END,
         base, 0, 0, base,
         CASE WHEN g % 3 = 0 THEN 0::numeric ELSE round(base * 0.4) END,
         CASE WHEN g % 3 = 0 THEN base ELSE base - round(base * 0.4) END,
         (SELECT id FROM bench_accounts WHERE ord = 1 + g % 2),
         now() - (g % 200 || ' hours')::interval
    FROM generate_series(1, n_sales) g
    CROSS JOIN LATERAL (SELECT (3000 + ((g * 37) % 87000))::numeric AS base) b;

  -- Purchases (1/15 cancelled; 1/10 virtual acquisition bills; 1/4 unpaid).
  INSERT INTO public.purchases (id, bill_number, party_id, financial_year_id, date, status,
                                total, paid, due, bank_account_id, created_at)
  SELECT gen_random_uuid(),
         'PUR-BENCH-' || y_start::text || '-' || g,
         (SELECT p.id FROM public.parties p WHERE p.name = 'Bench Party ' || (1 + (g * 40503) % 800)),
         fy_id,
         y_start + ((g * 6151) % (y_end - y_start))::int,
         CASE WHEN g % 15 = 0 THEN 'cancelled' ELSE 'active' END,
         base,
         CASE WHEN g % 4 = 0 THEN 0::numeric ELSE round(base * 0.5) END,
         CASE WHEN g % 4 = 0 THEN base ELSE base - round(base * 0.5) END,
         (SELECT id FROM bench_accounts WHERE ord = 1 + g % 2),
         now() - (g % 300 || ' hours')::interval
    FROM generate_series(1, n_purchases) g
    CROSS JOIN LATERAL (SELECT (4000 + ((g * 53) % 96000))::numeric AS base) b;

  -- The hidden virtual acquisition bills (the PUR-TRD numbering arm of the
  -- canonical vpg rule; their items reference trade-in sourced inventory).
  INSERT INTO public.purchases (id, bill_number, party_id, financial_year_id, date, status,
                                total, paid, due, bank_account_id, created_at)
  SELECT gen_random_uuid(),
         'PUR-TRD-BENCH-' || y_start::text || '-' || g,
         (SELECT p.id FROM public.parties p WHERE p.name = 'Bench Party ' || (1 + (g * 40503) % 800)),
         fy_id,
         y_start + ((g * 6151) % (y_end - y_start))::int,
         'active',
         0::numeric, 0::numeric, 0::numeric,
         (SELECT id FROM bench_accounts WHERE ord = 1 + g % 2),
         now() - (g % 300 || ' hours')::interval
    FROM generate_series(1, (n_purchases / 10)) g;

  INSERT INTO public.payments_in (id, sale_id, party_id, bank_account_id, payment_mode_id,
                                  amount, date, financial_year_id, created_at)
  SELECT gen_random_uuid(), NULL::uuid,
         (SELECT p.id FROM public.parties p WHERE p.name = 'Bench Party ' || (1 + (g * 97) % 800)),
         (SELECT id FROM bench_accounts WHERE ord = 1), NULL::uuid,
         (500 + ((g * 97) % 40000))::numeric,
         y_start + ((g * 104729) % (y_end - y_start))::int,
         fy_id,
         now() - (g % 200 || ' hours')::interval
    FROM generate_series(1, n_pin) g;

  INSERT INTO public.payments_out (id, purchase_id, party_id, bank_account_id, payment_mode_id,
                                   amount, date, financial_year_id, created_at)
  SELECT gen_random_uuid(), NULL::uuid,
         (SELECT p.id FROM public.parties p WHERE p.name = 'Bench Party ' || (1 + (g * 89) % 800)),
         (SELECT id FROM bench_accounts WHERE ord = 1), NULL::uuid,
         (300 + ((g * 89) % 30000))::numeric,
         y_start + ((g * 104729) % (y_end - y_start))::int,
         fy_id,
         now() - (g % 200 || ' hours')::interval
    FROM generate_series(1, n_pout) g;

  -- Document items (3 devices per document), anchored to the inventory set.
  INSERT INTO public.sale_items (id, sale_id, inventory_item_id, sold_price)
  SELECT gen_random_uuid(), s.id,
         (SELECT m.id FROM inv_map m WHERE m.rn = 1 + abs(hashtext(s.id::text || gs::text)) % 15000),
         round(s.final_total / 3)
    FROM public.sales s
   CROSS JOIN generate_series(1, 3) AS gs
   WHERE s.financial_year_id = fy_id;

  INSERT INTO public.purchase_items (id, purchase_id, inventory_item_id, item_cost)
  SELECT gen_random_uuid(), pu.id,
         (SELECT m.id FROM inv_map m WHERE m.rn = 1 + abs(hashtext(pu.id::text || gs::text)) % 15000),
         round(pu.total / 3)
    FROM public.purchases pu
   CROSS JOIN generate_series(1, 3) AS gs
   WHERE pu.financial_year_id = fy_id AND pu.bill_number NOT LIKE 'PUR-TRD-%';

  IF make_closing THEN
    -- A genuine closing record with receivable/payable detail rows for
    -- the year's outstanding documents (the frozen evidence the
    -- historical settlement reads exercise at volume).
    INSERT INTO public.financial_year_closings (financial_year_id, closed_at, synthesized,
                                                total_receivables, total_payables,
                                                closing_inventory_count, closing_inventory_value,
                                                sale_counter, purchase_counter, proforma_counter)
    SELECT fy_id, now() - interval '40 days', false,
           (SELECT COALESCE(sum(s.due), 0) FROM public.sales s
             WHERE s.financial_year_id = fy_id AND s.status = 'active' AND s.due > 0),
           (SELECT COALESCE(sum(pu.due), 0) FROM public.purchases pu
             WHERE pu.financial_year_id = fy_id AND pu.status = 'active' AND pu.due > 0),
           0, 0,
           (SELECT count(*) FROM public.sales s WHERE s.financial_year_id = fy_id),
           (SELECT count(*) FROM public.purchases pu WHERE pu.financial_year_id = fy_id),
           0;

    INSERT INTO public.closing_receivables (closing_id, sale_id, party_id, bill_number, sale_date, amount)
    SELECT c.id, s.id, s.party_id, s.bill_number, s.date, s.due
      FROM public.financial_year_closings c
      JOIN public.sales s ON s.financial_year_id = c.financial_year_id
     WHERE c.financial_year_id = fy_id AND s.status = 'active' AND s.due > 0;

    INSERT INTO public.closing_payables (closing_id, purchase_id, party_id, bill_number, purchase_date, amount)
    SELECT c.id, pu.id, pu.party_id, pu.bill_number, pu.date, pu.due
      FROM public.financial_year_closings c
      JOIN public.purchases pu ON pu.financial_year_id = c.financial_year_id
     WHERE c.financial_year_id = fy_id AND pu.status = 'active' AND pu.due > 0;
  END IF;
END;
$$ LANGUAGE plpgsql;

-- ── The guarded sequence: open year → inventory (first year only) →
--    documents → close — for each of the four years ─────────────────────────

-- Year 1 (2023-24, will close WITHOUT a closing record — the missing
-- historical evidence case).
INSERT INTO public.financial_years (id, start_date, end_date, status, created_at)
VALUES (gen_random_uuid(), '2023-04-01', '2024-03-31', 'open', now() - interval '1000 days');
CREATE TEMP TABLE bench_fy1 AS SELECT id FROM public.financial_years WHERE status = 'open';

-- Inventory (30% in stock; trade-in sourced subset; the open year owns it).
INSERT INTO public.inventory_items (id, brand, model, imei, source, status,
                                     purchase_price, base_selling_price, financial_year_id, created_at)
SELECT gen_random_uuid(),
       (ARRAY['Samsung','Xiaomi','Vivo','Realme','OnePlus','Apple'])[1 + g % 6],
       'Model ' || (g % 40),
       '9' || lpad(g::text, 14, '0'),
       CASE WHEN g % 5 = 0 THEN 'trade_in' ELSE 'purchase' END,
       CASE WHEN g % 10 < 3 THEN 'in_stock' ELSE 'sold' END,
       (8000 + ((g * 61) % 40000))::numeric,
       (10000 + ((g * 61) % 60000))::numeric,
       (SELECT id FROM bench_fy1),
       now() - (g % 400 || ' days')::interval
  FROM generate_series(1, 15000) g;

CREATE TEMP TABLE inv_map AS
SELECT id, row_number() OVER (ORDER BY id) AS rn FROM public.inventory_items;
CREATE INDEX ON inv_map (rn);

SELECT pg_temp.bench_docs((SELECT id FROM bench_fy1), '2023-04-01', '2024-03-31',
                          1350, 1125, 2000, 1200, false);
UPDATE public.financial_years SET status = 'closed' WHERE id = (SELECT id FROM bench_fy1);

-- Year 2 (2024-25, closed WITHOUT a closing record).
INSERT INTO public.financial_years (id, start_date, end_date, status, created_at)
VALUES (gen_random_uuid(), '2024-04-01', '2025-03-31', 'open', now() - interval '700 days');
SELECT pg_temp.bench_docs((SELECT id FROM public.financial_years WHERE status = 'open'),
                          '2024-04-01', '2025-03-31', 1350, 1125, 2000, 1200, false);
UPDATE public.financial_years SET status = 'closed' WHERE status = 'open';

-- Year 3 (2025-26, closed WITH a genuine closing record + frozen details).
INSERT INTO public.financial_years (id, start_date, end_date, status, created_at)
VALUES (gen_random_uuid(), '2025-04-01', '2026-03-31', 'open', now() - interval '400 days');
SELECT pg_temp.bench_docs((SELECT id FROM public.financial_years WHERE status = 'open'),
                          '2025-04-01', '2026-03-31', 2700, 2250, 6000, 3600, true);
UPDATE public.financial_years SET status = 'closed' WHERE status = 'open';

-- Year 4 (2026-27, stays OPEN — the working year).
INSERT INTO public.financial_years (id, start_date, end_date, status, created_at)
VALUES (gen_random_uuid(), '2026-04-01', '2027-03-31', 'open', now() - interval '40 days');
SELECT pg_temp.bench_docs((SELECT id FROM public.financial_years WHERE status = 'open'),
                          '2026-04-01', '2027-03-31', 5400, 4500, 10000, 6000, false);

COMMIT;
ANALYZE;
