// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * TEST fixture: clear owner.e2e's Go password so the LIVE activation flow
 * can re-provision it for browser E2E (the documented pattern from
 * IMPLEMENTATION_PROGRESS.md). TEST only; refuses production.
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const url = env.TEST_SUPABASE_DB_URL
if (!url.includes('egdrnhtmclvhsfjvhyam')) {
  throw new Error('SAFETY ABORT: not the TEST project')
}
const sql = postgres(url, { max: 1, prepare: false })
const r = await sql`
  UPDATE public.users
     SET password_hash = NULL, password_algo = NULL, password_updated_at = NULL
   WHERE email = 'owner.e2e@fusionone.test'
   RETURNING id, email
`
console.log(`cleared password for ${r.length} user(s): ${r.map((u: any) => u.email).join(', ')}`)
await sql.end()
