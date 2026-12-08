// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Forward-migration verification (mandate §23): apply the canonical chain
 * 0001–0071 to a fresh schema, seed representative LEGACY delivery rows
 * (the shapes the live outbox would carry), then apply 0072 and verify:
 *   * the migration SUCCEEDS on live data (the intent CHECK is added only
 *     after the cutover classifications);
 *   * accepted Brevo evidence survives verbatim;
 *   * exhaustion-stranded rows are repaired to failed;
 *   * unresolvable rows are quarantined (never silently dropped);
 *   * the resulting functions behave (fenced claim/complete).
 * Local isolated database only.
 */
import postgres from 'postgres'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DB_URL = process.env.FUSIONONE_ADMIN_DB_URL || 'postgresql://postgres:postgres@localhost:54329/postgres'

const isLocal = (dsn: string): boolean => {
  const host = (dsn.match(/@([^:/@]+)[:/]/) || [])[1] || ''
  return host === 'localhost' || host === '127.0.0.1'
}
if (!isLocal(DB_URL)) {
  throw new Error('SAFETY ABORT: forward-migration verification requires the localhost isolated database.')
}
const sql = postgres(DB_URL, { max: 1, prepare: false, idle_timeout: 5 })

// 1. Fresh canonical chain bounded at 0071 (the pre-change schema).
// The migration runner's contract: the privileged migration DSN is supplied
// ONLY through an explicitly passed environment file carrying SUPABASE_DB_URL
// (--fresh additionally requires the destructive-reset authorization inside
// that same file). Generated here as a securely permissioned temporary
// directory + file and removed afterwards — including on failure.
console.log('== fresh baseline chain 0001..0071 ==')
const migrationEnvDir = mkdtempSync(join(tmpdir(), 'fusionone-migration-env-'))
const migrationEnvFile = join(migrationEnvDir, 'migrations.env')
try {
  writeFileSync(migrationEnvFile, `SUPABASE_DB_URL=${DB_URL}\nFUSIONONE_ALLOW_FRESH_RESET=yes\n`, { mode: 0o600 })
  execFileSync('bun', ['run', 'apply.ts', '--env', migrationEnvFile, '--fresh', '--to=0071_retire_analytics_workspace.sql'], {
    cwd: HERE,
    stdio: 'inherit',
  })
} finally {
  rmSync(migrationEnvDir, { recursive: true, force: true })
}

// 2. Seed representative LEGACY rows (the pre-change shapes).
console.log('== seed legacy delivery rows ==')
const seeds: [string, string, number, string | null][] = [
  ['legacy-delivered', 'delivered', 1, 'brevo-2026-legacy-accepted'],
  ['legacy-terminal-failed', 'failed', 3, null],
  ['legacy-stranded-exhausted', 'pending', 5, null], // 0067's defect shape
  ['legacy-pending-unattempted', 'pending', 0, null],
  ['legacy-pending-attempted', 'pending', 2, null],
  ['legacy-inflight', 'delivering', 1, null],
]
for (const [key, status, attempts, provider] of seeds) {
  // An in-flight (delivering) legacy row carries a live claim: the claim
  // shape (claimed_by + claim_expires_at) is part of 0067's table contract.
  const claimedBy = status === 'delivering' ? 'legacy-worker' : null
  const claimExpiry = status === 'delivering' ? sql`now() + interval '60 seconds'` : sql`NULL`
  await sql`
    INSERT INTO public.alert_email_deliveries
      (dedupe_key, recipient, subject, body, status, attempts, provider_message_id,
       claimed_at, claimed_by, claim_expires_at)
    VALUES (${key}, 'owner.e2e@fusionone.test', 'FUSION ONE alert: legacy', 'legacy body',
            ${status}, ${attempts}, ${provider}, now(), ${claimedBy}, ${claimExpiry})`
}
console.log('seeded', seeds.length, 'legacy rows')

// 3. Apply 0072 — MUST SUCCEED on this live data.
console.log('== apply 0072 on live legacy data ==')
const content72 = readFileSync(join(HERE, '..', 'migrations', '0072_resend_email_outbox.sql'), 'utf8')
await sql.unsafe(`SET search_path TO public, private, extensions;\n${content72}`)
await sql`INSERT INTO public.schema_migrations (version) VALUES ('0072_resend_email_outbox.sql')`
console.log('0072 applied successfully on legacy data')

// 4. Verify the cutover classifications.
console.log('== verify classifications ==')
let failures = 0
const expect = async (key: string, want: string) => {
  const rows = await sql`SELECT status FROM public.alert_email_deliveries WHERE dedupe_key = ${key}`
  const got = rows[0]?.status
  if (got !== want) {
    failures++
    console.log(`  FAIL  ${key}: status=${got}, want ${want}`)
  } else {
    console.log(`  PASS  ${key}: ${got}`)
  }
}
await expect('legacy-delivered', 'delivered')
await expect('legacy-terminal-failed', 'failed')
await expect('legacy-stranded-exhausted', 'failed') // repaired
await expect('legacy-pending-unattempted', 'quarantined')
await expect('legacy-pending-attempted', 'quarantined')
await expect('legacy-inflight', 'quarantined')
const evidence = await sql`SELECT provider_message_id FROM public.alert_email_deliveries WHERE dedupe_key = 'legacy-delivered'`
if (evidence[0].provider_message_id !== 'brevo-2026-legacy-accepted') {
  failures++
  console.log('  FAIL  delivered evidence not preserved')
} else {
  console.log('  PASS  historical acceptance evidence preserved')
}

// 5. The post-migration functions behave on the migrated table. The
// recipient policy needs a VERIFIED active owner row (the schema-only
// baseline has no users yet).
console.log('== post-migration function smoke ==')
await sql`
  INSERT INTO public.users (id, email, user_type, status, display_name, email_verified_at)
  VALUES (gen_random_uuid(), 'owner.e2e@fusionone.test', 'owner', 'active', 'Test Owner', now())`
await sql`SELECT private.enqueue_alert_email('fwd-test:1', NULL, 'system-alert', ${sql.json({ TITLE: 'T', MESSAGE: 'M', APP_URL: 'http://localhost:3000' })}, now())`
const claimed = await sql`SELECT * FROM private.claim_due_alert_emails('fwd-worker', 30, 5)`
if (claimed.length !== 1 || claimed[0].template_alias !== 'system-alert') {
  failures++
  console.log('  FAIL  post-migration claim', claimed.length)
} else {
  await sql`SELECT private.complete_alert_email(${claimed[0].id}, 'fwd-worker', ${claimed[0].attempts}, 'delivered', 'resend-acc-1', 0, NULL)`
  const done = await sql`SELECT status, provider_message_id FROM public.alert_email_deliveries WHERE dedupe_key = 'fwd-test:1'`
  if (done[0].status !== 'delivered' || done[0].provider_message_id !== 'resend-acc-1') {
    failures++
    console.log('  FAIL  fenced completion', done[0])
  } else {
    console.log('  PASS  enqueue → claim → fenced complete → acceptance persisted')
  }
}

// 6. Restore the runtime fixtures (role password + staff user) so the
//    database remains the working integration target afterwards.
execFileSync('bun', ['run', 'set-role-password.ts'], {
  cwd: HERE,
  env: { ...process.env, FUSIONONE_ADMIN_DB_URL: DB_URL, ROLE: 'fusion_app', FUSIONONE_ROLE_PASSWORD: 'LocalTestFusionApp2026' },
  stdio: 'inherit',
})
execFileSync('bun', ['run', 'staff-user-fixture.ts', 'create', '--local-isolated'], {
  cwd: HERE,
  env: { ...process.env, FUSIONONE_ADMIN_DB_URL: DB_URL },
  stdio: 'inherit',
})

console.log(failures === 0 ? '\nFORWARD MIGRATION VERIFIED (0 failures)' : `\nFORWARD MIGRATION FAILED (${failures})`)
await sql.end()
if (failures !== 0) process.exit(1)
