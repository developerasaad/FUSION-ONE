// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { readFileSync } from 'node:fs'
const env = Object.fromEntries(readFileSync('.env','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(l.indexOf('=')+1).trim()]}))
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })
// 1. E2E cleanup: cancel-created jobs + deliveries + the E2E settings row +
//    the reminder config the E2E upserted (restore the empty baseline).
const j = await sql`delete from message_deliveries where job_id in (select id from message_jobs where created_at >= '2026-10-31 07:25:00')`
const j2 = await sql`delete from message_jobs where created_at >= '2026-10-31 07:25:00'`
const s = await sql`delete from message_settings`
const rs = await sql`delete from reminder_settings`
const ev = await sql`delete from message_webhook_events where dedupe_key = 'status:wamid-e2e-1:delivered'`
console.log('e2e cleanup: deliveries=', j.length, 'jobs=', j2.length, 'settings=', s.length, 'reminders=', rs.length, 'events=', ev.length)
// 2. Baseline verification.
const c = await sql`
select
 (select count(*) from purchases) as purchases,
 (select count(*) from inventory_items) as inventory,
 (select count(*) from sales) as sales,
 (select count(*) from proforma_invoices) as proformas,
 (select count(*) from trade_ins) as trade_ins,
 (select count(*) from bank_accounts) as accounts,
 (select count(*) from payment_modes) as modes,
 (select count(*) from payments_in) as payments_in,
 (select count(*) from payments_out) as payments_out,
 (select count(*) from message_jobs) as message_jobs,
 (select count(*) from message_deliveries) as deliveries,
 (select count(*) from message_webhook_events) as webhook_events,
 (select count(*) from message_settings) as settings,
 (select count(*) from message_templates) as templates,
 (select count(*) from message_integration) as integration,
 (select count(*) from reminder_settings) as reminder_settings`
console.log('baseline:', JSON.stringify(c[0], null, 2))
// FY counters.
const fy = await sql`select status, sale_counter, purchase_counter, proforma_counter from financial_years order by start_date`
for (const r of fy) console.log('FY', r.status, 'sale', r.sale_counter, 'purchase', r.purchase_counter, 'proforma', r.proforma_counter)
// Store singleton intact.
const st = await sql`select name from store where singleton=1`
console.log('store:', st[0]?.name)
await sql.end()
