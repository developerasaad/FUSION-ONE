# Copyright (c) 2026 developerasaad
# All rights reserved.
#
# The dashboard section workload measurement: runs every section's REAL
# SQL (the exact statements the Go layer executes, parameterized like the
# live requests) through psql EXPLAIN (ANALYZE, BUFFERS) repeated times,
# and reports p50/p95 execution milliseconds, the plan's index access and
# buffer counts. Pure measurement — no performance claims beyond the
# numbers printed here.
import argparse
import re
import statistics
import subprocess
import sys

PG = ["psql", "-X", "-A", "-t", "-q"]

# The exact section statements (parameterized: $fy / $from / $to / $today).
# Kept character-for-character aligned with
# server/internal/domain/analytics/queries.go (the dashboard section
# statements + the shared financial trend statement).
QUERIES = {
    "summary/outstanding-position": """
        SELECT (SELECT COALESCE(sum(s.due), 0) FROM public.sales s
                 WHERE s.status = 'active' AND s.due > 0) AS receivables,
               (SELECT count(*) FROM public.sales s
                 WHERE s.status = 'active' AND s.due > 0) AS receivable_docs,
               (SELECT COALESCE(sum(pu.due), 0) FROM public.purchases pu
                         WHERE pu.status = 'active' AND pu.due > 0) AS payables,
               (SELECT count(*) FROM public.purchases pu
                 WHERE pu.status = 'active' AND pu.due > 0) AS payable_docs
    """,
    "summary/sales": """
        SELECT COALESCE(sum(s.final_total), 0) AS period_total,
               (SELECT count(*) FROM public.sale_items si
                  JOIN public.sales s2 ON s2.id = si.sale_id
                 WHERE s2.financial_year_id = :'fy'::uuid AND s2.status = 'active'
                   AND s2.date >= :'from'::date AND s2.date <= :'to'::date) AS phones,
               COALESCE(sum(s.final_total) FILTER (WHERE s.date = :'today'::date), 0) AS today_total
          FROM public.sales s
         WHERE s.financial_year_id = :'fy'::uuid
           AND s.status = 'active'
           AND s.date >= :'from'::date AND s.date <= :'to'::date
    """,
    "summary/purchases": """
        SELECT COALESCE(sum(pu.total), 0) AS period_total,
               (SELECT count(*) FROM public.purchase_items ppi
                  JOIN public.purchases pu2 ON pu2.id = ppi.purchase_id
                 WHERE pu2.financial_year_id = :'fy'::uuid AND pu2.status = 'active'
                   AND pu2.date >= :'from'::date AND pu2.date <= :'to'::date
                   AND NOT (pu2.bill_number LIKE 'PUR-TRD-%')
                   AND NOT (SELECT COALESCE(bool_and(ii.source = 'trade_in'), false)
                              FROM public.purchase_items ppi2
                              JOIN public.inventory_items ii ON ii.id = ppi2.inventory_item_id
                             WHERE ppi2.purchase_id = pu2.id)) AS phones,
               COALESCE(sum(pu.total) FILTER (WHERE pu.date = :'today'::date), 0) AS today_total
          FROM public.purchases pu
          JOIN LATERAL (
            SELECT (pu.bill_number LIKE 'PUR-TRD-%')
                OR (SELECT count(*) > 0 AND COALESCE(bool_and(ii.source = 'trade_in'), false)
                      FROM public.purchase_items ppi
                      JOIN public.inventory_items ii ON ii.id = ppi.inventory_item_id
                     WHERE ppi.purchase_id = pu.id)
                 AS virtual
          ) vpg ON true
         WHERE pu.financial_year_id = :'fy'::uuid
           AND pu.status = 'active'
           AND NOT vpg.virtual
           AND pu.date >= :'from'::date AND pu.date <= :'to'::date
    """,
    "business-activity/business-daily": """
        SELECT to_char(x.date, 'YYYY-MM-DD') AS bucket,
               COALESCE(sum(x.sales), 0)        AS sales,
               COALESCE(sum(x.purchases), 0)    AS purchases,
               COALESCE(sum(x.payments_in), 0)  AS payments_in,
               COALESCE(sum(x.payments_out), 0) AS payments_out
          FROM (
                    SELECT s.date, s.final_total AS sales, 0::numeric AS purchases, 0::numeric AS payments_in, 0::numeric AS payments_out
                      FROM public.sales s
                     WHERE s.financial_year_id = :'fy'::uuid AND s.status = 'active' AND s.date >= :'from'::date AND s.date <= :'to'::date
                    UNION ALL
                    SELECT pu.date, 0::numeric AS sales, sum(pu.total) AS purchases, 0::numeric AS payments_in, 0::numeric AS payments_out
                      FROM public.purchases pu
                      JOIN LATERAL (
                        SELECT (pu.bill_number LIKE 'PUR-TRD-%')
                            OR (SELECT count(*) > 0 AND COALESCE(bool_and(ii.source = 'trade_in'), false)
                                  FROM public.purchase_items ppi
                                  JOIN public.inventory_items ii ON ii.id = ppi.inventory_item_id
                                 WHERE ppi.purchase_id = pu.id)
                             AS virtual
                      ) vpg ON true
                     WHERE pu.financial_year_id = :'fy'::uuid AND pu.status = 'active' AND NOT vpg.virtual AND pu.date >= :'from'::date AND pu.date <= :'to'::date
                     GROUP BY pu.date
          ) x
         GROUP BY 1
    """,
    "business-activity/payments-monthly": """
        SELECT to_char(x.date, 'YYYY-MM') AS bucket,
               COALESCE(sum(x.sales), 0)        AS sales,
               COALESCE(sum(x.purchases), 0)    AS purchases,
               COALESCE(sum(x.payments_in), 0)  AS payments_in,
               COALESCE(sum(x.payments_out), 0) AS payments_out
          FROM (
                    SELECT pi.date, 0::numeric AS sales, 0::numeric AS purchases, sum(pi.amount) AS payments_in, 0::numeric AS payments_out
                      FROM public.payments_in pi
                     WHERE pi.financial_year_id = :'fy'::uuid AND pi.date >= :'from'::date AND pi.date <= :'to'::date
                     GROUP BY pi.date
                    UNION ALL
                    SELECT po.date, 0::numeric AS sales, 0::numeric AS purchases, 0::numeric AS payments_in, sum(po.amount) AS payments_out
                      FROM public.payments_out po
                     WHERE po.financial_year_id = :'fy'::uuid AND po.date >= :'from'::date AND po.date <= :'to'::date
                     GROUP BY po.date
          ) x
         GROUP BY 1
    """,
    "payment-overview/sales": """
        SELECT count(*) AS total,
               count(*) FILTER (WHERE s.due <= 0) AS paid,
               count(*) FILTER (WHERE s.due > 0 AND s.paid > 0) AS partial,
               count(*) FILTER (WHERE s.due > 0 AND s.paid <= 0) AS unpaid,
               count(*) FILTER (WHERE s.final_total <= 0) AS zero_payable,
               COALESCE(sum(s.final_total), 0) AS payable,
               COALESCE(sum(s.paid), 0) AS paid_amount,
               COALESCE(sum(s.due), 0) AS outstanding
          FROM public.sales s
         WHERE s.financial_year_id = :'fy'::uuid
           AND s.status = 'active'
           AND s.date >= :'from'::date AND s.date <= :'to'::date
    """,
    "payment-overview/closing-sales": """
        SELECT count(*) AS total,
               count(*) FILTER (WHERE due_close <= 0) AS paid,
               count(*) FILTER (WHERE due_close > 0 AND due_close < final_total) AS partial,
               count(*) FILTER (WHERE due_close > 0 AND due_close >= final_total) AS unpaid,
               count(*) FILTER (WHERE final_total <= 0) AS zero_payable,
               COALESCE(sum(final_total), 0) AS payable,
               COALESCE(sum(final_total - due_close), 0) AS paid_amount,
               COALESCE(sum(due_close), 0) AS outstanding
          FROM (
            SELECT s.final_total, COALESCE(cr.amount, 0) AS due_close
              FROM public.sales s
              LEFT JOIN public.closing_receivables cr
                ON cr.sale_id = s.id
               AND cr.closing_id = (SELECT c.id FROM public.financial_year_closings c
                                      WHERE c.financial_year_id = s.financial_year_id)
             WHERE s.financial_year_id = :'fy'::uuid
               AND s.status = 'active'
          ) x
    """,
    "stock": """
        SELECT count(*) AS units,
               COALESCE(sum(inv.purchase_price), 0) AS cost_value,
               COALESCE(sum(inv.base_selling_price), 0) AS selling_value,
               count(*) FILTER (WHERE inv.source <> 'trade_in') AS regular_units,
               count(*) FILTER (WHERE inv.source = 'trade_in') AS trade_in_units
          FROM public.inventory_items inv
         WHERE inv.status = 'in_stock'
    """,
    "recent-activity": """
        WITH recent AS (
          SELECT * FROM (
            SELECT 0 AS rank, 'sale'::text AS kind, s.id::text AS record_id, s.bill_number AS bill, pt.name AS party_name,
                   s.final_total AS amount, s.date AS date, s.created_at AS created_at, s.bill_number AS tie,
                   s.status AS status,
                   (SELECT count(*) FROM public.sale_items si WHERE si.sale_id = s.id) AS devices
              FROM public.sales s
              LEFT JOIN public.parties pt ON pt.id = s.party_id
             WHERE s.financial_year_id = :'fy'::uuid
             ORDER BY s.date DESC, s.created_at DESC, s.bill_number ASC
             LIMIT 5
          ) q1
          UNION ALL
          SELECT * FROM (
            SELECT 1, 'purchase'::text, pu.id::text, pu.bill_number, pt.name, pu.total, pu.date, pu.created_at, pu.bill_number,
                   pu.status,
                   (SELECT count(*) FROM public.purchase_items ppi WHERE ppi.purchase_id = pu.id)
              FROM public.purchases pu
              LEFT JOIN public.parties pt ON pt.id = pu.party_id
             WHERE pu.financial_year_id = :'fy'::uuid
               AND NOT (pu.bill_number LIKE 'PUR-TRD-%')
               AND NOT (SELECT COALESCE(bool_and(ii.source = 'trade_in'), false)
                          FROM public.purchase_items ppi
                          JOIN public.inventory_items ii ON ii.id = ppi.inventory_item_id
                         WHERE ppi.purchase_id = pu.id)
             ORDER BY pu.date DESC, pu.created_at DESC, pu.bill_number ASC
             LIMIT 5
          ) q2
          UNION ALL
          SELECT * FROM (
            SELECT 2, 'payment_in'::text, 'in-' || pi.id::text, NULL::text, pt.name, pi.amount, pi.date, pi.created_at, 'in-' || pi.id::text,
                   NULL::text, NULL::bigint
              FROM public.payments_in pi
              LEFT JOIN public.parties pt ON pt.id = pi.party_id
             WHERE pi.financial_year_id = :'fy'::uuid
             ORDER BY pi.date DESC, pi.created_at DESC, 'in-' || pi.id::text ASC
             LIMIT 5
          ) q3
          UNION ALL
          SELECT * FROM (
            SELECT 3, 'payment_out'::text, 'out-' || po.id::text, NULL::text, pt.name, po.amount, po.date, po.created_at, 'out-' || po.id::text,
                   NULL::text, NULL::bigint
              FROM public.payments_out po
              LEFT JOIN public.parties pt ON pt.id = po.party_id
             WHERE po.financial_year_id = :'fy'::uuid
             ORDER BY po.date DESC, po.created_at DESC, 'out-' || po.id::text ASC
             LIMIT 5
          ) q4
        )
        SELECT kind, record_id, bill, party_name, amount, date::text AS date, status, devices
          FROM recent
         ORDER BY date DESC, created_at DESC, rank ASC, tie ASC
         LIMIT 5
    """,
}

# The payment-write overhead probe: the write path every business payment
# executes — a REAL value change on the paid/due columns (the columns the
# candidate partial indexes carry), so index maintenance work is included.
WRITE_PROBE = """
        UPDATE public.sales SET paid = paid + 1, due = due - 1
         WHERE id IN (SELECT id FROM public.sales WHERE status='active' AND due > 1 ORDER BY id LIMIT 200)
"""

VPG_JOIN = "JOIN LATERAL (SELECT (pu.bill_number LIKE 'PUR-TRD-%') OR (SELECT count(*) > 0 AND COALESCE(bool_and(ii.source = 'trade_in'), false) FROM public.purchase_items ppi JOIN public.inventory_items ii ON ii.id = ppi.inventory_item_id WHERE ppi.purchase_id = pu.id) AS virtual) vpg ON true"


def psql_variants(db, sql, params):
    args = PG + ["-d", db, "-v", f"fy={params['fy']}", "-v", f"from={params['from']}",
                 "-v", f"to={params['to']}", "-v", f"today={params['today']}"]
    return subprocess.run(args, input=sql, capture_output=True, text=True, check=True).stdout


def scalar(db, sql):
    return subprocess.run(PG + ["-d", db, "-c", sql], capture_output=True, text=True,
                           check=True).stdout.strip()


def explain_once(db, sql, params):
    wrapped = f"EXPLAIN (ANALYZE, BUFFERS) {sql}"
    out = psql_variants(db, wrapped, params)
    exec_time = float(re.search(r"Execution Time: ([0-9.]+) ms", out).group(1))
    plan_time = float(re.search(r"Planning Time: ([0-9.]+) ms", out).group(1))
    buffers = sum(int(m) for m in re.findall(r"Buffers: .*?hit=([0-9]+)", out)) or 0
    buffers_read = sum(int(m) for m in re.findall(r"Buffers: .*?read=([0-9]+)", out)) or 0
    rows = max(int(m) for m in re.findall(r"rows=([0-9]+)", out)) if "rows=" in out else 0
    return exec_time, plan_time, buffers, buffers_read, rows, out


def pct(values, q):
    ordered = sorted(values)
    idx = min(len(ordered) - 1, int(round(q * (len(ordered) - 1))))
    return ordered[idx]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--phase", required=True, choices=["before", "after"])
    parser.add_argument("--runs", type=int, default=30)
    args = parser.parse_args()
    db = "fusionone_bench"

    open_fy = scalar(db, "SELECT id FROM public.financial_years WHERE status='open'")
    closed_fy = scalar(db, "SELECT id FROM public.financial_years WHERE start_date::text='2025-04-01'")
    today = "2026-12-09"
    month = {"fy": open_fy, "from": "2026-12-01", "to": today, "today": today}
    fytd = {"fy": open_fy, "from": "2026-04-01", "to": today, "today": today}
    closed = {"fy": closed_fy, "from": "2025-04-01", "to": "2026-03-31", "today": ""}

    param_map = {
        "summary/outstanding-position": month,
        "summary/sales": month,
        "summary/purchases": month,
        "business-activity/business-daily": month,
        "business-activity/payments-monthly": fytd,
        "payment-overview/sales": month,
        "payment-overview/closing-sales": closed,
        "stock": month,
        "recent-activity": fytd,
    }

    print(f"\n== phase: {args.phase} — runs per query: {args.runs} ==")
    print(f"dataset: sales=12000 purchases=10000 payments_in=20000 payments_out=12000 inventory=15000")
    results = {}
    for name, sql in QUERIES.items():
        params = param_map[name]
        # warm-up run, then measured runs
        explain_once(db, sql, params)
        samples, buffers, reads, rows = [], 0, 0, 0
        plan = ""
        for _ in range(args.runs):
            exec_time, _, buf, read, row, out = explain_once(db, sql, params)
            samples.append(exec_time)
            buffers, reads, rows = buf, read, row
            plan = out
        results[name] = samples
        print(f"{name:42s} p50={pct(samples,0.5):7.2f}ms p95={pct(samples,0.95):7.2f}ms "
              f"rows={rows:>6} hit={buffers:>5} read={reads:>4}")

    # Write overhead probe (the payment-update path).
    samples = []
    for _ in range(args.runs):
        out = subprocess.run(PG + ["-d", db, "-c", f"EXPLAIN (ANALYZE, BUFFERS) {WRITE_PROBE}"],
                             capture_output=True, text=True, check=True).stdout
        samples.append(float(re.search(r"Execution Time: ([0-9.]+) ms", out).group(1)))
    print(f"{'write/payment-update-probe':42s} p50={pct(samples,0.5):7.2f}ms p95={pct(samples,0.95):7.2f}ms")

    if args.phase == "before":
        with open("/tmp/bench_before.json", "w") as fh:
            import json
            json.dump(results, fh)
    else:
        import json
        try:
            with open("/tmp/bench_before.json") as fh:
                before = json.load(fh)
            print("\n== before → after (p50) ==")
            for name, samples in results.items():
                if name in before:
                    b = pct(before[name], 0.5)
                    a = pct(samples, 0.5)
                    print(f"{name:42s} {b:7.2f}ms → {a:7.2f}ms ({(a - b):+.2f}ms)")
        except FileNotFoundError:
            pass


if __name__ == "__main__":
    main()
