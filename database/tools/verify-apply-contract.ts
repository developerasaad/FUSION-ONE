// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Contract verification for the migration runner (database/tools/apply.ts).
 *
 * Exercises the argument/environment-file interface end to end:
 *   * every refused invocation (strict argument validation, environment-file
 *     loading, production TLS, the fusion_app runtime-role refusal, the
 *     --fresh authorization and the disposable-loopback-target requirement)
 *     fails with a controlled message BEFORE any database connection;
 *   * a poisoned SUPABASE_DB_URL process variable is never consulted
 *     (the DSN comes exclusively from the explicitly supplied file);
 *   * credentials never appear in the runner's output (redaction);
 *   * the canonical chain applies in order, records the ledger, refuses
 *     to reapply it (integrity), honors --to bounds and the gated --fresh
 *     reset on a verified disposable loopback target.
 *
 * Local isolated database only: the scratch databases are created and
 * dropped here; the working integration target is never touched.
 * Temporary migration environment files are created with mode 0600 and
 * removed afterwards — including on failure.
 */
import postgres from 'postgres'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_URL = process.env.FUSIONONE_ADMIN_DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54329/postgres'

const isLocal = (dsn: string): boolean => {
  const host = (dsn.match(/@([^:/@]+)[:/]/) || [])[1] || ''
  return host === 'localhost' || host === '127.0.0.1'
}
if (!isLocal(ADMIN_URL)) {
  throw new Error('SAFETY ABORT: migration-runner contract verification requires the localhost isolated database.')
}

const base = new URL(ADMIN_URL.replace(/\/[^/]+$/, ''))
const SCRATCH_DB = 'fusionone_apply_contract'
const SCRATCH_BOUNDED_DB = 'fusionone_apply_contract_bounded'
const scratchUrl = (db: string): string =>
  `${base.protocol}//${base.username}${base.password ? ':' + decodeURIComponent(base.password) : ''}@${base.hostname}${base.port ? ':' + base.port : ''}/${db}`

const files = readdirSync(join(HERE, '..', 'migrations')).filter((f) => f.endsWith('.sql')).sort()
if (!files.length) throw new Error('No migration files found')
const BOUNDED_TARGET = files[29] // the 30th migration — a mid-chain boundary
const BOUNDED_COUNT = 30

let failures = 0
const check = (label: string, ok: boolean) => {
  if (ok) console.log(`  PASS  ${label}`)
  else { failures++; console.log(`  FAIL  ${label}`) }
}

// The runner's contract: the DSN is supplied ONLY through an explicitly
// passed environment file. Generated here as a securely permissioned
// temporary directory + file and removed afterwards — including on failure.
const envDir = mkdtempSync(join(tmpdir(), 'fusionone-apply-contract-env-'))

// Run the runner with an explicitly supplied environment file.
const runWithEnvFile = (envFileBody: string[], args: string[], extraEnv: Record<string, string> = {}) => {
  const envFile = join(envDir, 'runner.env')
  writeFileSync(envFile, envFileBody.map((l) => `${l}\n`).join(''), { mode: 0o600 })
  const result = spawnSync('bun', ['run', 'apply.ts', '--env', envFile, ...args], {
    cwd: HERE,
    encoding: 'utf8',
    timeout: 600_000,
    env: { ...process.env, ...extraEnv },
  })
  rmSync(envFile, { force: true })
  return { code: result.status ?? -1, out: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

// Run the runner with raw arguments only (no environment file at all).
const runRaw = (args: string[]) =>
  spawnSync('bun', ['run', 'apply.ts', ...args], {
    cwd: HERE,
    encoding: 'utf8',
    timeout: 60_000,
    env: process.env,
  })

const admin = postgres(ADMIN_URL, { max: 1, prepare: false, idle_timeout: 5 })
const dsn = scratchUrl(SCRATCH_DB)

// Negative invocations: each must exit 1 with its controlled message and
// never reach the database (validation precedes any connection).
const refusal = (label: string, envFileBody: string[], args: string[], message: string, extraEnv: Record<string, string> = {}) => {
  const { code, out } = runWithEnvFile(envFileBody, args, extraEnv)
  check(label, code === 1 && out.includes(message) && !out.includes('Migration summary'))
}

try {
  console.log('== fresh scratch databases ==')
  await admin`DROP DATABASE IF EXISTS ${admin(SCRATCH_DB)}`
  await admin`DROP DATABASE IF EXISTS ${admin(SCRATCH_BOUNDED_DB)}`
  await admin`CREATE DATABASE ${admin(SCRATCH_DB)}`
  await admin`CREATE DATABASE ${admin(SCRATCH_BOUNDED_DB)}`

  console.log('== platform shim on the scratch databases ==')
  for (const db of [SCRATCH_DB, SCRATCH_BOUNDED_DB]) {
    const shim = spawnSync('psql', ['-h', base.hostname, '-p', (base.port || '5432') as string, '-U', decodeURIComponent(base.username), '-d', db, '-v', 'ON_ERROR_STOP=1', '-f', join(HERE, 'supabase-platform-shim.sql')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PGPASSWORD: decodeURIComponent(base.password) } })
    check(`the platform shim applies to ${db}`, shim.status === 0)
  }

  console.log('== refused invocations (strict argument and environment-file validation) ==')
  {
    const missing = runRaw([])
    check('missing --env is refused', missing.status === 1 && `${missing.stdout ?? ''}${missing.stderr ?? ''}`.includes('--env PATH is required'))
    const noValue = runRaw(['--env'])
    check('--env without a value is refused', noValue.status === 1 && `${noValue.stdout ?? ''}${noValue.stderr ?? ''}`.includes('--env requires a file path'))
    const dupArg = runRaw(['--production', '--production'])
    check('duplicate arguments are refused', dupArg.status === 1 && `${dupArg.stdout ?? ''}${dupArg.stderr ?? ''}`.includes('Duplicate argument'))
    const nonexistent = runRaw(['--env', join(envDir, 'does-not-exist.env')])
    check('a nonexistent environment file is refused', nonexistent.status === 1 && `${nonexistent.stdout ?? ''}${nonexistent.stderr ?? ''}`.includes('does not exist'))
  }
  refusal('an environment file without SUPABASE_DB_URL is refused — the process environment is never consulted',
    [], [], 'SUPABASE_DB_URL is missing or empty', { SUPABASE_DB_URL: 'postgresql://poison:poison@127.0.0.1:54329/postgres' })
  refusal('a non-URL DSN is refused', ['SUPABASE_DB_URL=not-a-url'], [], 'not a valid database URL')
  refusal('a non-PostgreSQL protocol is refused', ['SUPABASE_DB_URL=mysql://u:p@localhost/db'], [], 'PostgreSQL protocol')
  refusal('a DSN without a password is refused', ['SUPABASE_DB_URL=postgresql://postgres@localhost:54329/postgres'], [], 'missing required connection credentials')
  refusal('a duplicate environment-file variable is refused',
    [`SUPABASE_DB_URL=${dsn}`, `SUPABASE_DB_URL=${dsn}`], [], 'Duplicate environment variable')
  refusal('an unknown argument is refused', [`SUPABASE_DB_URL=${dsn}`], ['--wat'], 'Unknown argument')
  refusal('an unknown --to migration is refused', [`SUPABASE_DB_URL=${dsn}`], ['--to=9999_not_a_migration.sql'], 'does not exist')
  refusal('--fresh without the explicit authorization is refused', [`SUPABASE_DB_URL=${dsn}`], ['--fresh'], 'FUSIONONE_ALLOW_FRESH_RESET=yes')
  refusal('--fresh with a hosted (non-loopback) target is refused even with the authorization',
    ['SUPABASE_DB_URL=postgresql://postgres:postgres@db.ap-southeast-2.supabase.co:5432/postgres', 'FUSIONONE_ALLOW_FRESH_RESET=yes'],
    ['--fresh'], 'verified disposable local test')
  refusal('--production --fresh is refused', [`SUPABASE_DB_URL=${dsn}`, 'FUSIONONE_ALLOW_FRESH_RESET=yes'], ['--production', '--fresh'], 'cannot be used with')
  refusal('--production without TLS is refused', [`SUPABASE_DB_URL=${dsn}`], ['--production'], 'require TLS')
  refusal('--production over the fusion_app runtime role is refused',
    ['SUPABASE_DB_URL=postgresql://fusion_app:runtime-password@localhost:5432/postgres?sslmode=require'], ['--production'], 'must not use the application runtime role')

  console.log('== help and credential redaction ==')
  {
    const help = runRaw(['--help'])
    check('--help exits 0 and prints the contract', help.status === 0 && (help.stdout ?? '').includes('--env PATH'))
  }
  {
    const secret = 'RedactionProbeSecret0x'
    const { code, out } = runWithEnvFile([`SUPABASE_DB_URL=postgresql://postgres:${secret}@127.0.0.1:1/postgres`], [])
    check('a failed connection prints a controlled message only (no DSN, no secret)',
      code === 1 && !out.includes(secret) && !out.includes('postgres:'))
  }

  console.log('== canonical chain on the scratch database ==')
  {
    const first = runWithEnvFile([`SUPABASE_DB_URL=${dsn}`], [])
    check(`the full canonical chain applies in order (${files.length} migrations)`, first.code === 0 && first.out.includes(`Applied: ${files.length}`))
    const second = runWithEnvFile([`SUPABASE_DB_URL=${dsn}`], [])
    check('a re-run is a ledger no-op (integrity)', second.code === 0 && second.out.includes('Applied: 0') && second.out.includes(`Skipped: ${files.length}`))
    const boundary = runWithEnvFile([`SUPABASE_DB_URL=${dsn}`], [`--to=${files[0]}`])
    check('an already-applied --to boundary stops cleanly', boundary.code === 0 && boundary.out.includes('already applied; stopping.'))
  }

  console.log('== bounded apply and the gated fresh reset ==')
  {
    const boundedDsn = scratchUrl(SCRATCH_BOUNDED_DB)
    const first = runWithEnvFile([`SUPABASE_DB_URL=${boundedDsn}`], [`--to=${BOUNDED_TARGET}`])
    check(`--to=${BOUNDED_TARGET} applies exactly the bounded prefix`, first.code === 0 && first.out.includes(`--to=${BOUNDED_TARGET} reached; stopping.`))
    const ledger = postgres(boundedDsn, { max: 1, prepare: false, idle_timeout: 5 })
    const rows = await ledger`SELECT count(*) AS n FROM public.schema_migrations`
    check('the ledger records exactly the bounded prefix', Number(rows[0].n) === BOUNDED_COUNT)
    await ledger.end()
    const fresh = runWithEnvFile([`SUPABASE_DB_URL=${boundedDsn}`, 'FUSIONONE_ALLOW_FRESH_RESET=yes'], ['--fresh', `--to=${BOUNDED_TARGET}`])
    check('--fresh with the explicit authorization resets the verified loopback target and reapplies the bounded prefix',
      fresh.code === 0 && fresh.out.includes(`Applied: ${BOUNDED_COUNT}`) && fresh.out.includes(`--to=${BOUNDED_TARGET} reached; stopping.`))
  }
} finally {
  console.log('== teardown ==')
  try { await admin`DROP DATABASE IF EXISTS ${admin(SCRATCH_DB)}` } catch { /* already dropped */ }
  try { await admin`DROP DATABASE IF EXISTS ${admin(SCRATCH_BOUNDED_DB)}` } catch { /* already dropped */ }
  await admin.end()
  rmSync(envDir, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nMIGRATION RUNNER CONTRACT VERIFIED (0 failures)' : `\nMIGRATION RUNNER CONTRACT FAILED (${failures})`)
if (failures !== 0) process.exit(1)
