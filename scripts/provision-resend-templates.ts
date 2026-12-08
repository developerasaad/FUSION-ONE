#!/usr/bin/env bun
// Copyright (c) 2026 developerasaad
// All rights reserved.

// The Node process module (typed globals: env, argv, exit codes). The
// script is a Bun module (top-level await) — the import makes that explicit
// for the TypeScript compiler too.
import process from 'node:process'

/**
 * FUSION ONE — Resend template provisioning (operator tool, one-shot & idempotent).
 *
 * Creates or reconciles — and PUBLISHES — the six canonical Resend templates
 * that the application's email catalogue requires (server/internal/integrations
 * /email/email.go is the contract authority). Every contract is LINK-FREE:
 * no template variable carries an application URL, no template renders a
 * hyperlink, a button, a deep link or any raw URL — the recipient is told
 * what happened and opens FUSION ONE themselves.
 *
 *   alias                        variables                        notes
 *   ──────────────────────────────────────────────────────────────────────
 *   security-verification        OTP_CODE (string),               OTP_CODE is
 *                                PURPOSE (string),               REQUIRED —
 *                                EXPIRY_MINUTES (number)          no fallback
 *                                                                 value is EVER
 *                                                                 assigned
 *   account-setup                — (no variables)
 *   account-setup-reminder       — (no variables)
 *   password-reset-notification  — (no variables)
 *   security-alert               TITLE, MESSAGE
 *   system-alert                 TITLE, MESSAGE
 *
 * Idempotence: each run lists the account's templates, matches by the
 * canonical ALIAS, creates a missing template, PATCHes an existing one whose
 * draft drifted from the canonical spec, and (re)publishes whenever the
 * published version is not the canonical one. A template already identical
 * and published is reported "in sync" and left untouched. Templates outside
 * the six canonical aliases are NEVER modified, renamed or deleted.
 *
 * The verification pass re-reads every published template and asserts the
 * EXACT final contract — content AND the exact published variable set. A
 * previously published APP_URL (or any other obsolete) variable definition
 * that the PATCH failed to remove makes the run FAIL LOUDLY: success is
 * never fabricated.
 *
 * Provisioning is ENTIRELY SEPARATE from the runtime email transport: the
 * server's RESEND_API_KEY (a restricted sending-only key) lives in
 * server/.env; this tool reads its own credential from the environment only:
 *
 *   RESEND_API_KEY           the temporary full-access provisioning key
 *   RESEND_ENDPOINT          optional API override (default https://api.resend.com)
 *
 * Usage:
 *   RESEND_API_KEY=re_… bun run scripts/provision-resend-templates.ts
 *   RESEND_API_KEY=re_… bun run scripts/provision-resend-templates.ts --verify-only
 *
 * The key is never written to disk, never printed, and never appears in any
 * error output. This tool never sends an email — it only reconciles,
 * publishes and verifies templates. Exits non-zero when any template is
 * missing, drifted or unpublished after the run.
 */
const API_KEY = process.env.RESEND_API_KEY?.trim()
const ENDPOINT = (process.env.RESEND_ENDPOINT?.trim() || 'https://api.resend.com').replace(/\/+$/, '')

const VERIFY_ONLY = process.argv.includes('--verify-only')
if (!API_KEY) {
  console.error('provision-resend-templates: RESEND_API_KEY must be set in the environment (the temporary full-access provisioning key).')
  process.exit(2)
}
if (!/^https:\/\//.test(ENDPOINT)) {
  // The Bearer key must never travel in cleartext.
  console.error('provision-resend-templates: RESEND_ENDPOINT must be an https:// origin (got a non-https value).')
  process.exit(2)
}

/** The one sender identity for every FUSION ONE transactional template. */
const SENDER = 'FUSION ONE <no-reply@fusionone.fusiongadgets.in>'

/** A variable spec as sent to the Resend templates API. */
interface VarSpec {
  key: string
  type: 'string' | 'number'
  fallback_value?: string | number
}

/** One canonical template spec. */
interface TemplateSpec {
  alias: string
  subject: string
  html: string
  text: string
  variables: VarSpec[]
}

// ── The shared email frame ────────────────────────────────────────────────────
// Professional, minimal, responsive: a 560px table card on a soft neutral
// surface, letterspaced FUSION ONE wordmark, one restrained separator above
// the quiet footer. Email-client safe (tables + inline styles + one small
// media query). Link-free by contract: no anchors, no buttons, no URLs —
// anywhere, ever.

function frame(bodyHtml: string, preheader: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<title>FUSION ONE</title>
<style>
  @media only screen and (max-width:600px){
    .container{width:100% !important}
    .px{padding-left:20px !important;padding-right:20px !important}
    .code{font-size:26px !important}
  }
</style>
</head>
<body style="margin:0;padding:0;background:#f8fafc;">
<div style="display:none;max-height:0;overflow:hidden;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f8fafc;">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" class="container" width="560" cellpadding="0" cellspacing="0" border="0" style="width:560px;max-width:560px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">
  <tr><td class="px" style="padding:30px 36px 0 36px;">
    <div style="font-size:15px;font-weight:700;letter-spacing:0.22em;color:#1e293b;">FUSION&nbsp;ONE</div>
  </td></tr>
  <tr><td class="px" style="padding:26px 36px 0 36px;">
${bodyHtml}
  </td></tr>
  <tr><td class="px" style="padding:0 36px 30px 36px;">
    <p style="margin:24px 0 0 0;font-size:12px;line-height:1.7;color:#94a3b8;border-top:1px solid #e2e8f0;padding-top:16px;">This is an automated message. Please do not reply.<br>© 2026 FUSION ONE. All rights reserved.</p>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`
}

// ── The six canonical link-free specs ─────────────────────────────────────────

const TEMPLATES: TemplateSpec[] = [
  {
    alias: 'security-verification',
    subject: 'Your FUSION ONE verification code',
    html: frame(`    <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;color:#0f172a;">Your verification code</h1>
    <p style="margin:0 0 0 0;font-size:15px;line-height:1.6;color:#475569;">Your FUSION ONE verification code for {{{PURPOSE}}}.</p>
    <div style="margin:22px 0 0 0;padding:20px 26px;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:10px;text-align:center;">
      <div style="font-size:12px;font-weight:600;letter-spacing:0.14em;color:#6d28d9;text-transform:uppercase;">Verification code</div>
      <div class="code" style="margin-top:10px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.32em;color:#1e293b;">{{{OTP_CODE}}}</div>
    </div>
    <p style="margin:18px 0 0 0;font-size:13px;line-height:1.6;color:#64748b;">This code expires in {{{EXPIRY_MINUTES}}} minutes.</p>
    <p style="margin:14px 0 0 0;font-size:13px;line-height:1.6;color:#64748b;">If you did not request this code, no action is needed — ignore this message and the code will expire.</p>`,
      'Your FUSION ONE verification code is inside.'),
    text: `FUSION ONE

Your verification code

Your FUSION ONE verification code for {{{PURPOSE}}}.

Verification code: {{{OTP_CODE}}}

This code expires in {{{EXPIRY_MINUTES}}} minutes.

If you did not request this code, no action is needed — ignore this message.

This is an automated message. Please do not reply.
© 2026 FUSION ONE. All rights reserved.`,
    variables: [
      { key: 'OTP_CODE', type: 'string' },
      { key: 'PURPOSE', type: 'string' },
      { key: 'EXPIRY_MINUTES', type: 'number' },
    ],
  },
  {
    alias: 'account-setup',
    subject: 'Set up your FUSION ONE account',
    html: frame(`    <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;color:#0f172a;">Set up your FUSION ONE account</h1>
    <p style="margin:0 0 0 0;font-size:15px;line-height:1.6;color:#475569;">A FUSION ONE account has been created for this email address.</p>
    <p style="margin:12px 0 0 0;font-size:15px;line-height:1.6;color:#475569;">Open FUSION ONE and complete email verification and password setup to activate it.</p>`,
      'A FUSION ONE account has been created for this email address.'),
    text: `FUSION ONE

Set up your FUSION ONE account

A FUSION ONE account has been created for this email address.
Open FUSION ONE and complete email verification and password
setup to activate it.

This is an automated message. Please do not reply.
© 2026 FUSION ONE. All rights reserved.`,
    variables: [],
  },
  {
    alias: 'account-setup-reminder',
    subject: 'Reminder: activate your FUSION ONE account',
    html: frame(`    <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;color:#0f172a;">Complete your FUSION ONE account setup</h1>
    <p style="margin:0 0 0 0;font-size:15px;line-height:1.6;color:#475569;">Your FUSION ONE account setup is still incomplete.</p>
    <p style="margin:12px 0 0 0;font-size:15px;line-height:1.6;color:#475569;">Open FUSION ONE and complete email verification and password setup to activate your account.</p>`,
      'Your FUSION ONE account setup is still incomplete.'),
    text: `FUSION ONE

Complete your FUSION ONE account setup

Your FUSION ONE account setup is still incomplete.
Open FUSION ONE and complete email verification and password
setup to activate your account.

This is an automated message. Please do not reply.
© 2026 FUSION ONE. All rights reserved.`,
    variables: [],
  },
  {
    alias: 'password-reset-notification',
    subject: 'Password reset requested',
    html: frame(`    <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;color:#0f172a;">Password reset requested</h1>
    <p style="margin:0 0 0 0;font-size:15px;line-height:1.6;color:#475569;">A FUSION ONE administrator has requested that you reset your password.</p>
    <p style="margin:12px 0 0 0;font-size:15px;line-height:1.6;color:#475569;">Open FUSION ONE and select Forgot password to create a new password using email verification.</p>
    <p style="margin:12px 0 0 0;font-size:13px;line-height:1.6;color:#64748b;">If you were not expecting this request, contact your administrator.</p>`,
      'A FUSION ONE administrator requested a password reset.'),
    text: `FUSION ONE

Password reset requested

A FUSION ONE administrator has requested that you reset your
password.
Open FUSION ONE and select Forgot password to create a new
password using email verification.

If you were not expecting this request, contact your administrator.

This is an automated message. Please do not reply.
© 2026 FUSION ONE. All rights reserved.`,
    variables: [],
  },
  {
    alias: 'security-alert',
    subject: 'FUSION ONE security alert',
    html: frame(`    <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;color:#b91c1c;text-transform:uppercase;">Security alert</div>
    <h1 style="margin:6px 0 10px 0;font-size:20px;line-height:1.3;color:#0f172a;">{{{TITLE}}}</h1>
    <p style="margin:0 0 0 0;font-size:15px;line-height:1.7;color:#475569;white-space:pre-wrap;">{{{MESSAGE}}}</p>`,
      'A FUSION ONE security event needs your attention.'),
    text: `FUSION ONE

SECURITY ALERT

{{{TITLE}}}

{{{MESSAGE}}}

This is an automated message. Please do not reply.
© 2026 FUSION ONE. All rights reserved.`,
    variables: [
      { key: 'TITLE', type: 'string' },
      { key: 'MESSAGE', type: 'string' },
    ],
  },
  {
    alias: 'system-alert',
    subject: 'FUSION ONE system alert',
    html: frame(`    <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;color:#b45309;text-transform:uppercase;">System alert</div>
    <h1 style="margin:6px 0 10px 0;font-size:20px;line-height:1.3;color:#0f172a;">{{{TITLE}}}</h1>
    <p style="margin:0 0 0 0;font-size:15px;line-height:1.7;color:#475569;white-space:pre-wrap;">{{{MESSAGE}}}</p>`,
      'A FUSION ONE system event needs your attention.'),
    text: `FUSION ONE

SYSTEM ALERT

{{{TITLE}}}

{{{MESSAGE}}}

This is an automated message. Please do not reply.
© 2026 FUSION ONE. All rights reserved.`,
    variables: [
      { key: 'TITLE', type: 'string' },
      { key: 'MESSAGE', type: 'string' },
    ],
  },
]

// ── Resend REST client (bare fetch; the key never leaves this process) ────────

interface ApiError extends Error {
  status: number
  name2: string
}

async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${ENDPOINT}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  const raw = await res.text()
  let parsed: any = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    /* unexpected non-JSON body — handled below */
  }
  if (!res.ok) {
    const err: ApiError = Object.assign(new Error(`Resend API ${res.status} ${method} ${path}`), {
      status: res.status,
      name2: parsed?.name ?? 'unknown_error',
    })
    err.message += ` — ${parsed?.name ?? 'unknown_error'}: ${String(parsed?.message ?? raw).slice(0, 200)}`
    throw err
  }
  return parsed as T
}

interface ListedTemplate {
  id: string
  name: string
  alias: string | null
  status: string
}

interface TemplateDetail {
  id: string
  name: string
  alias: string | null
  status: string
  from: string | null
  subject: string | null
  html: string | null
  text: string | null
  has_unpublished_versions?: boolean
  variables: Array<{ key: string; type: string; fallback_value?: string | number | null }>
}

async function listTemplates(): Promise<ListedTemplate[]> {
  const all: ListedTemplate[] = []
  const MAX_PAGES = 20 // a hard stop: a has_more that never clears must not loop forever
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await api<any>('GET', `/templates?limit=100&offset=${all.length}`)
    if (!Array.isArray(res?.data)) {
      throw new Error(`Resend GET /templates returned an unexpected shape (data is not an array) at offset ${all.length}`)
    }
    all.push(...res.data)
    if (!res?.has_more) return all
  }
  throw new Error(`Resend GET /templates pagination exceeded ${MAX_PAGES} pages — refusing to continue blindly`)
}

/** Fetch the template by its canonical alias (the app's send handle). */
async function getTemplate(alias: string): Promise<TemplateDetail | null> {
  try {
    return await api<TemplateDetail>('GET', `/templates/${encodeURIComponent(alias)}`)
  } catch (e: any) {
    if (e?.status === 404) return null
    throw e
  }
}

/** Compare the stored template against the canonical spec (content, not ids).
 * The variable comparison is EXACT — the published variable set must match
 * the link-free contract with nothing extra (a lingering APP_URL definition
 * is a loud failure, never a quiet one) and nothing missing. */
function drift(detail: TemplateDetail, spec: TemplateSpec): string[] {
  const problems: string[] = []
  if (detail.name !== spec.alias) problems.push(`name is "${detail.name}"`)
  if ((detail.alias ?? '') !== spec.alias) problems.push(`alias is "${detail.alias}"`)
  if ((detail.from ?? '') !== SENDER) problems.push(`from is "${detail.from}"`)
  if ((detail.subject ?? '') !== spec.subject) problems.push('subject drifted')
  if ((detail.html ?? '') !== spec.html) problems.push('html drifted')
  if ((detail.text ?? '') !== spec.text) problems.push('text drifted')
  const haveKeys = (detail.variables ?? []).map(v => v.key)
  const wantKeys = spec.variables.map(v => v.key)
  const obsolete = haveKeys.filter(k => !wantKeys.includes(k))
  if (obsolete.length) {
    problems.push(
      `OBSOLETE published variable definition(s) [${obsolete.join(', ')}] still present on "${spec.alias}" — ` +
        `the link-free contract defines exactly [${wantKeys.length ? wantKeys.join(', ') : 'no variables'}]. ` +
        (obsolete.includes('APP_URL')
          ? 'The previously published APP_URL variable was NOT removed from the published template — the reconciliation ' +
            'PATCH did not take effect. DO NOT treat this account as provisioned: remove the obsolete variable through ' +
            'the Resend dashboard or re-run provisioning, then confirm with --verify-only until every template reports ' +
            'an exact match.'
          : 'The reconciliation PATCH did not remove them from the published template; resolve manually and re-verify.'),
    )
  }
  const have = (detail.variables ?? []).map(v => ({
    key: v.key,
    type: v.type,
    fallback_value: v.fallback_value ?? undefined,
  })).map(v => ({ ...v, fallback_value: v.fallback_value === '' ? undefined : v.fallback_value }))
  const want = spec.variables.map(v => ({
    key: v.key,
    type: v.type,
    fallback_value: v.fallback_value ?? undefined,
  }))
  const norm = (vs: any[]) => [...vs].sort((a, b) => a.key.localeCompare(b.key))
  const a = JSON.stringify(norm(have))
  const b = JSON.stringify(norm(want))
  if (a !== b) problems.push(`variables drifted (have ${a}, want ${b})`)
  return problems
}

/** Ownership assertion: the resolved template must actually OCCUPY the
 * canonical alias slot before any write. A foreign template merely NAMED
 * like a canonical alias (auto-slugged to a different alias) must never be
 * PATCHed — that is a manual-review failure, not a write. */
function ownsCanonicalSlot(detail: TemplateDetail, alias: string): boolean {
  return detail.alias === alias || (detail.alias == null && detail.name === alias)
}

// ── Provisioning pass ─────────────────────────────────────────────────────────

const ACTIONS: string[] = []
const FAILURES: string[] = []

for (const spec of TEMPLATES) {
  try {
    const existing = await getTemplate(spec.alias)
    if (!existing) {
      if (VERIFY_ONLY) {
        FAILURES.push(`${spec.alias}: missing (verify-only mode — not created)`)
        continue
      }
      ACTIONS.push(`create ${spec.alias}`)
      const created = await api<{ id: string }>('POST', '/templates', {
        name: spec.alias,
        alias: spec.alias,
        from: SENDER,
        subject: spec.subject,
        html: spec.html,
        text: spec.text,
        variables: spec.variables,
      })
      await api('POST', `/templates/${created.id}/publish`)
      ACTIONS.push(`publish ${spec.alias}`)
      continue
    }
    if (!ownsCanonicalSlot(existing, spec.alias)) {
      FAILURES.push(
        `${spec.alias}: resolved template id=${existing.id} name="${existing.name}" alias="${existing.alias}" does not own the canonical alias — refusing to modify a foreign template; resolve manually`,
      )
      continue
    }
    const problems = drift(existing, spec)
    const unpublishedDraft = existing.has_unpublished_versions === true
    if (problems.length === 0 && existing.status === 'published' && !unpublishedDraft) {
      ACTIONS.push(`in-sync ${spec.alias}`)
      continue
    }
    if (problems.length === 0 && unpublishedDraft) {
      problems.push('draft has unpublished changes (published version is stale)')
    }
    if (VERIFY_ONLY) {
      FAILURES.push(
        `${spec.alias}: ${existing.status !== 'published' ? `status=${existing.status}` : 'drifted'} — ${problems.join('; ')}`,
      )
      continue
    }
    ACTIONS.push(`update ${spec.alias} (${problems.join('; ') || `status=${existing.status}`})`)
    await api('PATCH', `/templates/${existing.id}`, {
      name: spec.alias,
      alias: spec.alias,
      from: SENDER,
      subject: spec.subject,
      html: spec.html,
      text: spec.text,
      variables: spec.variables,
    })
    await api('POST', `/templates/${existing.id}/publish`)
    ACTIONS.push(`publish ${spec.alias}`)
  } catch (e: any) {
    FAILURES.push(`${spec.alias}: provisioning step failed — ${String(e?.message ?? e)}`)
  }
}

// ── Verification pass (always runs — the proof the templates are live) ───────

console.log(VERIFY_ONLY ? 'verify-only mode (no writes)' : `provisioning complete (${ACTIONS.length} actions)`)
for (const a of ACTIONS) console.log(`  · ${a}`)

const results: Array<[string, string, string]> = []
for (const spec of TEMPLATES) {
  if (FAILURES.some(f => f.startsWith(`${spec.alias}:`))) {
    // already recorded as missing/failed in the provisioning pass — no double count
    continue
  }
  const detail = await getTemplate(spec.alias)
  if (!detail) {
    results.push([spec.alias, 'MISSING', '—'])
    FAILURES.push(`${spec.alias}: not retrievable after provisioning`)
    continue
  }
  const problems = drift(detail, spec)
  const published = detail.status === 'published'
  if (!published) problems.unshift(`status=${detail.status}`)
  results.push([spec.alias, published ? 'published' : detail.status, problems.length ? problems.join('; ') : 'exact match'])
  if (problems.length) FAILURES.push(`${spec.alias}: ${problems.join('; ')}`)
}

console.log('\nfinal template state (GET /templates/{alias}):')
for (const [alias, status, note] of results) {
  console.log(`  ${alias.padEnd(28)} ${status.padEnd(11)} ${note}`)
}

const unrelated = await listTemplates()
const untouched = unrelated.filter(t => !TEMPLATES.some(s => s.alias === t.alias))
const nameCollisions = unrelated.filter(
  t => !TEMPLATES.some(s => s.alias === t.alias) && TEMPLATES.some(s => s.alias === t.name),
)
console.log(`\nunrelated templates left untouched: ${untouched.length === 0 ? 'none present' : untouched.map(t => t.name).join(', ')}`)
for (const c of nameCollisions) {
  console.error(`  ⚠ non-canonical template id=${c.id} name="${c.name}" (alias="${c.alias}") collides with a canonical alias as its NAME — left untouched, review manually`)
}

if (FAILURES.length) {
  console.error(`\nFAILURES (${FAILURES.length}):`)
  for (const f of FAILURES) console.error(`  ✗ ${f}`)
  process.exitCode = 1
}
if (!FAILURES.length) {
  console.log('\nall six link-free canonical templates are published and exact — provisioned by alias, sender ' + SENDER)
} else {
  console.error('\nPROVISIONING INCOMPLETE — resolve the failures above and re-run (idempotent).')
}
