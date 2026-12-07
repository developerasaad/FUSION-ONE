// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * M16 Phase E read-only state probe: the EXACT TEST-baseline verification
 * (same shape as the seed tool's manifest + the checkpoint record), the
 * fixture-user state, schema version, and messaging-table hygiene.
 * NEVER writes. Run: bun .ztmp/e2e-state-probe.ts
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const loadEnv = (p: string) =>
  Object.fromEntries(
    readFileSync(p, 'utf8')
      .split('\n')
      .filter((l) => l.includes('=') && !l.startsWith('#'))
      .map((l) => {
        const i = l.indexOf('=')
        return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
      }),
  )
const env = loadEnv(join(HERE, '.env'))
if (!env.TEST_SUPABASE_DB_URL.includes('egdrnhtmclvhsfjvhyam')) {
  throw new Error('SAFETY ABORT: not the TEST project')
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })

const rows = async <T = any>(q: any) => (await q) as T[]
const j = (o: unknown) => JSON.stringify(o)

try {
  const mig = await rows(sql`SELECT max((split_part(version,'_',1))::int) AS v FROM public.schema_migrations`)
  console.log('schema_migrations max:', mig[0].v)

  const counts = await rows(sql`
    SELECT
      (SELECT count(*)::int FROM public.sales) AS sales,
      (SELECT count(*)::int FROM public.sales WHERE status = 'active') AS sales_active,
      (SELECT count(*)::int FROM public.purchases) AS purchases,
      (SELECT count(*)::int FROM public.purchase_items) AS purchase_items,
      (SELECT count(*)::int FROM public.sale_items) AS sale_items,
      (SELECT count(*)::int FROM public.payments_in) AS payments_in,
      (SELECT count(*)::int FROM public.payments_out) AS payments_out,
      (SELECT count(*)::int FROM public.account_transactions) AS ledger,
      (SELECT count(*)::int FROM public.inventory_items) AS devices,
      (SELECT count(*)::int FROM public.inventory_items WHERE status = 'in_stock') AS in_stock,
      (SELECT count(*)::int FROM public.trade_ins) AS trade_ins,
      (SELECT count(*)::int FROM public.proforma_invoices) AS proformas,
      (SELECT count(*)::int FROM public.parties) AS parties,
      (SELECT count(*)::int FROM public.financial_years) AS fys,
      (SELECT count(*)::int FROM public.financial_year_closings) AS closings,
      (SELECT count(*)::int FROM public.bank_accounts) AS accounts,
      (SELECT count(*)::int FROM public.payment_modes) AS modes`)
  console.log('manifest:', j(counts[0]))

  const fyCounts = await rows(sql`
    SELECT to_char(f.start_date,'YYYY-MM-DD') AS label,
      (SELECT count(*)::int FROM public.sales s WHERE s.financial_year_id = f.id) AS sales,
      (SELECT count(*)::int FROM public.purchases p WHERE p.financial_year_id = f.id) AS purchases,
      (SELECT count(*)::int FROM public.proforma_invoices pr WHERE pr.financial_year_id = f.id) AS proformas
    FROM public.financial_years f ORDER BY f.start_date`)
  for (const r of fyCounts) console.log('FY', r.label, '→', r.sales, 'sales /', r.purchases, 'purchases /', r.proformas, 'proformas')

  const orphans = await rows(sql`
    SELECT count(*)::int AS orphaned FROM public.account_transactions t
    WHERE t.reference_type = 'payment_in'  AND NOT EXISTS (SELECT 1 FROM public.payments_in x WHERE x.id = t.reference_id)
       OR t.reference_type = 'payment_out' AND NOT EXISTS (SELECT 1 FROM public.payments_out x WHERE x.id = t.reference_id)
       OR t.reference_type = 'sale'        AND NOT EXISTS (SELECT 1 FROM public.sales x WHERE x.id = t.reference_id)
       OR t.reference_type = 'purchase'    AND NOT EXISTS (SELECT 1 FROM public.purchases x WHERE x.id = t.reference_id)
       OR t.reference_type = 'add_funds'   AND NOT EXISTS (SELECT 1 FROM public.account_fund_entries x WHERE x.id = t.reference_id)
       OR t.reference_type = 'transfer'    AND NOT EXISTS (SELECT 1 FROM public.account_transfers x WHERE x.id = t.reference_id)`)
  console.log('orphaned ledger rows:', orphans[0].orphaned)

  const msg = await rows(sql`
    SELECT
      (SELECT count(*)::int FROM public.message_jobs) AS jobs,
      (SELECT count(*)::int FROM public.message_deliveries) AS deliveries,
      (SELECT count(*)::int FROM public.message_webhook_events) AS events,
      (SELECT count(*)::int FROM public.message_settings) AS settings,
      (SELECT count(*)::int FROM public.reminder_settings) AS reminder_settings,
      (SELECT count(*)::int FROM public.message_templates) AS templates,
      (SELECT count(*)::int FROM public.message_integration) AS integration`)
  console.log('messaging:', j(msg[0]))

  const users = await rows(sql`
    SELECT u.email, u.user_type, u.status,
      (u.password_hash IS NOT NULL) AS has_password,
      (SELECT count(*)::int FROM public.app_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS live_sessions
    FROM public.users u ORDER BY u.email`)
  for (const u of users) console.log('user:', u.email, '| role', u.role, '| status', u.status, '| pw', u.has_password, '| live sessions', u.live_sessions)

  const authUsers = await rows(sql`SELECT count(*)::int AS n FROM auth.users`)
  console.log('auth.users count:', authUsers[0].n)

  const tokens = await rows(sql`
    SELECT purpose, used_at IS NOT NULL AS used, count(*)::int AS n FROM public.auth_tokens GROUP BY purpose, used_at IS NOT NULL ORDER BY purpose`)
  console.log('auth_tokens:', tokens.length ? j(tokens) : 'none')

  const docs = await rows(sql`SELECT count(*)::int AS n FROM public.party_documents`)
  console.log('party_documents:', docs[0].n)
} finally {
  await sql.end()
}
console.log('PROBE DONE (read-only)')
