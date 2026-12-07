// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSIONONE TEST baseline reseed (TEST project ONLY — never production).
 *
 * Seeds the comprehensive, deterministic standard baseline required by the
 * financial-year refactor specification (§12.4/§12.5/§12.6) by exercising
 * the REAL application flows end-to-end — since M16 entirely through the
 * Go application API (cookie-session JSON on FUSIONONE_API_BASE; the
 * legacy business RPCs are gone, dropped by migration 0054):
 *
 *   1. Owner identity: planted directly in public.users (the table is
 *      self-sufficient since 0054 — no auth.users, no Admin API), then a
 *      session row is planted with a random token whose SHA-256 digest the
 *      Go server's cookie middleware validates — so the seed exercises the
 *      same authorization path the app uses (both permission challenges).
 *   2. POST /api/store/setup: store + Cash + first bank account + payment
 *      modes + the bootstrap financial year FY 2025–26, created OPEN (the
 *      one year allowed to open without a predecessor) — one transaction.
 *   3. FY 2025–26 history via the REAL API (POST /api/purchases,
 *      /api/sales, /api/sales/{id}/payments, /api/purchases/{id}/payments,
 *      /api/accounts/add-funds, /api/accounts/transfer-funds,
 *      /api/proformas, /api/sales/{id}/cancel,
 *      /api/purchases/recovery-bills): fully-paid, partially-paid and
 *      unpaid invoices; trade-in received, resold, and the originating
 *      sale cancelled with a recovery bill; an open proforma that stays
 *      unconverted (year-end review warning).
 *   4. POST /api/financial-years/{id}/close (FY 2025–26): the REAL close —
 *      readiness validation rerun transactionally, the immutable closing
 *      record persisted (account balances, receivables, payables,
 *      inventory position), the year frozen, and FY 2026–27 prepared
 *      UPCOMING.
 *   5. POST /api/financial-years/{id}/open (FY 2026–27): the REAL year
 *      transition — opening balances derived from the finalized closing
 *      record.
 *   6. FY 2026–27 activity via the REAL API, including the MANDATORY
 *      cross-year fixtures: partial and full collection of FY 2025–26
 *      invoices in FY 2026–27, a cross-year supplier payment, the sale of
 *      a device acquired in FY 2025–26 (canonical cross-year device), a
 *      manual device add documented by a Type-A purchase line (0020), a
 *      current-year trade-in left in stock, and an open proforma.
 *   7. POST /api/financial-years (FY 2027–28): strictly UPCOMING, never
 *      opened.
 *
 * Deterministic: fixed dates and amounts; bill numbers derive from the API
 * counters in execution order. Safe to rerun after reset-test.ts (the
 * standard workflow: reset-test.ts → seed-test-baseline.ts). The planted
 * session rows are removed again when the seed finishes (or aborts).
 *
 * Usage (from database/tools):
 *   bun run reset-test.ts && bun run seed-test-baseline.ts
 *   (FUSIONONE_API_BASE defaults to http://localhost:3001)
 */
import postgres from 'postgres'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function loadEnv(): Record<string, string> {
  const raw = readFileSync(join(HERE, '.env'), 'utf8')
  return Object.fromEntries(
    raw.split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => {
      const i = l.indexOf('=')
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
    }),
  )
}

const env = loadEnv()
const DB_URL = process.env.FUSIONONE_ADMIN_DB_URL || env.TEST_SUPABASE_DB_URL
if (!DB_URL) {
  throw new Error('TEST_SUPABASE_DB_URL required in .env')
}
// The Go application API this seed drives (M16: the Go server is the only
// application — there is no Supabase Auth / Admin API path anymore).
const API_BASE = (process.env.FUSIONONE_API_BASE || env.FUSIONONE_API_BASE || 'http://localhost:3001').replace(/\/$/, '')
// The server's FUSIONONE_APP_ORIGIN (server/.env): the same-origin check on
// unsafe methods accepts it verbatim.
const APP_ORIGIN = process.env.FUSIONONE_APP_ORIGIN || env.FUSIONONE_APP_ORIGIN || 'http://localhost:3000'

// SAFETY (spec §12.1): positively assert the ISOLATED TEST project identity
// before the first write; refuse every non-TEST reference.
// egdrnhtmclvhsfjvhyam = the ONLY isolated TEST project (ap-southeast-2).
// hahrncmeccjaxekydpsn (oregon/us-west-2) is the LIVE VM's database — it
// carries real business activity and real WhatsApp deliveries and is
// treated with the same never-touch discipline as production.
// jzdnesudczqksghosmmx = production (never touch).
//
// --local-isolated: an explicit opt-in for a disposable ISOLATED LOCAL
// PostgreSQL database (host must be localhost/127.0.0.1) initialized from
// the canonical migration chain (apply.ts + the platform shim). Every
// LIVE-ref refusal stays active; the local DSN must still be verified by
// the operator standing it up.
const LOCAL_ISOLATED = process.argv.includes('--local-isolated')
const TEST_REF = 'egdrnhtmclvhsfjvhyam'
const LIVE_REFS = ['hahrncmeccjaxekydpsn', 'jzdnesudczqksghosmmx']
const isLocalHostDSN = (dsn: string): boolean => {
  const host = (dsn.match(/@([^:/@]+)[:/]/) || [])[1] || ''
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}
if (LOCAL_ISOLATED) {
  if (!isLocalHostDSN(DB_URL)) {
    throw new Error('SAFETY ABORT: --local-isolated requires a localhost DSN (the disposable isolated database).')
  }
  console.log('[local-isolated] verified disposable local database target:', DB_URL)
} else if (!DB_URL.includes(TEST_REF)) {
  throw new Error('SAFETY ABORT: the connection is not the isolated TEST project (egdrnhtmclvhsfjvhyam).')
}
for (const ref of LIVE_REFS) {
  if (DB_URL.includes(ref) || API_BASE.includes(ref)) {
    throw new Error(`SAFETY ABORT: the LIVE project reference ${ref} is configured — refusing to seed.`)
  }
}

const sql = postgres(DB_URL, { max: 1, prepare: false, idle_timeout: 5 })

const OWNER_EMAIL = 'owner.e2e@fusionone.test'

// ── helpers ──────────────────────────────────────────────────────────────────

let failures = 0
function ok(condition: boolean, label: string, detail?: unknown): void {
  if (condition) {
    console.log(`  PASS  ${label}`)
  } else {
    failures++
    console.log(`  FAIL  ${label}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ''}`)
  }
}

/** postgres.js returns DATE columns as Date objects — YYYY-MM-DD view. */
const day = (v: Date | string | null | undefined): string =>
  v == null ? '' : (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))

// ── the Go application API (cookie session, same-origin) ────────────────────

/** Raw session token + digest of the planted app_sessions row. */
let sessionRaw = ''
let sessionDigest = ''

async function cleanupSession(): Promise<void> {
  if (!sessionDigest) return
  try {
    await sql`DELETE FROM public.app_sessions WHERE token_digest = ${sessionDigest}`
  } catch {}
}

/**
 * Calls the Go application API as the planted owner. Error responses use
 * the canonical envelope {error:{code,message,requestId}} — surfaced
 * loudly; any non-2xx aborts the seed.
 */
async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: `fusion_session=${sessionRaw}`,
      Origin: APP_ORIGIN,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    const err = (json as any)?.error
    throw new Error(
      `API ${method} ${path} → ${res.status} ${err?.code ?? 'UNKNOWN'}: ${err?.message ?? JSON.stringify(json) ?? '(no body)'} (requestId ${err?.requestId ?? '?'})`,
    )
  }
  return json as T
}

// ── the baseline ─────────────────────────────────────────────────────────────

async function main() {
  // ══ 0. Preconditions ══════════════════════════════════════════════════════
  const mig = await sql`SELECT count(*)::int AS n FROM public.schema_migrations`
  ok(mig[0].n >= 25, `migration chain at 0025+ (${mig[0].n} rows)`, mig[0].n)
  const preStore = await sql`SELECT count(*)::int AS n FROM public.store`
  if (preStore[0].n !== 0) {
    throw new Error('Store already exists — run reset-test.ts first (reset and seed are distinct operations).')
  }
  // The Go application server must be up (it is the only write path).
  const health = await fetch(`${API_BASE}/health/ready`).then((r) => r.json()).catch(() => null)
  if (health?.status !== 'ready') {
    throw new Error(`Go application server not ready at ${API_BASE} (FUSIONONE_API_BASE) — start it first.`)
  }

  // ══ 1. Owner identity (direct public.users plant + session) ══════════════
  console.log('── 1. Owner identity ──')
  // public.users is self-sufficient since 0054 (no auth.users FK, no
  // provisioning trigger): INSERT works directly. display_name is
  // provisioned here so a fresh baseline login lands directly in the
  // application (the /profile-setup guard only triggers when it is missing
  // — same convention as the legacy seed: 'Test Owner').
  await sql`
    INSERT INTO public.users (id, email, user_type, status, display_name, email_verified_at)
    VALUES (gen_random_uuid(), ${OWNER_EMAIL}, 'owner', 'active', 'Test Owner', now())
    ON CONFLICT (email) DO NOTHING`
  const ownerRow = await sql`SELECT id, user_type, status, display_name FROM public.users WHERE email = ${OWNER_EMAIL}`
  const ownerId: string = ownerRow[0].id
  ok(ownerRow[0]?.user_type === 'owner' && ownerRow[0]?.status === 'active' && ownerRow[0]?.display_name === 'Test Owner', 'owner provisioned (owner/active/Test Owner)')

  // Plant the owner's session directly (the Go integration tests' pattern):
  // a random 64-hex token; only its SHA-256 digest is stored. The API calls
  // below carry Cookie: fusion_session=<raw token>. Since the auth-v2
  // migrations (0063) provenance is NOT optional — the session middleware
  // fails closed on a session without auth_method/mfa_channel — the planted
  // row carries the same provenance the real password+email-OTP login flow
  // records (verified provenance, fresh recent-verification).
  sessionRaw = randomBytes(32).toString('hex')
  sessionDigest = createHash('sha256').update(sessionRaw).digest('hex')
  await sql`
    INSERT INTO public.app_sessions (id, user_id, token_digest, expires_at,
                                     auth_method, mfa_channel, mfa_verified_at, recent_verification_at)
    VALUES (gen_random_uuid(), ${ownerId}, ${sessionDigest}, now() + interval '1 day',
            'password_mfa', 'email', now(), now())`

  // ══ 2. Store setup — bootstrap FY 2025–26 (created OPEN) ═════════════════
  console.log('── 2. Store setup (bootstrap FY 2025–26 open) ──')
  const setup = await api<{ store_id: string; financial_year_id: string }>('POST', '/api/store/setup', {
    name: 'Fusion Gadgets',
    phone: '+91 98765 43210',
    address: 'Shop 12, Market Road, Bahraich, UP 271801',
    email: 'hello@fusiongadgets.in',
    gstin: '09ABCDE1234F1Z5',
    bank_name: 'HDFC Current Account',
    payment_modes: ['UPI', 'NEFT'],
    fy_start: '2025-04-01',
    fy_end: '2026-03-31',
  })
  ok(Boolean(setup?.store_id) && Boolean(setup?.financial_year_id), 'store + bootstrap FY created', setup)

  const fy2526 = (await sql`SELECT id FROM public.financial_years WHERE start_date = '2025-04-01'`)[0].id as string
  const fyStatus = (await sql`SELECT status FROM public.financial_years WHERE id = ${fy2526}`)[0].status
  ok(fyStatus === 'open', 'FY 2025–26 bootstrap year is OPEN', fyStatus)

  const accounts = await sql`SELECT id, name, is_cash FROM public.bank_accounts ORDER BY name`
  const hdfc = accounts.find((a) => !a.is_cash)!.id as string
  const cash = accounts.find((a) => a.is_cash)!.id as string
  const modes = await sql`SELECT id, name, bank_account_id FROM public.payment_modes ORDER BY name`
  const upi = modes.find((m) => m.name === 'UPI')!.id as string
  const neft = modes.find((m) => m.name === 'NEFT')!.id as string
  ok(accounts.length === 2 && modes.length === 2, 'bank accounts + payment modes provisioned')

  // ══ 3. Parties (POST /api/parties — the canonicalizing path) ═════════════
  console.log('── 3. Parties ──')
  const partyIds = new Map<string, string>()
  for (const [name, number, address] of [
    ['Rahul Sharma',  '9876500001', 'Civil Lines, Bahraich'],
    ['Priya Verma',   '9876500002', 'Nanpara Road, Bahraich'],
    ['Aman Khan',     '9876500003', 'Kaiserganj'],
    ['Neha Gupta',    '9876500004', 'Charda'],
    ['MobileHub Distributors', '9876600001', 'Lucknow'],
    ['Galaxy Traders',         '9876600002', 'Bareilly'],
  ] as const) {
    const created = await api<{ party: { id: string; name: string } }>('POST', '/api/parties', {
      name, number, address,
    })
    partyIds.set(name, created.party.id)
  }
  const party = (name: string) => partyIds.get(name)!
  ok(partyIds.size === 6, 'six parties created through the API')

  // ══ 4. FY 2025–26 history (REAL API flows) ═══════════════════════════════
  console.log('── 4. FY 2025–26 history ──')

  // Opening capital.
  await api('POST', '/api/accounts/add-funds', {
    bank_account_id: hdfc, amount: 500000, date: '2025-04-05',
    notes: 'Opening capital', financial_year_id: fy2526,
  })

  // PUR-0001: three devices, partially paid at creation.
  const pur1 = await api<{ purchase_id: string }>('POST', '/api/purchases', {
    financial_year_id: fy2526, party_id: party('MobileHub Distributors'), date: '2025-04-15',
    bank_account_id: hdfc, payment_mode_id: upi, paid: 30000,
    items: [
      { brand: 'Samsung', model: 'Galaxy A15', imei: '356789010123456', ram_rom: '8/128', color: 'Blue',   purchase_price: 13500, base_selling_price: 16999 },
      { brand: 'Redmi',   model: 'Note 13',    imei: '356789010123457', ram_rom: '6/128', color: 'Black', purchase_price: 11200, base_selling_price: 14499 },
      { brand: 'Vivo',    model: 'T2 5G',      imei: '356789010123458', ram_rom: '8/256', color: 'Gold',  purchase_price: 15800, base_selling_price: 19999 },
    ],
  })
  // PUR-0002: two devices, fully paid at creation.
  const pur2 = await api<{ purchase_id: string }>('POST', '/api/purchases', {
    financial_year_id: fy2526, party_id: party('Galaxy Traders'), date: '2025-06-10',
    bank_account_id: hdfc, payment_mode_id: neft, paid: 24500,
    items: [
      { brand: 'Realme',  model: 'Narzo 70',  imei: '356789010123459', ram_rom: '8/128', color: 'Green', purchase_price: 10500, base_selling_price: 13999 },
      { brand: 'OnePlus', model: 'Nord CE4',  imei: '356789010123460', ram_rom: '8/128', color: 'Grey',  purchase_price: 14000, base_selling_price: 17999 },
    ],
  })
  // PUR-0003: two devices, UNPAID (carried into the next year).
  const pur3 = await api<{ purchase_id: string }>('POST', '/api/purchases', {
    financial_year_id: fy2526, party_id: party('MobileHub Distributors'), date: '2025-09-20',
    bank_account_id: hdfc, payment_mode_id: null, paid: 0,
    items: [
      { brand: 'Apple',  model: 'iPhone 13',  imei: '356789010123461', ram_rom: '4/128', color: 'Midnight', purchase_price: 38000, base_selling_price: 44900 },
      { brand: 'Google', model: 'Pixel 7a',   imei: '356789010123462', ram_rom: '8/128', color: 'Sea',      purchase_price: 27500, base_selling_price: 32999 },
    ],
  })
  void pur2

  const invByImei = async (imei: string) =>
    (await sql`SELECT id FROM public.inventory_items WHERE imei = ${imei}`)[0].id as string

  // SAL-0001: fully paid at creation.
  await api('POST', '/api/sales', {
    financial_year_id: fy2526, party_id: party('Rahul Sharma'), date: '2025-05-02',
    discount: 0, paid: 16999, bank_account_id: hdfc, payment_mode_id: upi,
    items: [{ inventory_item_id: await invByImei('356789010123456'), sold_price: 16999 }],
    trade_ins: [],
  })
  // SAL-0002: partially paid at creation, fully collected later in the year.
  const sal2 = await api<{ sale_id: string }>('POST', '/api/sales', {
    financial_year_id: fy2526, party_id: party('Priya Verma'), date: '2025-07-18',
    discount: 0, paid: 5000, bank_account_id: hdfc, payment_mode_id: upi,
    items: [{ inventory_item_id: await invByImei('356789010123457'), sold_price: 14499 }],
    trade_ins: [],
  })
  await api('POST', `/api/sales/${sal2.sale_id}/payments`, {
    amount: 9499, date: '2025-08-05', bank_account_id: hdfc, payment_mode_id: upi,
  })

  // SAL-0003: with a trade-in (device received into stock), partially paid
  // at creation and fully collected in-year — later CANCELLED (the
  // recovery-flow fixture).
  const sal3 = await api<{ sale_id: string }>('POST', '/api/sales', {
    financial_year_id: fy2526, party_id: party('Aman Khan'), date: '2025-10-12',
    discount: 0, paid: 10000, bank_account_id: hdfc, payment_mode_id: upi,
    items: [{ inventory_item_id: await invByImei('356789010123458'), sold_price: 19999 }],
    trade_ins: [{ brand: 'Redmi', model: '9A', imei: '356789010123470', ram_rom: '3/32', color: 'Blue', credit_value: 2500, mrp: 7999 }],
  })
  await api('POST', `/api/sales/${sal3.sale_id}/payments`, {
    amount: 7499, date: '2026-02-10', bank_account_id: hdfc, payment_mode_id: upi,
  })

  // SAL-0004: UNPAID — the previous-year outstanding invoice, partially
  // collected in FY 2026–27 (spec §12.6).
  const sal4 = await api<{ sale_id: string }>('POST', '/api/sales', {
    financial_year_id: fy2526, party_id: party('Neha Gupta'), date: '2026-01-25',
    discount: 0, paid: 0, bank_account_id: hdfc, payment_mode_id: null,
    items: [{ inventory_item_id: await invByImei('356789010123462'), sold_price: 32999 }],
    trade_ins: [],
  })
  // PI-0001 (open proforma of the CLOSED year): quoted 2026-01-10 while the
  // iPhone 13 was in stock; the device is then sold below — the quotation
  // stays open and is surfaced as a closing-review warning.
  await api('POST', '/api/proformas', {
    financial_year_id: fy2526, party_id: party('Neha Gupta'), date: '2026-01-10', discount: 0,
    items: [{ inventory_item_id: await invByImei('356789010123461'), rate: 44900 }],
    trade_ins: [],
  })
  // SAL-0005: partially paid — fully collected in FY 2026–27 (spec §12.6).
  const sal5 = await api<{ sale_id: string }>('POST', '/api/sales', {
    financial_year_id: fy2526, party_id: party('Rahul Sharma'), date: '2026-01-25',
    discount: 0, paid: 20000, bank_account_id: hdfc, payment_mode_id: upi,
    items: [{ inventory_item_id: await invByImei('356789010123461'), sold_price: 44900 }],
    trade_ins: [],
  })
  // Supplier payment in-year for PUR-0001's remaining due.
  await api('POST', `/api/purchases/${pur1.purchase_id}/payments`, {
    amount: 10500, date: '2025-12-01', bank_account_id: hdfc, payment_mode_id: neft,
  })

  // SAL-0006: sell the received trade-in device (CASH payment at creation).
  await api('POST', '/api/sales', {
    financial_year_id: fy2526, party_id: party('Priya Verma'), date: '2026-03-20',
    discount: 0, paid: 4200, bank_account_id: cash, payment_mode_id: null,
    items: [{ inventory_item_id: await invByImei('356789010123470'), sold_price: 4200 }],
    trade_ins: [],
  })
  // An inter-account transfer (HDFC → Cash).
  await api('POST', '/api/accounts/transfer-funds', {
    from_bank_account_id: hdfc, to_bank_account_id: cash, amount: 20000, date: '2025-11-15',
    notes: 'Cash float', financial_year_id: fy2526,
  })

  // Cancel SAL-0003 (fully paid by now): its Vivo T2 returns to stock, its
  // payments are reversed with clamped debit entries, and the RESOLD
  // trade-in branch cancels the hidden PUR-TRD acquisition — then the
  // explicit recovery bill documents the re-acquisition (credit-settled).
  const cancel3 = await api<{ resold: unknown[] }>('POST', `/api/sales/${sal3.sale_id}/cancel`)
  const tiRow = (await sql`SELECT id FROM public.trade_ins WHERE sale_id = ${sal3.sale_id}`)[0]
  const recoveryBill = await api<{ bill_number: string }>('POST', '/api/purchases/recovery-bills', {
    sale_id: sal3.sale_id, trade_in_id: tiRow.id,
  })
  ok((cancel3?.resold ?? []).length === 1 && typeof recoveryBill?.bill_number === 'string', 'cancelled sale + recovery bill (resold trade-in)', { cancel3, recoveryBill })

  // ══ 5. The REAL close of FY 2025–26 ═══════════════════════════════════════
  console.log('── 5. Close FY 2025–26 (real close) ──')
  const readiness = await api<{ can_close: boolean; close_blocked_reason?: string; findings: Array<{ severity: string }> }>(
    'GET', `/api/financial-years/${fy2526}/closing-readiness`)
  const blocking = (readiness?.findings ?? []).filter((f) => f.severity === 'blocking')
  ok(blocking.length === 0 && readiness.can_close === true, 'readiness review: no blocking findings', { blocking, reason: readiness.close_blocked_reason })
  const closeResult = await api<{ closing_id: string; next_financial_year_id: string }>(
    'POST', `/api/financial-years/${fy2526}/close`)
  ok(Boolean(closeResult?.closing_id), 'closing record persisted', closeResult)
  const closedStatus = (await sql`SELECT status, closed_at, closed_by FROM public.financial_years WHERE id = ${fy2526}`)[0]
  ok(closedStatus.status === 'closed' && closedStatus.closed_at !== null && closedStatus.closed_by === ownerId, 'FY 2025–26 closed with actor + timestamp', closedStatus)

  const closingRec = (await sql`SELECT * FROM public.financial_year_closings WHERE financial_year_id = ${fy2526}`)[0]
  const closingReceivables = await sql`SELECT bill_number, amount FROM public.closing_receivables WHERE closing_id = ${closingRec.id} ORDER BY bill_number`
  const closingPayables = await sql`SELECT bill_number, amount FROM public.closing_payables WHERE closing_id = ${closingRec.id} ORDER BY bill_number`
  const closingInventory = await sql`SELECT imei, snapshot_value FROM public.closing_inventory_items WHERE closing_id = ${closingRec.id} ORDER BY imei`
  ok(Number(closingRec.total_receivables) === 32999 + 24900 && closingReceivables.length === 2,
    'closing receivables frozen (SAL-0004 ₹32,999 + SAL-0005 ₹24,900)', { total: closingRec.total_receivables, rows: closingReceivables })
  ok(Number(closingRec.total_payables) === 65500 && closingPayables.length === 1,
    'closing payables frozen (PUR-0003 ₹65,500)', { total: closingRec.total_payables, rows: closingPayables })
  // In stock at close: Narzo 70 + Nord CE4 (unsold 2025-26 acquisitions)
  // + Vivo T2 (returned by the cancelled sale).
  ok(Number(closingRec.closing_inventory_count) === 3 && closingInventory.length === 3,
    'closing inventory frozen (3 canonical devices)', { count: closingRec.closing_inventory_count, rows: closingInventory })

  // ══ 6. The REAL year transition: open FY 2026–27 ══════════════════════════
  console.log('── 6. Open FY 2026–27 (real transition) ──')
  const fy2627 = closeResult.next_financial_year_id
  const nextStatusBefore = (await sql`SELECT status FROM public.financial_years WHERE id = ${fy2627}`)[0].status
  ok(nextStatusBefore === 'upcoming', 'close prepared FY 2026–27 strictly as UPCOMING', nextStatusBefore)
  const openResult = await api<{ status: string; already_open: boolean }>('POST', `/api/financial-years/${fy2627}/open`)
  ok(openResult?.status === 'open' && openResult?.already_open === false, 'open_financial_year transition applied', openResult)
  const openingBalances = await sql`
    SELECT t.bank_account_id, t.type, t.amount FROM public.account_transactions t
     WHERE t.financial_year_id = ${fy2627} AND t.reference_type = 'opening_balance'`
  ok(openingBalances.length === 2, 'opening balances derived from the closing record (2 accounts)', openingBalances)
  const storePointer = (await sql`SELECT active_financial_year_id FROM public.store`)[0]
  ok(storePointer.active_financial_year_id === fy2627, 'store default pointer switched to FY 2026–27')

  // ══ 7. FY 2026–27 activity (REAL API flows, cross-year fixtures) ══════════
  console.log('── 7. FY 2026–27 activity ──')

  // MANDATORY (§12.6): partial collection of the previous-year invoice.
  await api('POST', `/api/sales/${sal4.sale_id}/payments`, {
    amount: 15000, date: '2026-06-15', bank_account_id: hdfc, payment_mode_id: upi,
  })
  const sal4Now = (await sql`SELECT paid, due, financial_year_id, date, bill_number FROM public.sales WHERE id = ${sal4.sale_id}`)[0]
  ok(Number(sal4Now.due) === 17999 && day(sal4Now.date) === '2026-01-25', 'old invoice partially collected — number/date/FY intact, live due reduced', { ...sal4Now, date: day(sal4Now.date) })
  const sal4Payments = await sql`SELECT amount, date, financial_year_id FROM public.payments_in WHERE sale_id = ${sal4.sale_id}`
  ok(sal4Payments.length === 1 && sal4Payments[0].financial_year_id === fy2627 && day(sal4Payments[0].date) === '2026-06-15',
    'the collection is recorded in FY 2026–27 (payment-date attribution)', sal4Payments.map((p) => ({ ...p, date: day(p.date) })))
  const frozenReceivable = closingReceivables.find((r) => r.bill_number === sal4Now.bill_number)
  ok(frozenReceivable !== undefined && Number(frozenReceivable.amount) === 32999, 'the closed year receivable snapshot is NOT rewritten', frozenReceivable)

  // MANDATORY (§12.6): full collection of the other previous-year invoice.
  await api('POST', `/api/sales/${sal5.sale_id}/payments`, {
    amount: 24900, date: '2026-07-20', bank_account_id: hdfc, payment_mode_id: upi,
  })
  const sal5Now = (await sql`SELECT paid, due FROM public.sales WHERE id = ${sal5.sale_id}`)[0]
  ok(Number(sal5Now.due) === 0 && Number(sal5Now.paid) === 44900, 'old invoice fully collected in the new year', sal5Now)

  // Cross-year supplier payment against PUR-0003 (the FY 2025–26 bill).
  await api('POST', `/api/purchases/${pur3.purchase_id}/payments`, {
    amount: 30000, date: '2026-08-10', bank_account_id: hdfc, payment_mode_id: neft,
  })
  const pur3Now = (await sql`SELECT paid, due FROM public.purchases WHERE id = ${pur3.purchase_id}`)[0]
  ok(Number(pur3Now.due) === 35500, 'old supplier bill partially paid in the new year', pur3Now)

  // A manual device enters stock in the OPEN year (the Inventory page path —
  // POST /api/inventory always targets the open year).
  const manualDevice = await api<{ item: { id: string } }>('POST', '/api/inventory', {
    brand: 'Samsung', model: 'Galaxy M14', imei: '356789010123480',
    ram_rom: '4/128', color: 'Silver', purchase_price: 9000, base_selling_price: 11999,
  })
  const manualDeviceId = manualDevice.item.id

  // PUR (Type A): document the manual device's acquisition from a supplier
  // (the 0020 existing-device line — no duplicate inventory row).
  const purA = await api<{ purchase_id: string }>('POST', '/api/purchases', {
    financial_year_id: fy2627, party_id: party('Galaxy Traders'), date: '2026-10-02',
    bank_account_id: hdfc, payment_mode_id: null, paid: 0,
    items: [{ inventory_item_id: manualDeviceId, purchase_price: 8500 }],
  })
  const manualCount = (await sql`SELECT count(*)::int AS n FROM public.inventory_items WHERE imei = '356789010123480'`)[0].n
  ok(manualCount === 1 && Boolean(purA?.purchase_id), 'Type-A linkage documented the device without duplicating it', { manualCount, purA })

  // New stock purchase of the current year.
  await api('POST', '/api/purchases', {
    financial_year_id: fy2627, party_id: party('MobileHub Distributors'), date: '2026-05-05',
    bank_account_id: hdfc, payment_mode_id: upi, paid: 40000,
    items: [
      { brand: 'Samsung', model: 'Galaxy S23 FE', imei: '356789010123481', ram_rom: '8/256', color: 'Mint',  purchase_price: 32000, base_selling_price: 39999 },
      { brand: 'Motorola', model: 'Edge 50',      imei: '356789010123482', ram_rom: '8/256', color: 'Black', purchase_price: 18500, base_selling_price: 22999 },
    ],
  })

  // The canonical CROSS-YEAR device sale: Vivo T2 was acquired in FY
  // 2025–26, returned to stock via the cancellation, and is sold in FY
  // 2026–27 — ONE device row, acquisition year preserved.
  const t2Id = await invByImei('356789010123458')
  await api('POST', '/api/sales', {
    financial_year_id: fy2627, party_id: party('Priya Verma'), date: '2026-06-28',
    discount: 0, paid: 18499, bank_account_id: hdfc, payment_mode_id: upi,
    items: [{ inventory_item_id: t2Id, sold_price: 18499 }],
    trade_ins: [],
  })
  const t2Row = (await sql`SELECT status, financial_year_id FROM public.inventory_items WHERE id = ${t2Id}`)[0]
  ok(t2Row.status === 'sold' && t2Row.financial_year_id === fy2526, 'cross-year device sold — acquisition year preserved on the ONE row', t2Row)

  // A partially paid current-year sale.
  await api('POST', '/api/sales', {
    financial_year_id: fy2627, party_id: party('Rahul Sharma'), date: '2026-08-14',
    discount: 0, paid: 25000, bank_account_id: hdfc, payment_mode_id: upi,
    items: [{ inventory_item_id: await invByImei('356789010123481'), sold_price: 39999 }],
    trade_ins: [],
  })
  // A current-year sale WITH a trade-in (device left in stock).
  await api('POST', '/api/sales', {
    financial_year_id: fy2627, party_id: party('Aman Khan'), date: '2026-09-30',
    discount: 0, paid: 14999, bank_account_id: hdfc, payment_mode_id: upi,
    items: [{ inventory_item_id: await invByImei('356789010123482'), sold_price: 22999 }],
    trade_ins: [{ brand: 'Apple', model: 'iPhone 11', imei: '356789010123483', ram_rom: '4/64', color: 'Black', credit_value: 8000, mrp: 49900 }],
  })
  // An OPEN proforma of the CURRENT year, quoting an old-stock device
  // (Nord CE4, acquired in FY 2025–26) — cross-year quotation.
  await api('POST', '/api/proformas', {
    financial_year_id: fy2627, party_id: party('Neha Gupta'), date: '2026-09-05', discount: 0,
    items: [{ inventory_item_id: await invByImei('356789010123460'), rate: 17499 }],
    trade_ins: [],
  })

  // ══ 8. FY 2027–28 — strictly UPCOMING ════════════════════════════════════
  console.log('── 8. FY 2027–28 upcoming ──')
  await api('POST', '/api/financial-years', { start_date: '2027-04-01', end_date: '2028-03-31' })
  const fy2728 = (await sql`SELECT status FROM public.financial_years WHERE start_date = '2027-04-01'`)[0]
  ok(fy2728.status === 'upcoming', 'FY 2027–28 is UPCOMING — never opened early', fy2728)

  // ══ 9. Final verification battery ═════════════════════════════════════════
  console.log('── 9. Final verification ──')
  const fys = await sql`SELECT start_date, status FROM public.financial_years ORDER BY start_date`
  ok(fys.length === 3
    && day(fys[0].start_date) === '2025-04-01' && fys[0].status === 'closed'
    && day(fys[1].start_date) === '2026-04-01' && fys[1].status === 'open'
    && day(fys[2].start_date) === '2027-04-01' && fys[2].status === 'upcoming',
    'baseline FY state: 2025–26 CLOSED / 2026–27 OPEN / 2027–28 UPCOMING', fys.map((f) => ({ ...f, start_date: day(f.start_date) })))
  const openCount = (await sql`SELECT count(*)::int AS n FROM public.financial_years WHERE status = 'open'`)[0].n
  ok(openCount === 1, 'exactly one open financial year')

  // Sales/purchases arithmetic + payment reconciliation everywhere.
  const badSales = await sql`
    SELECT count(*)::int AS n FROM public.sales s
     WHERE s.paid <> (SELECT coalesce(sum(pi.amount),0) FROM public.payments_in pi WHERE pi.sale_id = s.id)
        OR s.paid + s.due <> s.final_total`
  ok(badSales[0].n === 0, 'every sale: paid = Σ payments and paid + due = final_total', badSales[0].n)
  const badPurchases = await sql`
    SELECT count(*)::int AS n FROM public.purchases p
     WHERE p.paid + p.due <> p.total
        OR (p.bill_number NOT LIKE 'PUR-TRD-%'
            AND p.status = 'active'
            AND p.paid <> (SELECT coalesce(sum(po.amount),0) FROM public.payments_out po WHERE po.purchase_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM public.purchase_items pi JOIN public.purchase_items pi2 ON pi2.inventory_item_id = pi.inventory_item_id
                             JOIN public.purchases p2 ON p2.id = pi2.purchase_id
                            WHERE pi.purchase_id = p.id AND p2.bill_number LIKE 'PUR-TRD-%' AND p2.status = 'cancelled'))`
  ok(badPurchases[0].n === 0, 'every purchase: arithmetic + payment trail (barter/recovery exempt by design)', badPurchases[0].n)

  // Ledger pairing: every payment row has exactly one ledger effect.
  const unpairedIn = await sql`
    SELECT count(*)::int AS n FROM public.payments_in pi
     WHERE (SELECT count(*) FROM public.account_transactions t WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id) <> 1
       AND NOT EXISTS (SELECT 1 FROM public.account_transactions t JOIN public.sales s ON s.id = pi.sale_id
                        WHERE t.reference_type = 'sale' AND t.reference_id = s.id AND t.type = 'credit'
                          AND t.amount = pi.amount AND t.date = pi.date AND t.bank_account_id = pi.bank_account_id)`
  ok(unpairedIn[0].n === 0, 'every payment-in is ledger-backed exactly once', unpairedIn[0].n)
  const unpairedOut = await sql`
    SELECT count(*)::int AS n FROM public.payments_out po
     WHERE (SELECT count(*) FROM public.account_transactions t WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id) <> 1
       AND NOT EXISTS (SELECT 1 FROM public.account_transactions t JOIN public.purchases p ON p.id = po.purchase_id
                        WHERE t.reference_type = 'purchase' AND t.reference_id = p.id AND t.type = 'debit'
                          AND t.amount = po.amount AND t.date = po.date AND t.bank_account_id = po.bank_account_id)`
  ok(unpairedOut[0].n === 0, 'every payment-out is ledger-backed exactly once', unpairedOut[0].n)

  // Payments carry the FY of their own dates (attribution rule).
  const misattributed = await sql`
    SELECT count(*)::int AS n FROM public.payments_in pi
     WHERE pi.financial_year_id <> (SELECT fy.id FROM public.financial_years fy WHERE pi.date BETWEEN fy.start_date AND fy.end_date)`
  ok(misattributed[0].n === 0, 'payment FY = the year of the payment date', misattributed[0].n)

  // Canonical inventory: global in-stock IMEI uniqueness holds.
  const dupImeis = await sql`
    SELECT count(*)::int AS n FROM (SELECT imei FROM public.inventory_items WHERE status = 'in_stock' GROUP BY imei HAVING count(*) > 1) d`
  ok(dupImeis[0].n === 0, 'no duplicate in-stock IMEI (canonical devices)', dupImeis[0].n)

  // The old invoice stays collectable: visible in the cross-FY outstanding.
  const outstandingOld = await sql`
    SELECT count(*)::int AS n FROM public.sales WHERE id = ${sal4.sale_id} AND status = 'active' AND due > 0`
  ok(outstandingOld[0].n === 1, 'the partially collected old invoice remains outstanding + collectable')

  // Open proformas exist in both years (review warnings, never converted).
  const openProformas = await sql`SELECT count(*)::int AS n FROM public.proforma_invoices WHERE status = 'active'`
  ok(openProformas[0].n === 2, 'two open proformas (one per closed/open year)')

  // Row-count manifest (the baseline shape).
  const counts = await sql`
    SELECT
      (SELECT count(*)::int FROM public.sales) AS sales,
      (SELECT count(*)::int FROM public.purchases) AS purchases,
      (SELECT count(*)::int FROM public.purchase_items) AS purchase_items,
      (SELECT count(*)::int FROM public.sale_items) AS sale_items,
      (SELECT count(*)::int FROM public.payments_in) AS payments_in,
      (SELECT count(*)::int FROM public.payments_out) AS payments_out,
      (SELECT count(*)::int FROM public.account_transactions) AS ledger,
      (SELECT count(*)::int FROM public.inventory_items) AS devices,
      (SELECT count(*)::int FROM public.inventory_items WHERE status = 'in_stock') AS in_stock,
      (SELECT count(*)::int FROM public.trade_ins) AS trade_ins,
      (SELECT count(*)::int FROM public.proforma_invoices) AS proformas,
      (SELECT count(*)::int FROM public.parties) AS parties,
      (SELECT count(*)::int FROM public.financial_year_closings) AS closings`
  console.log('  baseline manifest:', JSON.stringify(counts[0]))

  // Never fabricate: the closing record is authoritative for FY 2025–26.
  ok(Number(closingRec.synthesized) === 0, 'the FY 2025–26 closing record is a REAL close (not synthesized)')

  // Remove the planted session rows (the baseline carries no live sessions).
  await cleanupSession()
  sessionDigest = ''

  console.log(failures === 0
    ? `\nSEED OK — deterministic baseline established (${failures} failures).`
    : `\nSEED FAILED (${failures} failures)`)
  await sql.end()
  if (failures !== 0) process.exit(1)
}

main().catch(async (e) => {
  console.error('SEED ABORTED:', e instanceof Error ? e.message : e)
  await cleanupSession()
  try {
    await sql.end()
  } catch {}
  process.exit(1)
})
