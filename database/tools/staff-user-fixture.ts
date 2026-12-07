// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * TEST fixture: create/remove a staff ('user'-role) test account for the
 * Go server's integration tests. Since 0054 public.users is self-sufficient
 * (no auth.users FK, no Supabase-Auth provisioning trigger), so the fixture
 * writes the row directly — no Supabase Admin API. The account's Go
 * password is set later through the account-setup flow itself.
 *
 *   bun run staff-user-fixture.ts create
 *   bun run staff-user-fixture.ts remove
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(join(HERE, '.env'), 'utf8')
const env = Object.fromEntries(
  raw.split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => {
    const i = l.indexOf('=')
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
  }),
)

const DB_URL = process.env.FUSIONONE_ADMIN_DB_URL || env.TEST_SUPABASE_DB_URL
if (!DB_URL) {
  throw new Error('TEST_SUPABASE_DB_URL required in .env')
}
// SAFETY: positively assert the ISOLATED TEST project; refuse every other
// known project reference. hahrncmeccjaxekydpsn (oregon) is the LIVE VM's
// database (real business activity + real WhatsApp deliveries) — same
// never-touch discipline as production jzdnesudczqksghosmmx.
// --local-isolated: explicit opt-in for a disposable ISOLATED LOCAL
// PostgreSQL database (localhost DSN required) built from the canonical
// migration chain via apply.ts + the platform shim. LIVE refs stay refused.
const LOCAL_ISOLATED = process.argv.includes('--local-isolated')
const TEST_REF = 'egdrnhtmclvhsfjvhyam'
const LIVE_REFS = ['hahrncmeccjaxekydpsn', 'jzdnesudczqksghosmmx']
const isLocalHostDSN = (dsn: string): boolean => {
  const host = (dsn.match(/@([^:/@]+)[:/]/) || [])[1] || ''
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}
if (LOCAL_ISOLATED) {
  if (!isLocalHostDSN(DB_URL)) {
    throw new Error('SAFETY ABORT: --local-isolated requires a localhost DSN (the disposable isolated database).')
  }
  console.log('[local-isolated] verified disposable local database target:', DB_URL)
} else if (!DB_URL.includes(TEST_REF)) {
  throw new Error('SAFETY ABORT: the connection is not the isolated TEST project (egdrnhtmclvhsfjvhyam).')
}
for (const ref of LIVE_REFS) {
  if (DB_URL.includes(ref)) {
    throw new Error(`SAFETY ABORT: the LIVE project reference ${ref} is configured — refusing.`)
  }
}

const STAFF_EMAIL = 'staff.e2e@fusionone.test'
const mode = process.argv[2]

const sql = postgres(DB_URL, { max: 1, prepare: false })

try {
  if (mode === 'remove') {
    const removed = await sql`DELETE FROM public.users WHERE email = ${STAFF_EMAIL} RETURNING id`
    if (removed.length > 0) {
      // app_sessions / auth_transactions cascade via their FKs.
      console.log(`staff fixture removed (${STAFF_EMAIL})`)
    } else {
      console.log('staff fixture already absent')
    }
  } else if (mode === 'create') {
    await sql`
      INSERT INTO public.users (id, email, user_type, status, display_name)
      VALUES (gen_random_uuid(), ${STAFF_EMAIL}, 'user', 'active', 'Test Staff')
      ON CONFLICT (email) DO UPDATE
        SET user_type = 'user', status = 'active', display_name = 'Test Staff'`
    const staff = (await sql`SELECT id FROM public.users WHERE email = ${STAFF_EMAIL}`)[0]
    await sql`DELETE FROM public.app_sessions WHERE user_id = ${staff.id}`
    await sql`UPDATE public.users SET password_hash = NULL, password_algo = NULL, password_updated_at = NULL WHERE id = ${staff.id}`
    console.log(`staff fixture ready (${STAFF_EMAIL}, role user, no Go password)`)
  } else {
    throw new Error('Usage: bun run staff-user-fixture.ts create|remove')
  }
} finally {
  await sql.end()
}
