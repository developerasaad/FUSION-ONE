// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Disposable TEST probe: verify that a custom LOGIN role can authenticate
 * through the Supabase IPv4 session pooler as `<role>.<project-ref>`.
 * Creates fusion_app_probe, tries to connect through the pooler as that
 * role, reports current_user, then drops the probe role. TEST only.
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const HERE = dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(join(HERE, '.env'), 'utf8')
const env = Object.fromEntries(
  raw.split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => {
    const i = l.indexOf('=')
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
  }),
)
const ADMIN_URL = process.env.FUSIONONE_ADMIN_DB_URL || env.TEST_SUPABASE_DB_URL
const admin = postgres(ADMIN_URL, { max: 1, prepare: false, idle_timeout: 5, connect_timeout: 10 })

const PROBE_ROLE = 'fusion_app_probe'
const PROBE_PASSWORD = randomBytes(18).toString('base64url')

await admin.unsafe(`DROP ROLE IF EXISTS ${PROBE_ROLE}`)
await admin.unsafe(`CREATE ROLE ${PROBE_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${PROBE_PASSWORD}'`)
console.log(`probe role created`)

const poolerHost = new URL(ADMIN_URL.replace('postgresql://', 'http://')).hostname
const projectRef = ADMIN_URL.match(/postgres\.([a-z0-9]+):/)[1]
const probeUrl = `postgresql://${PROBE_ROLE}.${projectRef}:${encodeURIComponent(PROBE_PASSWORD)}@${poolerHost}:5432/postgres`
console.log(`connecting as ${PROBE_ROLE}.${projectRef} @ ${poolerHost} ...`)

try {
  const probe = postgres(probeUrl, { max: 1, prepare: false, idle_timeout: 5, connect_timeout: 10 })
  const info = await probe`select current_user as usr, session_user as sess`
  console.log(`SUCCESS: custom role authenticated through session pooler as ${info[0].usr} (session ${info[0].sess})`)
  await probe.end()
} catch (err) {
  console.log(`FAILED: ${String(err).split('\n').slice(0, 4).join(' | ')}`)
}

await admin.unsafe(`DROP ROLE ${PROBE_ROLE}`)
console.log('probe role dropped (cleanup done)')
await admin.end()
