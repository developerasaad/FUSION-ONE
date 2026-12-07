#!/usr/bin/env bun
// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — developer session helper.
 *
 * Creates a REAL backend session (password + OTP MFA), stores the cookies in
 * scripts/.session.json (0600, gitignored), and can then measure the exact
 * endpoints the SPA calls so you can tell whether the backend or the frontend
 * is slow.
 *
 * Usage:
 *   bun run scripts/dev-session.ts login <email> <password>
 *   bun run scripts/dev-session.ts verify <otp-code>
 *   bun run scripts/dev-session.ts whoami
 *   bun run scripts/dev-session.ts test
 *   bun run scripts/dev-session.ts logout
 *
 * Base URL defaults to production; override with FUSION_API_BASE:
 *   FUSION_API_BASE=http://localhost:3001 bun run scripts/dev-session.ts test
 *
 * Credentials are NEVER written to disk — only the resulting cookies are.
 */
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const JAR_PATH = join(HERE, '.session.json')
const BASE = (process.env.FUSION_API_BASE ?? 'https://fusionone-backend.fusiongadgets.in').replace(/\/+$/, '')
// The backend rejects unsafe methods whose Origin is not in
// FUSIONONE_ALLOWED_ORIGINS (CSRF_ORIGIN_REJECTED). A CLI client must therefore
// send one of the trusted origins explicitly.
const ORIGIN =
  process.env.FUSION_ORIGIN ?? 'https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai'

interface Jar {
  base: string
  cookies: Record<string, string>
  updatedAt: string
}

function loadJar(): Jar {
  if (!existsSync(JAR_PATH)) return { base: BASE, cookies: {}, updatedAt: new Date().toISOString() }
  try {
    const parsed = JSON.parse(readFileSync(JAR_PATH, 'utf8')) as Jar
    return { base: BASE, cookies: parsed.cookies ?? {}, updatedAt: parsed.updatedAt ?? new Date().toISOString() }
  } catch {
    return { base: BASE, cookies: {}, updatedAt: new Date().toISOString() }
  }
}

function saveJar(jar: Jar): void {
  jar.base = BASE
  jar.updatedAt = new Date().toISOString()
  writeFileSync(JAR_PATH, JSON.stringify(jar, null, 2) + '\n', { mode: 0o600 })
}

/** Apply Set-Cookie headers into the jar (name=value only; deletions honored). */
function absorb(jar: Jar, setCookies: string[]): void {
  for (const sc of setCookies) {
    const first = sc.split(';')[0] ?? ''
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    const dropped = value === '' || /max-age=0/i.test(sc) || /expires=thu, 01 jan 1970/i.test(sc)
    if (dropped) delete jar.cookies[name]
    else jar.cookies[name] = value
  }
}

interface CallResult {
  status: number
  ttfbMs: number
  totalMs: number
  bytes: number
  body: string
}

async function call(path: string, opts: { method?: string; json?: unknown } = {}): Promise<CallResult> {
  const jar = loadJar()
  const headers = new Headers()
  headers.set('origin', ORIGIN)
  const cookie = Object.entries(jar.cookies).map(([k, v]) => `${k}=${v}`).join('; ')
  if (cookie) headers.set('cookie', cookie)
  let body: string | undefined
  if (opts.json !== undefined) {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(opts.json)
  }

  const t0 = performance.now()
  const res = await fetch(`${BASE}${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body })
  const ttfbMs = performance.now() - t0
  // Bun exposes every Set-Cookie line here; fall back to the folded header.
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  if (setCookies.length === 0) {
    const folded = res.headers.get('set-cookie')
    if (folded) setCookies.push(folded)
  }
  absorb(jar, setCookies)
  saveJar(jar)

  const text = await res.text()
  return { status: res.status, ttfbMs, totalMs: performance.now() - t0, bytes: text.length, body: text }
}

function maskEmail(email: string): string {
  const at = email.indexOf('@')
  if (at <= 0) return '***'
  const local = email.slice(0, at)
  return `${local.slice(0, 2)}***${email.slice(at)}`
}

function printCookies(): void {
  const jar = loadJar()
  const names = Object.keys(jar.cookies)
  console.log(`  cookies: ${names.length ? names.join(', ') : '(none)'}`)
  for (const n of names) {
    const v = jar.cookies[n]
    console.log(`    ${n} = ${v.slice(0, 6)}...${v.slice(-4)} (len ${v.length})`)
  }
}

// ─── commands ────────────────────────────────────────────────────────────────

async function login(email: string, password: string): Promise<void> {
  console.log(`POST ${BASE}/api/auth/login  (${maskEmail(email)})`)
  const res = await call('/api/auth/login', { json: { email, password } })
  console.log(`  status=${res.status} ttfb=${res.ttfbMs.toFixed(0)}ms total=${res.totalMs.toFixed(0)}ms`)
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(res.body) as Record<string, unknown>
  } catch {
    /* non-JSON */
  }
  if (res.status !== 200) {
    console.log(`  body: ${res.body.slice(0, 300)}`)
    process.exit(1)
  }
  if (parsed.mfaRequired) {
    console.log(`  MFA required → channel=${String(parsed.channel)} destination=${String(parsed.destinationMask)}`)
    console.log(`  A verification code was sent. Next: bun run scripts/dev-session.ts verify <code>`)
  } else {
    console.log('  no MFA challenge returned — session may already be established')
  }
  printCookies()
}

async function verify(code: string): Promise<void> {
  console.log(`POST ${BASE}/api/auth/mfa/verify`)
  const res = await call('/api/auth/mfa/verify', { json: { code } })
  console.log(`  status=${res.status} ttfb=${res.ttfbMs.toFixed(0)}ms total=${res.totalMs.toFixed(0)}ms`)
  if (res.status !== 200) {
    console.log(`  body: ${res.body.slice(0, 300)}`)
    process.exit(1)
  }
  console.log('  session established')
  printCookies()
  console.log(`\nSaved to ${JAR_PATH}`)
}

async function whoami(): Promise<void> {
  const res = await call('/api/auth/session')
  console.log(`GET /api/auth/session → ${res.status} (${res.ttfbMs.toFixed(0)}ms)`)
  console.log(`  ${res.body.slice(0, 400)}`)
}

interface Endpoint {
  path: string
  /** dashboard + analytics endpoints require the financial-year id. */
  needsFy?: boolean
}

const ENDPOINTS: Endpoint[] = [
  { path: '/api/auth/session' },
  { path: '/api/store' },
  { path: '/api/financial-years' },
  { path: '/api/dashboard', needsFy: true },
  { path: '/api/alerts/summary' },
  { path: '/api/alerts/groups' },
  { path: '/api/sales' },
  { path: '/api/parties' },
  { path: '/api/inventory' },
  { path: '/api/analytics/overview', needsFy: true },
  { path: '/api/analytics/sales', needsFy: true },
  { path: '/api/analytics/money', needsFy: true },
  { path: '/api/analytics/purchase', needsFy: true },
  { path: '/api/analytics/inventory', needsFy: true },
  { path: '/api/message/overview' },
  { path: '/api/message/jobs' },
  { path: '/api/users' },
  { path: '/api/auth/contacts' },
]

/** Resolve the open (or latest) financial-year id for the fy-scoped endpoints. */
async function resolveFy(): Promise<string | null> {
  const res = await call('/api/financial-years')
  if (res.status !== 200) return null
  try {
    const parsed = JSON.parse(res.body) as { financial_years?: { id: string; status: string; start_date: string }[] }
    const years = parsed.financial_years ?? []
    if (years.length === 0) return null
    const open = years.find((y) => y.status !== 'closed')
    if (open) return open.id
    return years.slice().sort((a, b) => b.start_date.localeCompare(a.start_date))[0]?.id ?? null
  } catch {
    return null
  }
}

async function test(): Promise<void> {
  console.log(`Backend: ${BASE}`)
  const jar = loadJar()
  if (!jar.cookies['__Host-fusion_session'] && !jar.cookies['fusion_session']) {
    console.log('No session cookie found. Run login + verify first.')
    process.exit(1)
  }

  // Warm-up (first request pays TLS setup), then measure two passes.
  await call('/api/auth/session').catch(() => undefined)
  const fy = await resolveFy()
  console.log(`financial year: ${fy ?? '(none found — fy-scoped endpoints will 400)'}`)

  const rows: { path: string; status: number; ttfb: number; total: number; bytes: number }[] = []
  for (const ep of ENDPOINTS) {
    const path = ep.needsFy && fy ? `${ep.path}?fy=${encodeURIComponent(fy)}` : ep.path
    let best: CallResult | null = null
    for (let i = 0; i < 2; i++) {
      try {
        const r = await call(path)
        if (!best || r.ttfbMs < best.ttfbMs) best = r
      } catch (err) {
        console.log(`  ${path} → request failed: ${String((err as Error).message).slice(0, 80)}`)
        break
      }
    }
    if (best) rows.push({ path, status: best.status, ttfb: best.ttfbMs, total: best.totalMs, bytes: best.bytes })
  }

  console.log('\nendpoint                            status    ttfb    total     bytes')
  console.log('-'.repeat(70))
  for (const r of rows) {
    const flag = r.status >= 400 ? '  <-- ERROR' : ''
    console.log(
      `${r.path.padEnd(34)} ${String(r.status).padStart(6)} ${r.ttfb.toFixed(0).padStart(6)}ms ${r.total
        .toFixed(0)
        .padStart(6)}ms ${String(r.bytes).padStart(8)}${flag}`,
    )
  }
  console.log('-'.repeat(70))

  const ok = rows.filter((r) => r.status < 400)
  const sumTtfb = ok.reduce((s, r) => s + r.ttfb, 0)
  const slowest = ok.slice().sort((a, b) => b.ttfb - a.ttfb)[0]
  const fastest = ok.slice().sort((a, b) => a.ttfb - b.ttfb)[0]
  console.log(`successful endpoints: ${ok.length}/${rows.length}`)
  console.log(`sum of TTFB (if serial): ${sumTtfb.toFixed(0)}ms`)
  if (slowest) console.log(`slowest: ${slowest.path} ${slowest.ttfb.toFixed(0)}ms`)
  if (fastest) console.log(`fastest: ${fastest.path} ${fastest.ttfb.toFixed(0)}ms`)
}

function logout(): void {
  if (existsSync(JAR_PATH)) {
    rmSync(JAR_PATH)
    console.log('session jar removed')
  } else {
    console.log('no session jar to remove')
  }
}

// ─── entry ───────────────────────────────────────────────────────────────────

const [cmd, a1, a2] = process.argv.slice(2)
switch (cmd) {
  case 'login': {
    const email = a1 ?? process.env.FUSION_EMAIL
    const password = a2 ?? process.env.FUSION_PASSWORD
    if (!email || !password) {
      console.error('usage: bun run scripts/dev-session.ts login <email> <password>')
      process.exit(2)
    }
    await login(email, password)
    break
  }
  case 'verify': {
    if (!a1) {
      console.error('usage: bun run scripts/dev-session.ts verify <otp-code>')
      process.exit(2)
    }
    await verify(a1)
    break
  }
  case 'whoami':
    await whoami()
    break
  case 'test':
    await test()
    break
  case 'logout':
    logout()
    break
  default:
    console.error('usage: bun run scripts/dev-session.ts <login|verify|whoami|test|logout> [...]')
    process.exit(2)
}
