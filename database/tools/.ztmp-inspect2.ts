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

console.log('=== trigger function def (private.notify_message_job_ready) + trigger def ===')
const tf = await sql`select n.nspname as schema, p.proname, pg_get_functiondef(p.oid) as def
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where p.proname='notify_message_job_ready'`
for (const f of tf) console.log(`-- ${f.schema}.${f.proname}\n${f.def}\n`)
const tg = await sql`select pg_get_triggerdef(oid) as def from pg_catalog.pg_trigger where tgname='trg_message_job_ready' and not tgisinternal`
for (const t of tg) console.log(t.def + '\n')

console.log('=== RPC signatures (prosecdef) ===')
const rpcs = await sql`
  select p.proname, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef as secdef
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in (
    'claim_due_message_jobs','recover_expired_message_jobs','complete_message_job',
    'retry_message_job','cancel_message_job','poke_message_job',
    'upsert_reminder_config','trigger_reminder_now','advance_message_delivery',
    'messages_overview','record_webhook_event')
  order by p.proname`
for (const r of rpcs) console.log(`  ${r.proname}(${r.args}) security_definer=${r.secdef}`)

console.log('\n=== EXECUTE grants to fusion_app ===')
const fgrants = await sql`
  select p.proname, has_function_privilege('fusion_app', p.oid, 'EXECUTE') as exec_ok
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in (
    'claim_due_message_jobs','recover_expired_message_jobs','complete_message_job',
    'retry_message_job','cancel_message_job','poke_message_job',
    'upsert_reminder_config','trigger_reminder_now','advance_message_delivery',
    'messages_overview','record_webhook_event')
  order by p.proname`
for (const g of fgrants) console.log(`  EXECUTE ${g.proname}: fusion_app=${g.exec_ok}`)

console.log('\n=== messages_overview() def ===')
const ov = await sql`select pg_get_functiondef(oid) as def from pg_proc where proname='messages_overview' and pronamespace='public'::regnamespace`
console.log(ov[0]?.def ?? 'NOT FOUND')

console.log('\n=== advance_message_delivery def (head) ===')
const ad = await sql`select pg_get_functiondef(oid) as def from pg_proc where proname='advance_message_delivery' and pronamespace='public'::regnamespace`
console.log((ad[0]?.def ?? 'NOT FOUND').slice(0, 1200))
await sql.end()
