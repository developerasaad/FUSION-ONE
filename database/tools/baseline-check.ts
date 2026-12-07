// Copyright (c) 2026 developerasaad
// All rights reserved.

/** Read-only TEST baseline verification (P10 pre-browser check). */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })

const one = async (q: postgres.PendingQuery<postgres.Row[]>) => Number((await q)[0].n)
const sales = await one(sql`SELECT count(*) n FROM public.sales`)
const purchases = await one(sql`SELECT count(*) n FROM public.purchases`)
const proformas = await one(sql`SELECT count(*) n FROM public.proforma_invoices`)
const payIn = await one(sql`SELECT count(*) n FROM public.payments_in`)
const payOut = await one(sql`SELECT count(*) n FROM public.payments_out`)
const jobs = await one(sql`SELECT count(*) n FROM public.message_jobs`)
const deliveries = await one(sql`SELECT count(*) n FROM public.message_deliveries`)
const webhooks = await one(sql`SELECT count(*) n FROM public.message_webhook_events`)
const migrations = await one(sql`SELECT count(*) n FROM public.schema_migrations`)
console.log(
  `sales=${sales} purchases=${purchases} proformas=${proformas} payIn=${payIn} payOut=${payOut}`,
)
console.log(
  `jobs=${jobs} deliveries=${deliveries} webhookEvents=${webhooks} migrations=${migrations}`,
)
await sql.end()
