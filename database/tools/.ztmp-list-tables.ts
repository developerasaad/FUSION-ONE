// Copyright (c) 2026 developerasaad
// All rights reserved.

import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = dirname(fileURLToPath(import.meta.url))
const env = Object.fromEntries(readFileSync(join(HERE, '.env'), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })
const t = await sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'message%' ORDER BY 1`
console.log(t.map((r) => r.table_name).join(', '))
await sql.end()
