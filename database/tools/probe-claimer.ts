// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * External TEST queue-claimer probe (P10 pre-send safety check).
 *
 * Checks pg_stat_activity on the TEST admin connection for any OTHER
 * session (not ours) that could claim message jobs: an external worker
 * would show up as a session from a different application/pid, or as a
 * `LISTEN message_job_ready` waiter. Exits 0 when the environment is
 * clean for send-capable verification, 1 when a potential claimer exists.
 * READ-ONLY — no mutations, no production access.
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const url = env.TEST_SUPABASE_DB_URL
if (!url) {
  console.error('TEST_SUPABASE_DB_URL missing')
  process.exit(2)
}
const sql = postgres(url, { max: 1, prepare: false })

const rows = await sql`
  SELECT pid, usename, application_name, client_addr::text, backend_type,
         state, wait_event_type, left(query, 120) AS query
    FROM pg_stat_activity
   WHERE datname = current_database()
     AND pid <> pg_backend_pid()
   ORDER BY pid
`
let suspicious = 0
for (const r of rows) {
  const isOurs = r.state === 'idle' && (r.query === '' || r.query === null)
  console.log(
    `pid=${r.pid} user=${r.usename} app=${r.application_name || '-'} ` +
      `addr=${r.client_addr || '-'} type=${r.backend_type} state=${r.state} ` +
      `wait=${r.wait_event_type || '-'} query=${(r.query || '').replace(/\s+/g, ' ').slice(0, 100)}`,
  )
  if (
    r.backend_type === 'client backend' &&
    (/LISTEN\s+(message_job_ready|"message_job_ready")/.test(r.query || '') ||
      /message_jobs/.test(r.query || '') && /SKIP LOCKED|FOR UPDATE|claim/i.test(r.query || ''))
  ) {
    suspicious++
    console.error(`^^ SUSPICIOUS: potential message-job claimer (pid ${r.pid})`)
  }
}
console.error(`\n${rows.length} other session(s); suspicious job-claimers: ${suspicious}`)
await sql.end()
process.exit(suspicious > 0 ? 1 : 0)
