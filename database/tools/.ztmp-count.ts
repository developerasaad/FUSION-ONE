// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { readFileSync } from 'node:fs'
const env = Object.fromEntries(readFileSync('.env','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(l.indexOf('=')+1).trim()]}))
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })
const jobs = await sql`select status, count(*)::int as n from message_jobs group by status order by status`
console.log('message_jobs by status:', JSON.stringify(jobs))
const failed = await sql`select id::text, job_type, status, sale_id::text, purchase_id::text, recipient_wa_id, created_at from message_jobs where status in ('failed','ambiguous','cancelled') order by created_at`
for (const j of failed) console.log(' ', j.status, j.job_type, 'sale:', j.sale_id, 'pur:', j.purchase_id, 'rcpt:', j.recipient_wa_id, j.created_at)
const deliveries = await sql`select count(*)::int as n from message_deliveries`
const events = await sql`select status, count(*)::int as n from message_webhook_events group by status`
console.log('deliveries:', deliveries[0].n, 'events:', JSON.stringify(events))
await sql.end()
