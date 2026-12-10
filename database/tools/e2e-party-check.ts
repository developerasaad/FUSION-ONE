// Copyright (c) 2026 developerasaad
// All rights reserved.

/** §80 party-scenario SQL verifier: read-only party + outstanding position. */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })

const party = await sql`SELECT id, name, number, address FROM public.parties WHERE name = 'E2E Party Dec10'`
console.log('PARTY ROW:', JSON.stringify(party))
if (party.length > 0) {
  const outstanding = await sql`
    SELECT
      (SELECT count(*) FROM public.sales s WHERE s.party_id = ${party[0].id} AND s.status = 'active') AS sales,
      (SELECT count(*) FROM public.purchases p WHERE p.party_id = ${party[0].id} AND p.status = 'active') AS purchases`
  console.log('OUTSTANDING COUNTERS:', JSON.stringify(outstanding))
}
await sql.end()
