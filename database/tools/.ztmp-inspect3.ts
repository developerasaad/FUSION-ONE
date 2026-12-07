// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(join(HERE, '.env'), 'utf8')
const env = Object.fromEntries(raw.split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(l.indexOf('=') + 1).trim()] }))
const sql = postgres(process.env.FUSIONONE_DB_URL || env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false, idle_timeout: 5, connect_timeout: 10 })
for (const name of ['claim_due_message_jobs','complete_message_job','recover_expired_message_jobs','poke_message_job','retry_message_job','cancel_message_job','upsert_reminder_config','trigger_reminder_now']) {
  const d = await sql`select pg_get_functiondef(oid) as def from pg_proc where proname=${name} and pronamespace='public'::regnamespace`
  console.log(`\n########## ${name} ##########`)
  console.log(d[0]?.def ?? 'NOT FOUND')
}
await sql.end()
