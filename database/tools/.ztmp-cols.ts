// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = dirname(fileURLToPath(import.meta.url))
const env = Object.fromEntries(readFileSync(join(HERE, '.env'), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(l.indexOf('=') + 1).trim()] }))
const sql = postgres(process.env.FUSIONONE_DB_URL || env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false, idle_timeout: 5 })
for (const t of ['sales','sale_items','parties','payment_modes','bank_accounts','payments_in']) {
  const cols = await sql`select column_name, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name=${t} order by ordinal_position`
  console.log(`\n=== ${t} ===`)
  for (const c of cols) console.log(`  ${c.column_name} null=${c.is_nullable} def=${c.column_default ?? '—'}`)
}
await sql.end()
