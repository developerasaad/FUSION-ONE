// Copyright (c) 2026 developerasaad
// All rights reserved.

/** Diagnostic: list columns of a table. */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const table = process.argv[2] ?? 'trade_ins'
const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })
const cols = await sql`SELECT column_name FROM information_schema.columns
  WHERE table_name = ${table} ORDER BY ordinal_position`
console.log(table, 'columns:', cols.map((c: { column_name: string }) => c.column_name).join(', '))
await sql.end()
