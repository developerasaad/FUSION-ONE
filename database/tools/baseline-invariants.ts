// Copyright (c) 2026 developerasaad
// All rights reserved.

/** Read-only authoritative invariant check for the restored TEST baseline. */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })

const rows = await sql`
  SELECT ba.name,
         COALESCE(SUM(CASE at.type WHEN 'credit' THEN at.amount ELSE -at.amount END), 0)::numeric(14,2) AS balance,
         COUNT(at.id) AS txn_rows
  FROM public.bank_accounts ba
  LEFT JOIN public.account_transactions at ON at.bank_account_id = ba.id
  GROUP BY ba.name ORDER BY ba.name`
console.log('ACCOUNT BALANCES + TRANSACTION ROWS:')
for (const r of rows) console.log(`  ${r.name}: ${r.balance} (${r.txn_rows} rows)`)

const total = await sql`SELECT count(*)::int n FROM public.account_transactions`
console.log(`TOTAL account_transactions: ${total[0].n}`)

const fy = await sql`
  SELECT fy.start_date::text || ' → ' || fy.end_date::text AS name, fy.status,
    (SELECT count(*) FROM public.sales s WHERE s.financial_year_id = fy.id) AS sales,
    (SELECT count(*) FROM public.purchases p WHERE p.financial_year_id = fy.id) AS purchases,
    (SELECT count(*) FROM public.proforma_invoices pr WHERE pr.financial_year_id = fy.id) AS proformas
  FROM public.financial_years fy ORDER BY fy.start_date`
console.log('FINANCIAL YEARS:')
for (const r of fy) console.log(`  ${r.name} [${r.status}]: sales=${r.sales} purchases=${r.purchases} proformas=${r.proformas}`)

const sessions = await sql`SELECT count(*)::int n FROM public.app_sessions`
const users = await sql`SELECT count(*)::int n FROM public.users`
console.log(`users=${users[0].n} app_sessions=${sessions[0].n}`)

const items = await sql`SELECT count(*)::int n FROM public.inventory_items`
const parties = await sql`SELECT count(*)::int n FROM public.parties`
const tradeins = await sql`SELECT count(*)::int n FROM public.trade_ins`
console.log(`inventory_items=${items[0].n} parties=${parties[0].n} trade_ins=${tradeins[0].n}`)

const store = await sql`SELECT name, onboarding_complete FROM public.store LIMIT 2`
console.log('STORE:', store.map((s) => `${s.name} (onboarding_complete=${s.onboarding_complete})`).join(', '))

await sql.end()
