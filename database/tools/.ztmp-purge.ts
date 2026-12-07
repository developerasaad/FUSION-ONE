// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { readFileSync } from 'node:fs'
const env = Object.fromEntries(readFileSync('.env','utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(l.indexOf('=')+1).trim()]}))
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })
// Test-artifact purge (created during today's M13 debug rounds 05:00+):
// deliveries first, then all jobs created after 05:00 today, then the
// failed webhook event. The seeded baseline predates 05:00 (0 rows).
const d1 = await sql`delete from message_deliveries where job_id in (select id from message_jobs where created_at >= '2026-10-31 05:00:00' or job_type='payment_details') returning id`
const d2 = await sql`delete from message_jobs where created_at >= '2026-10-31 05:00:00' or job_type='payment_details' returning id`
const d3 = await sql`delete from message_webhook_events where status='failed' or received_at >= '2026-10-31 05:00:00' returning id`
console.log('purged: deliveries=', d1.length, 'jobs=', d2.length, 'events=', d3.length)
const jobs = await sql`select count(*)::int as n from message_jobs`
const deliveries = await sql`select count(*)::int as n from message_deliveries`
const events = await sql`select count(*)::int as n from message_webhook_events`
const settings = await sql`select count(*)::int as n from message_settings`
const reminders = await sql`select count(*)::int as n from reminder_settings`
console.log('after: jobs=', jobs[0].n, 'deliveries=', deliveries[0].n, 'events=', events[0].n, 'settings=', settings[0].n, 'reminders=', reminders[0].n)
await sql.end()
