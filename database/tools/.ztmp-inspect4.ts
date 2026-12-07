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
for (const name of ['create_auto_invoice_job','create_auto_receipt_job']) {
  const d = await sql`select pg_get_functiondef(p.oid) as def, n.nspname as schema from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proname=${name} and n.nspname in ('private','public')`
  console.log(`\n########## ${d[0]?.schema}.${name} ##########`)
  console.log(d[0]?.def ?? 'NOT FOUND')
}
console.log('\n=== messaging table rows in TEST baseline ===')
const counts = await sql`select
  (select count(*) from message_jobs) as jobs,
  (select count(*) from message_deliveries) as deliveries,
  (select count(*) from message_webhook_events) as events,
  (select count(*) from message_templates) as templates,
  (select count(*) from message_settings) as settings,
  (select count(*) from message_integration) as integration,
  (select count(*) from reminder_settings) as reminders`
console.log(JSON.stringify(counts[0], null, 2))
const st = await sql`select auto_send_sale, auto_send_purchase, auto_send_proforma, auto_send_receipt_in, auto_send_receipt_out, payment_details_enabled, payment_upi_id, payment_qr_storage_path from message_settings where singleton=1`
console.log('settings row:', JSON.stringify(st[0] ?? null))
const tpl = await sql`select logical_key, status, meta_template_name from message_templates order by logical_key`
for (const t of tpl) console.log(`  template ${t.logical_key}: status=${t.status} name=${t.meta_template_name}`)
const it = await sql`select display_phone, account_status, last_webhook_at from message_integration where singleton=1`
console.log('integration:', JSON.stringify(it[0] ?? null))
console.log('\n=== storage buckets ===')
// can't list buckets without storage API; check via public? skip
await sql.end()
