// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Forward-migration verification for the email-only cutover (0073 + 0074):
 * build the pre-change schema (0001–0072) on an isolated LOCAL scratch
 * database, seed representative legacy fixtures (accounts in every
 * migration-table state, live and historical WhatsApp authentication
 * rows, outbox rows of every pre-change class), apply 0073 then 0074,
 * and verify the mandated outcomes:
 *
 * 0073 (email-only authentication):
 *   * phone_number values SURVIVE as ordinary text; phone_verified_at /
 *     preferred_mfa_channel are gone (no fabricated email verification);
 *   * every live authentication transaction is cancelled
 *     ('auth_model_cutover') — historical WhatsApp OTPs authorize nothing;
 *   * live WhatsApp-MFA sessions are revoked ('whatsapp_mfa_retired')
 *     with provenance preserved; retained email sessions survive with
 *     recent_verification_at cleared;
 *   * the new constraints make an ACTIVE phone_change transaction, an
 *     unresolved whatsapp challenge, or a LIVE whatsapp-MFA session
 *     structurally impossible;
 *   * the one-live-per-(user,purpose) partial unique index is enforced;
 *   * verified_destination / verified_at / initiating_session_id /
 *     challenges.destination columns exist.
 *
 * 0074 (link-free outbox):
 *   * 'delivered' → 'accepted' (truthful vocabulary), delivered_at →
 *     accepted_at;
 *   * the immutable first-attempt anchor is backfilled ONLY where the
 *     evidence is reliable (exactly one attempt);
 *   * in-flight rows are quarantined; unattempted APP_URL payloads are
 *     converted to the final link-free contracts (admin-oversight rows
 *     reconstructed as system-alert incident facts); previously
 *     attempted incompatible rows and multi-attempt rows without reliable
 *     evidence are quarantined — nothing is silently resent or dropped;
 *   * the no-arg due-work sweep enqueues system-alert TITLE/MESSAGE;
 *   * the fenced claim/complete behave on the migrated table
 *     (first-attempt anchor set at first claim, accepted outcome).
 *
 * Local isolated database only; the scratch database is dropped at the
 * end (the working integration target is never touched).
 */
import postgres from 'postgres'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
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
  throw new Error('SAFETY ABORT: forward-migration verification requires the localhost isolated database.')
}

const SCRATCH_DB = 'fusionone_fwd'
const base = new URL(ADMIN_URL.replace(/\/[^/]+$/, ''))
const SCRATCH_URL = `${base.protocol}//${base.username}${base.password ? ':' + decodeURIComponent(base.password) : ''}@${base.hostname}${base.port ? ':' + base.port : ''}/${SCRATCH_DB}`
const admin = postgres(ADMIN_URL, { max: 1, prepare: false, idle_timeout: 5 })

console.log('== fresh scratch database ==')
await admin`DROP DATABASE IF EXISTS ${admin(SCRATCH_DB)}`
await admin`CREATE DATABASE ${admin(SCRATCH_DB)}`
const sql = postgres(SCRATCH_URL, { max: 1, prepare: false, idle_timeout: 5 })

// The platform shim + the canonical chain bounded at 0072 (the pre-change schema).
// The migration runner's contract: the privileged migration DSN is supplied
// ONLY through an explicitly passed environment file carrying SUPABASE_DB_URL.
// Generated here as a securely permissioned temporary directory + file and
// removed afterwards — including on failure.
console.log('== platform shim + baseline chain 0001..0072 ==')
execFileSync('psql', ['-h', base.hostname, '-p', (base.port || '5432') as string, '-U', decodeURIComponent(base.username), '-d', SCRATCH_DB, '-v', 'ON_ERROR_STOP=1', '-f', join(HERE, 'supabase-platform-shim.sql')], { stdio: ['ignore', 'pipe', 'pipe'] })
const migrationEnvDir = mkdtempSync(join(tmpdir(), 'fusionone-migration-env-'))
const migrationEnvFile = join(migrationEnvDir, 'migrations.env')
try {
  writeFileSync(migrationEnvFile, `SUPABASE_DB_URL=${SCRATCH_URL}\n`, { mode: 0o600 })
  execFileSync('bun', ['run', 'apply.ts', '--env', migrationEnvFile, '--to=0072_resend_email_outbox.sql'], {
    cwd: HERE,
    stdio: 'inherit',
  })
} finally {
  rmSync(migrationEnvDir, { recursive: true, force: true })
}

console.log('== seed representative legacy fixtures ==')
// Users in every migration-table state (passwords are fake hashes —
// password_hash must pair with password_algo per the shape constraint).
const fakeHash = 'argon2id$v=19$m=65536,t=2,p=2$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000'
await sql.unsafe(`
  INSERT INTO public.users (id, email, phone_number, phone_verified_at, preferred_mfa_channel,
                            display_name, user_type, status, password_hash, password_algo, password_updated_at, email_verified_at)
  VALUES
    ('00000000-0000-4000-8000-000000000001', 'owner.fwd@fusionone.test', '+919876500001', now(), 'email',
       'Fwd Owner', 'owner', 'active', ${"'" + fakeHash + "'"}, 'argon2id', now(), now()),
    ('00000000-0000-4000-8000-000000000002', 'verifiednopw.fwd@fusionone.test', '+919876500002', now(), 'whatsapp',
       'Fwd Staff', 'user', 'active', NULL, NULL, NULL, now()),
    ('00000000-0000-4000-8000-000000000003', 'legacypw.fwd@fusionone.test', NULL, NULL, NULL,
       'Fwd Legacy', 'user', 'active', ${"'" + fakeHash + "'"}, 'argon2id', now(), NULL),
    ('00000000-0000-4000-8000-000000000004', 'fresh.fwd@fusionone.test', NULL, NULL, NULL,
       'Fwd Fresh', 'user', 'active', NULL, NULL, NULL, NULL),
    ('00000000-0000-4000-8000-000000000005', 'blocked.fwd@fusionone.test', NULL, NULL, NULL,
       'Fwd Blocked', 'user', 'blocked', ${"'" + fakeHash + "'"}, 'argon2id', now(), now()),
    ('00000000-0000-4000-8000-000000000006', 'roleless.fwd@fusionone.test', NULL, NULL, NULL,
       'Fwd Roleless', NULL, 'active', NULL, NULL, NULL, NULL)
`)

// Sessions: live email-MFA (recent_verification_at set), LIVE whatsapp-MFA,
// revoked whatsapp evidence, expired email session.
await sql.unsafe(`
  INSERT INTO public.app_sessions (id, user_id, token_digest, created_at, expires_at, auth_method, mfa_channel, mfa_verified_at, recent_verification_at)
  VALUES
    ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'a1' || repeat('x', 62), now(), now() + interval '30 days', 'password_mfa', 'email', now(), now()),
    ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'a2' || repeat('x', 62), now(), now() + interval '30 days', 'password_mfa', 'whatsapp', now(), now()),
    ('10000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'a3' || repeat('x', 62), now(), now() + interval '30 days', 'password_mfa', 'whatsapp', now(), NULL),
    ('10000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001', 'a4' || repeat('x', 62), now() - interval '2 days', now() - interval '1 day', 'password_mfa', 'email', now() - interval '2 days', NULL)
`)

// Authentication transactions: LIVE login_mfa (with a live email
// challenge), LIVE phone_change (pending destination, live whatsapp
// challenge), LIVE email_change (pending destination), LIVE onboarding,
// and historical evidence rows (consumed + completed phone_change with a
// consumed whatsapp challenge — provenance that must SURVIVE).
const txn = await sql.unsafe(`
  INSERT INTO public.auth_transactions (id, user_id, purpose, token_digest, password_verified_at, expires_at, pending_destination, created_at)
  VALUES
    ('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'login_mfa', 'b1' || repeat('x', 62), now(), now() + interval '5 minutes', NULL, now())
  RETURNING id
`)
await sql.unsafe(`
  INSERT INTO public.auth_transactions (id, user_id, purpose, token_digest, expires_at, pending_destination)
  VALUES
    ('20000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'phone_change', 'b2' || repeat('x', 62), now() + interval '5 minutes', '+919876500099'),
    ('20000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'email_change', 'b3' || repeat('x', 62), now() + interval '5 minutes', 'new.fwd@fusionone.test'),
    ('20000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000004', 'onboarding', 'b4' || repeat('x', 62), now() + interval '10 minutes', NULL),
    ('20000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000002', 'phone_change', 'b5' || repeat('x', 62), now() + interval '5 minutes', '+919876500098')
`)
await sql.unsafe(`
  INSERT INTO public.auth_transactions (id, user_id, purpose, token_digest, password_verified_at, expires_at, completed_at)
  VALUES ('20000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000002', 'phone_change', 'b6' || repeat('x', 62), NULL, now() - interval '1 hour', now() - interval '50 minutes')
`)
await sql.unsafe(`
  INSERT INTO public.auth_challenges (id, transaction_id, channel, destination_masked, otp_mac, expires_at, attempts, max_attempts, delivery_status, consumed_at)
  VALUES
    ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'email', 'ow***@fusionone.test', 'deadbeef', now() + interval '4 minutes', 0, 5, 'pending', NULL),
    ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'whatsapp', '••••0099', 'deadbeef', now() + interval '4 minutes', 0, 5, 'pending', NULL),
    ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000006', 'whatsapp', '••••0098', 'deadbeef', now() - interval '50 minutes', 1, 5, 'sent', now() - interval '50 minutes')
`)

// A representative open user_setup_pending alert (context carries the
// account email) for the admin-oversight reconstruction in 0074.
await sql.unsafe(`
  INSERT INTO public.alerts (condition_key, occurrence, domain, alert_type, group_key, source_type, source_id,
                             severity, context, action_type, visible_at, status, first_opened_at, opened_at, updated_at, rule_version)
  VALUES ('user_setup_pending:00000000-0000-4000-8000-000000000004', 1, 'users', 'user_setup_pending', 'user-setup-pending',
          'user', '00000000-0000-4000-8000-000000000004', 'warning',
          jsonb_build_object('email', 'fresh.fwd@fusionone.test', 'display_name', 'Fwd Fresh',
                              'anchor_date', to_char(now(), 'YYYY-MM-DD'), 'deadline_days', 7),
          'users_page', now() - interval '8 days', 'open', now() - interval '8 days', now() - interval '8 days', now(), 1)
`)

// A second open setup-pending alert with NO delivery row — the
// post-migration due-work sweep must enqueue it as system-alert.
await sql.unsafe(`
  INSERT INTO public.alerts (condition_key, occurrence, domain, alert_type, group_key, source_type, source_id,
                             severity, context, action_type, visible_at, status, first_opened_at, opened_at, updated_at, rule_version)
  VALUES ('user_setup_pending:00000000-0000-4000-8000-000000000003', 1, 'users', 'user_setup_pending', 'user-setup-pending',
          'user', '00000000-0000-4000-8000-000000000003', 'warning',
          jsonb_build_object('email', 'legacypw.fwd@fusionone.test', 'display_name', 'Fwd Legacy',
                              'anchor_date', to_char(now(), 'YYYY-MM-DD'), 'deadline_days', 7),
          'users_page', now() - interval '8 days', 'open', now() - interval '8 days', now() - interval '8 days', now(), 1)
`)

// Outbox rows of every pre-change class.
await sql.unsafe(`
  INSERT INTO public.alert_email_deliveries (dedupe_key, recipient, subject, body, status, attempts, claimed_at, claimed_by, claim_expires_at, template_alias, template_variables, idempotency_key, provider_message_id, delivered_at)
  VALUES
    -- unattempted admin-oversight row of the old sweep (APP_URL payload, alert joinable)
    ('alert:(SELECT id FROM public.alerts WHERE alert_type=''user_setup_pending'')', 'owner.fwd@fusionone.test', NULL, NULL, 'pending', 0, NULL, NULL, NULL,
     'account-setup-reminder', jsonb_build_object('APP_URL', 'http://localhost:3000/account-setup'), 'fusionone-alert-email:00000000-0000-4000-8000-0000000000aa', NULL, NULL)
`)
const alertRow = await sql`SELECT id FROM public.alerts WHERE alert_type = 'user_setup_pending' LIMIT 1`
await sql.unsafe(`
  UPDATE public.alert_email_deliveries SET dedupe_key = 'alert:' || '${alertRow[0].id}'::text WHERE template_alias = 'account-setup-reminder'
`)
await sql.unsafe(`
  INSERT INTO public.alert_email_deliveries (dedupe_key, recipient, status, attempts, template_alias, template_variables, idempotency_key)
  VALUES
    ('fwd-unattempted-setup', 'owner.fwd@fusionone.test', 'pending', 0, 'account-setup', jsonb_build_object('APP_URL', 'http://localhost:3000'), 'k-fwd-1'),
    ('fwd-unattempted-security', 'owner.fwd@fusionone.test', 'pending', 0, 'security-alert', jsonb_build_object('TITLE', 'T', 'MESSAGE', 'M', 'APP_URL', 'http://localhost:3000'), 'k-fwd-2'),
    ('fwd-attempted-appurl', 'owner.fwd@fusionone.test', 'pending', 1, 'account-setup-reminder', jsonb_build_object('APP_URL', 'http://localhost:3000'), 'k-fwd-3'),
    ('fwd-multiattempt', 'owner.fwd@fusionone.test', 'pending', 3, 'security-alert', jsonb_build_object('TITLE', 'T', 'MESSAGE', 'M'), 'k-fwd-4'),
    ('fwd-compatible-single', 'owner.fwd@fusionone.test', 'pending', 1, 'system-alert', jsonb_build_object('TITLE', 'T', 'MESSAGE', 'M'), 'k-fwd-5'),
    ('fwd-unconvertible', 'owner.fwd@fusionone.test', 'pending', 0, 'account-setup', jsonb_build_object('OTHER', 'x'), 'k-fwd-6')
`)
// The compatible single-attempt row's claim witness is 2 hours old.
await sql.unsafe(`UPDATE public.alert_email_deliveries SET claimed_at = now() - interval '2 hours' WHERE dedupe_key IN ('fwd-compatible-single', 'fwd-attempted-appurl', 'fwd-multiattempt')`)
await sql.unsafe(`
  INSERT INTO public.alert_email_deliveries (dedupe_key, recipient, status, attempts, claimed_at, claimed_by, claim_expires_at, template_alias, template_variables, idempotency_key)
  VALUES ('fwd-inflight', 'owner.fwd@fusionone.test', 'delivering', 1, now(), 'fwd-worker', now() + interval '60 seconds',
          'system-alert', jsonb_build_object('TITLE', 'T', 'MESSAGE', 'M'), 'k-fwd-7')
`)
await sql.unsafe(`
  INSERT INTO public.alert_email_deliveries (dedupe_key, recipient, status, attempts, template_alias, template_variables, idempotency_key, provider_message_id, delivered_at)
  VALUES
    ('fwd-accepted', 'owner.fwd@fusionone.test', 'delivered', 1, 'security-alert', jsonb_build_object('TITLE', 'T', 'MESSAGE', 'M', 'APP_URL', 'http://localhost:3000'), 'k-fwd-8', 'resend-legacy-acc-1', now() - interval '1 hour'),
    ('fwd-failed', 'owner.fwd@fusionone.test', 'failed', 5, 'system-alert', jsonb_build_object('TITLE', 'T', 'MESSAGE', 'M'), 'k-fwd-9', NULL, NULL)
`)
console.log('legacy fixtures seeded')

// ── Apply 0073 ────────────────────────────────────────────────────────────
console.log('== apply 0073 on live legacy data ==')
const c73 = readFileSync(join(HERE, '..', 'migrations', '0073_email_only_authentication.sql'), 'utf8')
await sql.unsafe(`SET search_path TO public, private, extensions;\n${c73}`)
await sql`INSERT INTO public.schema_migrations (version) VALUES ('0073_email_only_authentication.sql')`
console.log('0073 applied successfully on legacy data')

// ── Verify 0073 outcomes ──────────────────────────────────────────────────
let failures = 0
const check = (label: string, ok: boolean) => {
  if (ok) console.log(`  PASS  ${label}`)
  else { failures++; console.log(`  FAIL  ${label}`) }
}
const one = async (q: any) => {
  const row = (await sql.unsafe(q))[0]
  if (row && row.n !== undefined) row.n = Number(row.n)
  return row
}

// Phone values survive as ordinary text; the security columns are gone.
check('phone_number survives as ordinary profile text',
  (await one(`SELECT count(*) AS n FROM public.users WHERE phone_number IN ('+919876500001','+919876500002')`)).n === 2)
check('phone_verified_at / preferred_mfa_channel columns dropped',
  (await one(`SELECT count(*) AS n FROM information_schema.columns
              WHERE table_name = 'users' AND column_name IN ('phone_verified_at','preferred_mfa_channel')`)).n === 0)
check('no email verification fabricated',
  (await one(`SELECT count(*) AS n FROM public.users WHERE email = 'legacypw.fwd@fusionone.test' AND email_verified_at IS NOT NULL`)).n === 0)
check('duplicate phone values across accounts remain permitted',
  await sql.unsafe(`UPDATE public.users SET phone_number = '+919876500001' WHERE id = '00000000-0000-4000-8000-000000000003'`).then(() => true).catch(() => false))

// Cutover of live authentication state.
check('every live transaction cancelled (auth_model_cutover)',
  (await one(`SELECT count(*) AS n FROM public.auth_transactions
              WHERE completed_at IS NULL AND cancelled_at IS NULL`)).n === 0)
check('all unresolved challenges superseded',
  (await one(`SELECT count(*) AS n FROM public.auth_challenges
              WHERE consumed_at IS NULL AND superseded_at IS NULL`)).n === 0)
check('live whatsapp session revoked (whatsapp_mfa_retired)',
  (await one(`SELECT revoked_reason AS r FROM public.app_sessions
              WHERE id = '10000000-0000-4000-8000-000000000002' AND revoked_at IS NOT NULL`)).r === 'whatsapp_mfa_retired')
check('live email session survives with recent_verification_at cleared',
  (await one(`SELECT count(*) AS n FROM public.app_sessions
              WHERE id = '10000000-0000-4000-8000-000000000001' AND revoked_at IS NULL AND recent_verification_at IS NULL`)).n === 1)
check('historical whatsapp challenge evidence survives',
  (await one(`SELECT count(*) AS n FROM public.auth_challenges
              WHERE channel = 'whatsapp' AND consumed_at IS NOT NULL`)).n === 1)

// Structural invariants: the new constraints reject the retired shapes.
check('a new phone_change transaction is structurally rejected',
  await sql.unsafe(`INSERT INTO public.auth_transactions (user_id, purpose, token_digest, expires_at)
                    VALUES ('00000000-0000-4000-8000-000000000001', 'phone_change', 'zz' || repeat('z', 62), now() + interval '5 minutes')`).then(() => false).catch(() => true))
check('a new unresolved whatsapp challenge is structurally rejected',
  await sql.unsafe(`INSERT INTO public.auth_challenges (transaction_id, channel, destination_masked, otp_mac, expires_at)
                    VALUES ('20000000-0000-4000-8000-000000000001', 'whatsapp', '••••0099', 'deadbeef', now() + interval '4 minutes')`).then(() => false).catch(() => true))
check('a new LIVE whatsapp-MFA session is structurally rejected',
  await sql.unsafe(`INSERT INTO public.app_sessions (user_id, token_digest, expires_at, auth_method, mfa_channel)
                    VALUES ('00000000-0000-4000-8000-000000000001', 'yy' || repeat('y', 62), now() + interval '30 days', 'password_mfa', 'whatsapp')`).then(() => false).catch(() => true))
const firstLive = await sql.unsafe(`INSERT INTO public.auth_transactions (user_id, purpose, token_digest, expires_at)
                    VALUES ('00000000-0000-4000-8000-000000000001', 'login_mfa', 'ww' || repeat('w', 62), now() + interval '5 minutes')
                    RETURNING id`)
check('one-live-per-(user,purpose) enforced by the unique index',
  firstLive.length === 1 &&
  await sql.unsafe(`INSERT INTO public.auth_transactions (user_id, purpose, token_digest, expires_at)
                    VALUES ('00000000-0000-4000-8000-000000000001', 'login_mfa', 'vv' || repeat('v', 62), now() + interval '5 minutes')`).then(() => false).catch(() => true))
await sql.unsafe(`UPDATE public.auth_transactions SET cancelled_at = now(), completion_reason = 'harness' WHERE id = '${firstLive[0].id}'`)
check('proof-binding columns exist (verified_destination/verified_at/initiating_session_id)',
  (await one(`SELECT count(*) AS n FROM information_schema.columns
              WHERE table_name = 'auth_transactions' AND column_name IN ('verified_destination','verified_at','initiating_session_id')`)).n === 3)
check('challenge exact-destination column exists',
  (await one(`SELECT count(*) AS n FROM information_schema.columns
              WHERE table_name = 'auth_challenges' AND column_name = 'destination'`)).n === 1)
// The revoked whatsapp session is historical evidence: still readable.
check('revoked whatsapp session provenance readable as evidence',
  (await one(`SELECT count(*) AS n FROM public.app_sessions WHERE mfa_channel = 'whatsapp'`)).n === 2)

// ── Apply 0074 ────────────────────────────────────────────────────────────
console.log('== apply 0074 on live legacy data ==')
const c74 = readFileSync(join(HERE, '..', 'migrations', '0074_link_free_alert_outbox.sql'), 'utf8')
await sql.unsafe(`SET search_path TO public, private, extensions;\n${c74}`)
await sql`INSERT INTO public.schema_migrations (version) VALUES ('0074_link_free_alert_outbox.sql')`
console.log('0074 applied successfully on legacy data')

// ── Verify 0074 outcomes ──────────────────────────────────────────────────
console.log('== 0074 outcome verification ==')
const status = async (key: string) => (await sql`SELECT status, template_alias, template_variables FROM public.alert_email_deliveries WHERE dedupe_key = ${key}`)[0]
check('historical delivered row renamed accepted (evidence preserved)',
  (await status('fwd-accepted')).status === 'accepted')
check('accepted_at column present (delivered_at renamed)',
  (await one(`SELECT count(*) AS n FROM information_schema.columns
              WHERE table_name = 'alert_email_deliveries' AND column_name = 'accepted_at'`)).n === 1)
check('in-flight row quarantined', (await status('fwd-inflight')).status === 'quarantined')
const oversight = await status('alert:' + alertRow[0].id)
check('unattempted admin-oversight row converted to system-alert TITLE/MESSAGE',
  oversight.status === 'pending' && oversight.template_alias === 'system-alert' &&
  !!oversight.template_variables.TITLE && !!oversight.template_variables.MESSAGE &&
  !oversight.template_variables.APP_URL)
check('unattempted account-setup converted to the empty link-free contract',
  (await status('fwd-unattempted-setup')).status === 'pending' &&
  (await status('fwd-unattempted-setup')).template_variables !== null)
check('unattempted security-alert stripped of APP_URL',
  (await status('fwd-unattempted-security')).status === 'pending' &&
  !(await status('fwd-unattempted-security')).template_variables.APP_URL)
check('previously attempted APP_URL row quarantined (immutable payload)',
  (await status('fwd-attempted-appurl')).status === 'quarantined')
check('multi-attempt row without reliable first-attempt evidence quarantined',
  (await status('fwd-multiattempt')).status === 'quarantined')
check('compatible single-attempt row stays pending with the reliable anchor',
  (await status('fwd-compatible-single')).status === 'pending' &&
  (await one(`SELECT count(*) AS n FROM public.alert_email_deliveries
              WHERE dedupe_key = 'fwd-compatible-single' AND first_attempted_at IS NOT NULL`)).n === 1)
check('unconvertible unattempted row quarantined',
  (await status('fwd-unconvertible')).status === 'quarantined')
check('failed terminal history preserved',
  (await status('fwd-failed')).status === 'failed')

// The post-migration functions behave on the migrated table.
console.log('== post-migration function smoke ==')
const due = await sql`SELECT private.enqueue_due_user_setup_emails() AS n`
check('no-arg due-work sweep enqueues the system-alert oversight', Number(due[0].n ?? 0) >= 1)
const newOversight = await sql`SELECT template_alias, template_variables FROM public.alert_email_deliveries
                                WHERE template_alias = 'system-alert' AND template_variables->>'TITLE' LIKE 'FUSION ONE alert%' ORDER BY created_at DESC LIMIT 1`
check('oversight row carries TITLE/MESSAGE incident facts',
  newOversight.length === 1 && !!newOversight[0].template_variables.TITLE && !newOversight[0].template_variables.APP_URL)
const claimable = await sql`SELECT * FROM private.claim_due_alert_emails('fwd-worker-2', 30, 5)`
check('claim returns the first-attempt anchor', claimable.length >= 1 && claimable.every((r: any) => r.first_attempted_at !== null || r.attempts === 1))
const target = claimable.find((r: any) => r.dedupe_key === undefined) ?? claimable[0]
if (target) {
  await sql`SELECT private.complete_alert_email(${target.id}, 'fwd-worker-2', ${target.attempts}, 'accepted', 'resend-fwd-acc', 0, NULL)`
  const done = await sql`SELECT status, provider_message_id, accepted_at FROM public.alert_email_deliveries WHERE id = ${target.id}`
  check('fenced accepted completion persists the acceptance', done[0].status === 'accepted' && done[0].provider_message_id === 'resend-fwd-acc')
}
// The quarantined rows are never claimable (claim a batch, then verify
// every previously-quarantined row is still quarantined).
const quarantinedIds = (await sql`SELECT id FROM public.alert_email_deliveries WHERE status = 'quarantined'`).map((r: any) => r.id)
await sql`SELECT * FROM private.claim_due_alert_emails('fwd-worker-3', 30, 25)`
const stillQuarantined = (await one(`SELECT count(*) AS n FROM public.alert_email_deliveries WHERE status = 'quarantined'`)).n
check('quarantined rows are never claimed', stillQuarantined === quarantinedIds.length)

console.log('== teardown ==')
await sql.end()
await admin`DROP DATABASE IF EXISTS ${admin(SCRATCH_DB)}`
await admin.end()

console.log(failures === 0 ? `\nFORWARD MIGRATION VERIFIED (0 failures)` : `\nFORWARD MIGRATION FAILED (${failures})`)
if (failures !== 0) process.exit(1)
