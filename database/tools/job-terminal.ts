// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * TEST fixture: drive one message job to a terminal state externally
 * (exactly what another worker instance committing to shared PostgreSQL
 * looks like to the observing browser). Usage:
 *   bun run job-terminal.ts <jobId> cancel|fail-template|fail-recipient|ambiguous|succeed
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const url = env.TEST_SUPABASE_DB_URL
if (!url.includes('egdrnhtmclvhsfjvhyam')) {
  throw new Error('SAFETY ABORT: not the TEST project')
}

const jobId = process.argv[2]
const action = process.argv[3]
const sql = postgres(url, { max: 1, prepare: false })

const presets: Record<string, { status: string; category: string | null; code: string | null; message: string | null }> = {
  cancel: { status: 'cancelled', category: null, code: null, message: 'cancelled by user (external operator)' },
  'fail-template': { status: 'failed', category: 'template_configuration', code: '132048', message: 'Reengage template: (131047) template has been paused' },
  'fail-recipient': { status: 'failed', category: 'recipient_permanent', code: '131026', message: 'Re-engagement message' },
  ambiguous: { status: 'ambiguous', category: 'ambiguous', code: 'NETWORK_AMBIGUOUS', message: 'send timed out unprovable' },
  succeed: { status: 'succeeded', category: null, code: null, message: null },
}

const preset = presets[action]
if (!jobId || !preset) {
  console.error('usage: job-terminal.ts <jobId> cancel|fail-template|fail-recipient|ambiguous|succeed')
  process.exit(2)
}

const r = await sql`
  UPDATE public.message_jobs
     SET status = ${preset.status},
         last_error_category = ${preset.category},
         last_error_code = ${preset.code},
         last_error_message = ${preset.message},
         completed_at = now()
   WHERE id = ${jobId} AND status NOT IN ('succeeded','failed','cancelled','ambiguous')
   RETURNING id, status
`
console.log(`terminal(${action}): ${r.length} row(s) -> ${r.map((u: any) => `${u.id}:${u.status}`).join(', ')}`)
await sql.end()
