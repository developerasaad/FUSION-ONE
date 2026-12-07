// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSIONONE TEST-environment reset (TEST project ONLY — never production).
 *
 * Treats the TEST Supabase project as a fresh installation:
 *   - wipes ALL application data (business tables incl. public.users),
 *   - removes ALL auth users (via the Admin API — hygiene for the legacy
 *     Supabase-Auth rows; public.users is truncated directly in step 1,
 *     decoupled from auth.users since migration 0054),
 *   - PRESERVES the schema: migrations history, tables, constraints,
 *     functions, triggers, RLS policies, storage buckets/policies.
 *
 * Verification after reset: every business table is empty, auth.users is
 * empty, object counts (tables/functions/policies) are unchanged, buckets
 * survive. Exit code is non-zero when anything is not clean.
 *
 * Usage (from database/tools):
 *   bun run reset-test.ts   # uses TEST_SUPABASE_DB_URL + TEST_SUPABASE_SECRET_KEY from .env
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function loadEnv(): Record<string, string> {
  const raw = readFileSync(join(HERE, '.env'), 'utf8')
  return Object.fromEntries(
    raw
      .split('\n')
      .filter((l) => l.includes('=') && !l.startsWith('#'))
      .map((l) => {
        const i = l.indexOf('=')
        return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
      }),
  )
}

const env = loadEnv()
const DB_URL = process.env.FUSIONONE_ADMIN_DB_URL || env.TEST_SUPABASE_DB_URL
const SB_URL = env.TEST_SUPABASE_URL
const SECRET = env.TEST_SUPABASE_SECRET_KEY
// --local-isolated: explicit opt-in for a disposable ISOLATED LOCAL
// PostgreSQL database (localhost DSN) built from the canonical chain via
// apply.ts + the platform shim. The Supabase platform API purges
// (auth-users Admin API, storage-object API) are local-mode no-ops: those
// platform services do not exist locally, and the SQL wipes cover the
// application data. LIVE/production refs stay refused.
const LOCAL_ISOLATED = process.argv.includes('--local-isolated')
const isLocalHostDSN = (dsn: string): boolean => {
  const host = (dsn.match(/@([^:/@]+)[:/]/) || [])[1] || ''
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}
if (LOCAL_ISOLATED) {
  if (!isLocalHostDSN(DB_URL)) {
    throw new Error('SAFETY ABORT: --local-isolated requires a localhost DSN (the disposable isolated database).')
  }
  console.log('[local-isolated] verified disposable local database target:', DB_URL)
} else {
  if (!DB_URL || !SB_URL || !SECRET) {
    throw new Error('TEST_SUPABASE_DB_URL / TEST_SUPABASE_URL / TEST_SUPABASE_SECRET_KEY required in .env')
  }
  // SAFETY (spec §12.3): positively assert the exact TEST project reference
  // before ANY destructive operation, and refuse the production reference.
  if (!DB_URL.includes('egdrnhtmclvhsfjvhyam')) {
    throw new Error('SAFETY ABORT: the connection is not the TEST project (egdrnhtmclvhsfjvhyam).')
  }
}
if (DB_URL.includes('jzdnesudczqksghosmmx') || (SB_URL || '').includes('jzdnesudczqksghosmmx')) {
  throw new Error('SAFETY ABORT: the PRODUCTION project reference is configured — refusing to reset.')
}
if (DB_URL.includes('hahrncmeccjaxekydpsn')) {
  throw new Error('SAFETY ABORT: the LIVE VM database reference is configured — refusing to reset.')
}

const sql = postgres(DB_URL, { max: 1, prepare: false, idle_timeout: 5 })

async function admin(path: string, method: string, body?: unknown) {
  const res = await fetch(`${SB_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', apikey: SECRET, Authorization: `Bearer ${SECRET}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => null) }
}

// Every public data table EXCEPT schema_migrations (migration history is
// preserved) and the migration-seeded role/permission catalog (roles,
// permissions, role_permissions — 0041/0042 seed them once; they are
// schema-catalog, not application data). Includes the closing-record
// tables (0021), party documents (0016), the messaging tables (0028+),
// the current auth model tables (0063/0066 — auth_transactions,
// auth_challenges, auth_challenge_deliveries; the legacy auth_tokens
// table was dropped by 0065), and the Alerts tables (0067 — alerts,
// alert_user_states, alert_email_deliveries) — TRUNCATE ... CASCADE
// would reach the FK-linked ones anyway, but they are listed explicitly
// so the post-reset verification proves they are empty too.
const BUSINESS_TABLES = [
  'account_fund_entries',
  'account_transactions',
  'account_transfers',
  'alert_email_deliveries',
  'alert_user_states',
  'alerts',
  'app_sessions',
  'audit_events',
  'auth_challenge_deliveries',
  'auth_challenges',
  'auth_transactions',
  'bank_accounts',
  'closing_account_balances',
  'closing_inventory_items',
  'closing_payables',
  'closing_receivables',
  'closing_validation_results',
  'financial_year_closings',
  'financial_years',
  'inventory_items',
  'message_deliveries',
  'message_integration',
  'message_jobs',
  'message_settings',
  'message_webhook_events',
  'parties',
  'party_documents',
  'payment_modes',
  'payments_in',
  'payments_out',
  'proforma_invoice_items',
  'proforma_invoices',
  'proforma_trade_ins',
  'purchase_items',
  'purchases',
  'reminder_settings',
  'sale_items',
  'sales',
  'store',
  'trade_ins',
  'users',
]

async function main() {
  // ── 0. Pre-reset snapshot (to prove the schema survives) ──────────────
  const before = {
    tables: await sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`,
    functions: await sql`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace`,
    policies: await sql`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public'`,
    triggers: await sql`SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace`,
    migrations: await sql`SELECT count(*)::int AS n FROM public.schema_migrations`,
  }
  console.log(
    `before: tables=${before.tables[0].n} functions=${before.functions[0].n} policies=${before.policies[0].n} triggers=${before.triggers[0].n} migrations=${before.migrations[0].n}`,
  )

  // ── 1. Wipe application data (business tables), preserving schema ─────
  // This MUST happen BEFORE auth-user deletion. closed_by on financial_years
  // and financial_year_closings references public.users ON DELETE SET NULL:
  // nulling the closing actor requires UPDATE privileges on those closed-year
  // audit tables — privileges the auth service's role (supabase_auth_admin)
  // deliberately does NOT hold, and the 0024 write guard would reject such
  // updates anyway. Deleting an auth user whose account closed a year
  // therefore fails inside the FK cascade (Admin API 500) — the audit trail
  // is protected rather than silently erased. Truncating first removes those
  // references; the auth delete then only cascades into public.users (GRANT +
  // RLS policy from migration 0027). CASCADE handles FK ordering; RESTART
  // IDENTITY resets sequences.
  const quoted = BUSINESS_TABLES.map((t) => `public."${t}"`).join(', ')
  await sql.unsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`)
  console.log(`truncated ${BUSINESS_TABLES.length} business tables`)

  // ── 2. Remove ALL auth users (Admin API; public.users cascades) ───────
  if (LOCAL_ISOLATED) {
    // No hosted GoTrue in the isolated local platform shim: auth.users is
    // SQL-owned here (and empty of legacy rows); the TRUNCATE above already
    // wiped public.users.
    console.log('[local-isolated] skipping the Supabase Auth Admin API purge (no hosted platform)')
  } else {
  const { json: list } = await admin('/auth/v1/admin/users?per_page=1000', 'GET')
  const users: Array<{ id: string; email: string }> = list?.users ?? []
  console.log(`auth users to remove: ${users.length}${users.length ? ` (${users.map((u) => u.email).join(', ')})` : ''}`)
  for (const u of users) {
    // Hosted Supabase occasionally answers 5xx on the first delete of an
    // auth user (internal GoTrue delay — the same request succeeds moments
    // later). Retry with backoff so the deterministic reset is resilient.
    let status = 0
    let body = ''
    for (let attempt = 1; attempt <= 5; attempt++) {
      ;({ status, body } = await admin(`/auth/v1/admin/users/${u.id}`, 'DELETE'))
      if (status < 500) break
      console.log(`  delete ${u.email} → ${status} (transient server error — retry ${attempt}/5): ${body.slice(0, 300)}`)
      await new Promise((r) => setTimeout(r, 2000))
    }
    console.log(`  deleted ${u.email} → ${status}`)
  }
  // The Admin API acknowledges before the auth-schema rows physically
  // disappear — wait (bounded) until auth.users has actually drained.
  for (let attempt = 0; attempt < 20; attempt++) {
    const left = await sql`SELECT count(*)::int AS n FROM auth.users`
    if (left[0].n === 0) break
    if (attempt === 19) {
      console.error(`  FAIL  auth.users still not empty after deletion (${left[0].n} rows)`)
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  }

  // Storage objects belonging to app data (buckets/policies survive).
  // Supabase protects storage tables from direct SQL deletes — use the
  // Storage API per object when any exist.
  if (LOCAL_ISOLATED) {
    // No hosted Storage service in the isolated local platform shim: the
    // objects table (if any rows) is SQL-owned and safe to empty directly.
    const left = await sql`DELETE FROM storage.objects`
    console.log(`[local-isolated] removed ${left.count} local storage shim objects`)
  } else {
  const objs = await sql`SELECT bucket_id, name FROM storage.objects ORDER BY created_at`
  for (const o of objs) {
    const res = await fetch(`${SB_URL}/storage/v1/object/${o.bucket_id}/${o.name}`, {
      method: 'DELETE',
      headers: { apikey: SECRET, Authorization: `Bearer ${SECRET}` },
    })
    console.log(`  deleted storage object ${o.bucket_id}/${o.name} → ${res.status}`)
  }
  console.log(`deleted ${objs.length} storage objects`)
  }

  // ── 3. Post-reset verification ────────────────────────────────────────
  // The Admin API acknowledges before the auth-schema rows physically
  // disappear — wait (bounded) once more before asserting emptiness.
  for (let attempt = 0; attempt < 20; attempt++) {
    const left = await sql`SELECT count(*)::int AS n FROM auth.users`
    if (left[0].n === 0) break
    await new Promise((r) => setTimeout(r, 500))
  }
  let failures = 0
  for (const t of BUSINESS_TABLES) {
    const n = await sql.unsafe(`SELECT count(*)::int AS n FROM public."${t}"`)
    if (n[0].n !== 0) {
      failures++
      console.error(`  FAIL  table ${t} not empty: ${n[0].n} rows`)
    }
  }
  const authLeft = await sql`SELECT count(*)::int AS n FROM auth.users`
  if (authLeft[0].n !== 0) {
    failures++
    console.error(`  FAIL  auth.users not empty: ${authLeft[0].n}`)
  }
  const after = {
    tables: await sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`,
    functions: await sql`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace`,
    policies: await sql`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public'`,
    triggers: await sql`SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace`,
    migrations: await sql`SELECT count(*)::int AS n FROM public.schema_migrations`,
  }
  console.log(
    `after:  tables=${after.tables[0].n} functions=${after.functions[0].n} policies=${after.policies[0].n} triggers=${after.triggers[0].n} migrations=${after.migrations[0].n}`,
  )
  const same =
    before.tables[0].n === after.tables[0].n &&
    before.functions[0].n === after.functions[0].n &&
    before.policies[0].n === after.policies[0].n &&
    before.triggers[0].n === after.triggers[0].n &&
    before.migrations[0].n === after.migrations[0].n
  if (!same) {
    failures++
    console.error('  FAIL  schema object counts changed')
  }
  const buckets = await sql`SELECT count(*)::int AS n FROM storage.buckets`
  if (buckets[0].n < 2) {
    failures++
    console.error(`  FAIL  storage buckets missing (${buckets[0].n})`)
  }

  console.log(failures === 0 ? '\nRESET OK — TEST environment is a fresh installation (schema preserved).' : `\nRESET FAILED (${failures} problems)`)
  await sql.end()
  if (failures !== 0) process.exit(1)
}

main().catch(async (e) => {
  console.error(e)
  try {
    await sql.end()
  } catch {}
  process.exit(1)
})
