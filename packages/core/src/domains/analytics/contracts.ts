// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — analytics domain contracts (shared core).
 *
 * The canonical wire types, endpoint identities, path builders, period
 * vocabulary and request-identity model of the Analytics workspace — the
 * five tab datasets (`GET /api/analytics/{overview|sales|money|inventory|
 * purchase}`), the three fixed detail registers (`GET /api/analytics/{sales|
 * money|inventory}/register`) and the interactive purchase register
 * (`GET /api/analytics/purchase/register`). Every response carries the
 * backend's authoritative context (the resolved-FY echo, the resolved
 * period, the business date, read-only mode) and presentation-ready
 * financial data: every application target renders, it never computes
 * financial figures.
 *
 * THE REQUEST-IDENTITY CONTRACT (the architecture rule this module owns):
 * query keys represent REQUEST INTENT — which surface (tab / register) +
 * which period REQUEST the client made — NEVER backend-resolved metadata:
 *   - 'fy' | 'month' | 'quarter' are backend-resolved presets: the actual
 *     HTTP request carries ONLY the preset (the Go resolver derives the
 *     window from the business date + the selected FY). Client-resolved
 *     from/to bounds are PRESENTATION metadata — they must never enter the
 *     request identity, otherwise the FY echo's arrival (which populates
 *     the client bounds) would mint a second cache identity for the SAME
 *     request and refetch it.
 *   - 'custom' carries the user-selected from/to bounds in the request
 *     itself; the backend clamps them authoritatively (the client-side
 *     clamped display bounds stay presentation-only). The genuine
 *     requested boundaries ARE part of the identity.
 * ONE canonical descriptor (AnalyticsRequest, built by analyticsRequest())
 * drives BOTH the cache key and the request URL, so equivalent requests
 * always share one cache identity — stable across FY-echo updates.
 *
 * The tab identities live under the semantic ['analytics'] root
 * (ANALYTICS_KEY — the canonical invalidation prefix every business
 * mutation refreshes). The period preset model (the UI preset vocabulary,
 * the FY-clamped resolution, the labels and the URL codec) is a PURE
 * derivation over the same vocabulary and lives here so every application
 * target computes identical bounds and labels; the analytics FY label
 * helper deliberately stays in the web feature (its name AND its
 * "FY 2026–2027" convention collide with the financial-year domain's
 * canonical fyLabel already exported from this package).
 *
 * Moved here from web/src/features/analytics/{types,request,period,api}.ts
 * (unified application milestone 2, batch 5b). Web re-exports keep
 * existing consumer paths stable during the staged migration; the web
 * modules keep only the TanStack hooks, the apiFetch bindings and the
 * analytics FY label helper. The Analytics Export action's report-export
 * wire (`GET /api/reports/{id}/export`) belongs to the reports domain —
 * the analytics surface owns only the period-request vocabulary that
 * feeds it.
 */

import { ANALYTICS_KEY } from '../../query/keys'
import type { FYContext } from '../../query/pagination'
import type { FinancialYear } from '../financial-year/contracts'

// ── The period-request vocabulary (the intent-carrying shapes) ───────────────

/** A resolved, FY-clamped inclusive business date range (YYYY-MM-DD). */
export interface DateRange {
  from: string
  to: string
}

/**
 * The shared Analytics filter model (spec: ONE normalized filter/query model
 * reused by Overview, Sales, Money, Inventory and Purchase).
 *
 * `preset` records HOW the range was chosen; `from`/`to` are always the
 * authoritative resolved bounds (already clamped into the selected FY).
 */
export type PeriodPreset = 'fy' | 'month' | 'quarter' | 'custom'

export interface AnalyticsPeriod extends DateRange {
  preset: PeriodPreset
}

// ── The canonical request identity ───────────────────────────────────────────

export interface AnalyticsRequest {
  /** The explicit historical FY id, or null (the backend resolves the open year). */
  fy: string | null
  preset: AnalyticsPeriod['preset']
  /** The requested bounds — non-empty ONLY for the custom preset. */
  from: string
  to: string
}

/**
 * Normalizes a period selection into the canonical request identity. The
 * workspace builds it from the URL filter state (the raw user intent), and
 * every query key and request URL derives from the result — one source of
 * truth, stable across FY-echo updates.
 *
 * Backend-resolved presets (fy / month / quarter) are identified by the FY
 * context + preset ALONE: any client-resolved bounds in the selection are
 * dropped (presentation metadata). The custom preset carries the actual
 * requested bounds — those boundaries are genuinely part of the request.
 */
export function analyticsRequest(
  fy: string | null,
  selection: Pick<AnalyticsPeriod, 'preset'> & Partial<Pick<AnalyticsPeriod, 'from' | 'to'>>,
): AnalyticsRequest {
  if (selection.preset !== 'custom') {
    return { fy, preset: selection.preset, from: '', to: '' }
  }
  return { fy, preset: 'custom', from: selection.from ?? '', to: selection.to ?? '' }
}

// ── The tab vocabulary + the cache key family ────────────────────────────────

/** The five Analytics datasets (one tab endpoint per surface). */
export type AnalyticsTab = 'overview' | 'sales' | 'money' | 'inventory' | 'purchase'

/**
 * Cache identities include EVERY parameter that affects the response: the
 * tab surface, the FY context (null resolves the open year) and the
 * canonical request identity — whose bounds fragment is non-empty ONLY for
 * the custom preset, exactly the rule that decides whether the request URL
 * sends from/to. The root is the canonical ANALYTICS_KEY prefix, the
 * semantic invalidation target for business mutations.
 */
export const analyticsKeys = {
  /** Root prefix — the semantic invalidation target for business mutations. */
  all: ANALYTICS_KEY,
  /** One tab's dataset: FY + the canonical request identity. */
  tab: (tab: AnalyticsTab, request: AnalyticsRequest) =>
    [
      ...ANALYTICS_KEY,
      tab,
      request.fy ?? '',
      { preset: request.preset, from: request.from, to: request.to },
    ] as const,
}

// ── Shared response shapes ───────────────────────────────────────────────────

/** The period echo every analytics response carries (backend-resolved). */
export interface AnalyticsPeriodEcho {
  preset: 'fy' | 'month' | 'quarter' | 'custom'
  from: string
  to: string
}

/** Fields present on every analytics response. The `fy` echo is the backend's
 *  resolved financial year — used by surfaces for the FY label + read-only
 *  mode. */
export interface AnalyticsEnvelope {
  period: AnalyticsPeriodEcho
  today: string
  readOnly: boolean
  /** The backend's resolved-FY echo (open year when no `?fy=`; closed year when
   *  an explicit historical id was sent). */
  fy: FYContext
}

/** One month point of the business trend (money + sales/purchases). */
export interface MonthTrendPoint {
  /** 'YYYY-MM'. */
  month: string
  sales: number
  purchases: number
  paymentsIn: number
  paymentsOut: number
}

export interface TopProductRow {
  key: string
  brand: string
  model: string
  units: number
  revenue: number
}

export interface TopCustomerRow {
  partyId: string
  name: string
  invoiceCount: number
  revenue: number
  due: number
}

export interface AnalyticsPositions {
  receivables: number
  payables: number
  inventoryUnits: number
  inventoryValue: number
}

export interface StockComposition {
  regularUnits: number
  regularValue: number
  tradeInUnits: number
  tradeInValue: number
}

export interface AgeingBucket {
  label: string
  count: number
  amount: number
}

// ── Response types (one per tab endpoint) ────────────────────────────────────

export interface AnalyticsOverviewResponse extends AnalyticsEnvelope {
  positions: AnalyticsPositions
  kpis: {
    sales: number
    purchases: number
    paymentsIn: number
    paymentsOut: number
    receivables: number
    payables: number
    inventoryValue: number
    tradeInValue: number
    invoiceCount: number
    averageInvoiceValue: number
  }
  trend: MonthTrendPoint[]
  topProducts: TopProductRow[]
  topCustomers: TopCustomerRow[]
}

export interface AnalyticsSalesResponse extends AnalyticsEnvelope {
  metrics: {
    totalSales: number
    invoiceCount: number
    averageInvoiceValue: number
    paidSales: number
    outstandingSales: number
    highestSale: number
    tradeInCredit: number
    discount: number
    cancelledCount: number
  }
  trend: MonthTrendPoint[]
  /** Always exactly three, ordered paid / partial / unpaid. */
  states: Array<{ state: 'paid' | 'partial' | 'unpaid'; count: number; value: number }>
  topProducts: TopProductRow[]
  topCustomers: TopCustomerRow[]
  tradeIns: {
    received: number
    value: number
    soldSinceReceipt: number
    stillInStock: number
  }
  composition: StockComposition
}

export interface AnalyticsMoneyResponse extends AnalyticsEnvelope {
  positions: AnalyticsPositions
  /** The date receivable ageing is measured from. */
  ageReference: string
  flows: {
    moneyIn: number
    moneyOut: number
    netMovement: number
    paymentsInCount: number
    paymentsOutCount: number
  }
  trend: MonthTrendPoint[]
  methods: Array<{ label: string; moneyIn: number; moneyOut: number }>
  /** Four buckets. */
  ageing: AgeingBucket[]
  outstandingRows: Array<{
    partyId: string
    name: string
    due: number
    invoiceCount: number
    oldest: string
    ageDays: number
  }>
  outstandingPurchases: Array<{
    key: string
    billNumber: string
    party: string
    due: number
    date: string
    ageDays: number
  }>
  receivables: number
  payables: number
}

export interface AnalyticsInventoryResponse extends AnalyticsEnvelope {
  today: string
  valuation: {
    units: number
    costValue: number
    sellingValue: number
    potentialMargin: number
  }
  composition: StockComposition
  ageing: {
    buckets: AgeingBucket[]
    averageAgeDays: number
    oldestAgeDays: number
    aged90Plus: { count: number; value: number }
    tradeInAged60Plus: { count: number; value: number }
  }
  brands: Array<{ brand: string; count: number; costValue: number; sellingValue: number }>
  acquiredInPeriod: number
  acquiredCost: number
}

export interface AnalyticsPurchaseResponse extends AnalyticsEnvelope {
  metrics: {
    totalPurchases: number
    billCount: number
    averageBillValue: number
    paidPurchases: number
    outstandingPurchases: number
    virtualBillCount: number
  }
  /** Label points ('Apr 2026' monthly / '12 Oct 2026' daily). */
  trend: Array<{ label: string; value: number }>
}

// ── The canonical paginated register contracts (REARCH-3) ────────────────────
//
// ONE register contract per analytics surface: bounded keyset pages in the
// established {items, page, fy, period} envelope; summary metrics and
// detailed records are separate read concerns — the register loads
// independently of the tab summary and never blocks it.

/** The paginated-register page descriptor (the lists' envelope). */
export interface RegisterPage {
  next_cursor: string | null
  has_more: boolean
}

/** The register envelope every register endpoint returns. */
export interface RegisterEnvelope<T> {
  fy: FYContext
  period: AnalyticsPeriodEcho
  items: T[]
  page: RegisterPage
}

/** One sales-register row (active invoices of the period). */
export interface SalesRegisterItem {
  id: string
  date: string
  billNumber: string
  itemName: string
  customer: string
  items: number
  total: number
  paid: number
  due: number
  state: 'paid' | 'partial' | 'unpaid'
}

/** One money-register row (merged in/out payments of the period). */
export interface MoneyRegisterItem {
  id: string
  date: string
  direction: 'in' | 'out'
  party: string
  document: string
  method: string
  account: string
  amount: number
}

/** One inventory-register row (current in-stock devices). */
export interface InventoryRegisterItem {
  id: string
  brand: string
  model: string
  imei: string
  source: 'purchase' | 'trade_in'
  acquired: string
  ageDays: number
  cost: number
  selling: number
}

/** One purchase-register row (real bills of the period). */
export interface PurchaseRegisterItem {
  id: string
  date: string
  billNumber: string
  supplier: string
  itemName: string
  total: number
  paid: number
  balance: number
  state: 'paid' | 'partial' | 'unpaid'
}

/** The purchase register's interactive working-set params (server-side). */
export interface PurchaseRegisterControls {
  search: string
  supplier: string
  status: '' | 'paid' | 'partial' | 'unpaid'
  sort: 'newest' | 'oldest' | 'amount-high' | 'amount-low' | 'balance-high'
}

export const DEFAULT_PURCHASE_CONTROLS: PurchaseRegisterControls = {
  search: '',
  supplier: '',
  status: '',
  sort: 'newest',
}

/** The purchase register's facet + working-set totals response extras. */
export interface PurchaseRegisterExtras {
  facets: { suppliers: string[] }
  totals: { count: number; total: number; paid: number; balance: number }
}

// ── Endpoint identities + path builders ──────────────────────────────────────

/** GET — the analytics API root; the five tab datasets hang off it. */
export const ANALYTICS_PATH = '/api/analytics'

/** The page size of the bounded, keyset-paginated analytics registers. */
export const REGISTER_PAGE_SIZE = 25

/**
 * Build one tab's dataset request URL — the ONE canonical query-string
 * construction, built from the SAME canonical descriptor as the cache key.
 * Parameter order is part of the contract: period (the requested preset —
 * ALWAYS present), fy (the explicit historical FY id, omitted for normal
 * operation — the backend resolves the open year when absent), from/to
 * (ONLY for the custom preset, in that order — the descriptor carries the
 * bounds only for custom, so the URL construction needs no second rule).
 */
export function analyticsTabPath(tab: AnalyticsTab, request: AnalyticsRequest): string {
  const params = new URLSearchParams({ period: request.preset })
  if (request.fy) params.set('fy', request.fy)
  if (request.preset === 'custom') {
    params.set('from', request.from)
    params.set('to', request.to)
  }
  return `${ANALYTICS_PATH}/${tab}?${params.toString()}`
}

/**
 * Build one fixed register's request URL (sales / money / inventory). The
 * dataset parameters repeat the tab summary's construction (period, fy,
 * custom bounds), then cursor (the keyset cursor, omitted on the first
 * page — carried through URLSearchParams exactly like every other
 * parameter, the encoding the backend's query parser reads identically),
 * then limit (always the canonical register page size).
 */
export function analyticsRegisterPath(
  tab: 'sales' | 'money' | 'inventory',
  request: AnalyticsRequest,
  cursor = '',
): string {
  const params = new URLSearchParams({ period: request.preset })
  if (request.fy) params.set('fy', request.fy)
  if (request.preset === 'custom') {
    params.set('from', request.from)
    params.set('to', request.to)
  }
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(REGISTER_PAGE_SIZE))
  return `${ANALYTICS_PATH}/${tab}/register?${params.toString()}`
}

/**
 * Build the purchase register's request URL — the interactive working-set
 * read (search / supplier / status / sort evaluated server-side; the
 * response carries the facet list and the filtered working-set totals).
 * Parameter order is part of the contract: the dataset parameters (period,
 * fy, custom bounds), then the working-set filters in the source's order
 * (search — trimmed, omitted when empty; supplier — omitted when empty;
 * status — omitted at ''; sort — omitted at the default 'newest'), then
 * cursor, then limit.
 */
export function analyticsPurchaseRegisterPath(
  request: AnalyticsRequest,
  controls: PurchaseRegisterControls,
  cursor = '',
): string {
  const params = new URLSearchParams({ period: request.preset })
  if (request.fy) params.set('fy', request.fy)
  if (request.preset === 'custom') {
    params.set('from', request.from)
    params.set('to', request.to)
  }
  if (controls.search.trim()) params.set('search', controls.search.trim())
  if (controls.supplier) params.set('supplier', controls.supplier)
  if (controls.status) params.set('status', controls.status)
  if (controls.sort !== 'newest') params.set('sort', controls.sort)
  if (cursor) params.set('cursor', cursor)
  params.set('limit', String(REGISTER_PAGE_SIZE))
  return `${ANALYTICS_PATH}/purchase/register?${params.toString()}`
}

// ── The period preset model (pure derivations) ───────────────────────────────

/**
 * A period is always resolved against the SELECTED financial year and
 * clamped into its bounds, so every surface — and the Excel report built
 * from the same model — computes over exactly the same business date
 * window. The preset is persisted in the URL query (`?period=month`,
 * `?period=custom&from=…&to=…`) so tab navigation and refreshes keep the
 * workspace's filter state.
 */

/** The selectable presets, in UI order. */
export const PERIOD_PRESETS: ReadonlyArray<{ value: PeriodPreset; label: string }> = [
  { value: 'fy', label: 'This Financial Year' },
  { value: 'month', label: 'This Month' },
  { value: 'quarter', label: 'This Quarter' },
  { value: 'custom', label: 'Custom' },
]

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// ── Small date helpers (local, YYYY-MM-DD only — no timezone math) ──────────

/** Today as a local YYYY-MM-DD string. */
export function todayStr(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/** Normalizes any date-ish value to its YYYY-MM-DD part. */
export function dateOnly(value: string | null | undefined): string {
  return (value ?? '').slice(0, 10)
}

function monthStart(d: string): string {
  return `${d.slice(0, 7)}-01`
}

/** Last calendar day (YYYY-MM-DD) of d's month. */
export function monthEnd(d: string): string {
  const [y, m] = [Number(d.slice(0, 4)), Number(d.slice(5, 7))]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${d.slice(0, 7)}-${String(last).padStart(2, '0')}`
}

function quarterBounds(d: string): { from: string; to: string } {
  const y = Number(d.slice(0, 4))
  const m = Number(d.slice(5, 7))
  const q = Math.floor((m - 1) / 3)
  const fromMonth = q * 3 + 1
  const toMonth = fromMonth + 2
  const lastDay = new Date(Date.UTC(y, toMonth, 0)).getUTCDate()
  return {
    from: `${y}-${String(fromMonth).padStart(2, '0')}-01`,
    to: `${y}-${String(toMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  }
}

/** Intersection lower bound: never earlier than the FY start. */
function lowerBound(value: string, fyStart: string): string {
  return value > fyStart ? value : fyStart
}

/** Intersection upper bound: never later than the FY end. */
function upperBound(value: string, fyEnd: string): string {
  return value < fyEnd ? value : fyEnd
}

// ── Resolution ───────────────────────────────────────────────────────────────

/**
 * Resolves a preset into the authoritative FY-clamped period.
 *
 * "This Month" / "This Quarter" / "Custom" are INTERSECTED with the FY
 * window (the app's established convention: every business query is
 * FY-scoped). When the intersection is empty — e.g. a future-dated FY
 * after an early rollover — the period resolves empty (from > to) and
 * analytics surfaces show their empty-period states.
 */
export function resolvePeriod(
  preset: PeriodPreset,
  fy: Pick<FinancialYear, 'start_date' | 'end_date'> | null,
  custom?: Partial<DateRange>,
  today = todayStr(),
): AnalyticsPeriod {
  const fyStart = dateOnly(fy?.start_date)
  const fyEnd = dateOnly(fy?.end_date)
  let from = fyStart
  let to = fyEnd

  if (fy) {
    if (preset === 'month') {
      from = lowerBound(monthStart(today), fyStart)
      to = upperBound(monthEnd(today), fyEnd)
    } else if (preset === 'quarter') {
      const q = quarterBounds(today)
      from = lowerBound(q.from, fyStart)
      to = upperBound(q.to, fyEnd)
    } else if (preset === 'custom') {
      const cFrom = dateOnly(custom?.from) || fyStart
      const cTo = dateOnly(custom?.to) || fyEnd
      from = lowerBound(cFrom, fyStart)
      to = upperBound(cTo, fyEnd)
    }
  }

  // An empty window is representable (from > to) and intentionally kept:
  // metrics fold to zero and surfaces explain the absence of data.
  return { preset, from, to }
}

/** TRUE when the resolved window contains no possible business dates. */
export function isEmptyPeriod(period: AnalyticsPeriod): boolean {
  return period.from > period.to
}

// ── Labels ───────────────────────────────────────────────────────────────────

/** "12 Oct 2026" style label for a single date. */
export function formatDateLabel(d: string): string {
  const [y, m, day] = dateOnly(d).split('-')
  const mi = Number(m) - 1
  if (!y || Number.isNaN(mi) || !day) return dateOnly(d)
  return `${Number(day)} ${MONTHS_SHORT[mi]} ${y}`
}

/** Human label for a period (used by surfaces, reports and the workbook). */
export function periodLabel(period: AnalyticsPeriod): string {
  if (isEmptyPeriod(period)) return 'No matching dates in this financial year'
  if (period.from === period.to) return formatDateLabel(period.from)
  return `${formatDateLabel(period.from)} – ${formatDateLabel(period.to)}`
}

/** Short month label ("Apr 2026") for chart axes and tables. */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-')
  const mi = Number(m) - 1
  if (!y || Number.isNaN(mi)) return month
  return `${MONTHS_SHORT[mi]} ${y}`
}

// ── URL (search param) codec ─────────────────────────────────────────────────

/** The search-param keys the analytics workspace owns. */
export const PERIOD_PARAMS = { preset: 'period', from: 'from', to: 'to' } as const

/**
 * Decodes the period preset (+ custom bounds) from a URL search string.
 * Unknown/absent values fall back to the default preset ('fy').
 */
export function decodePeriodPreset(search: string): { preset: PeriodPreset; from?: string; to?: string } {
  const params = new URLSearchParams(search)
  const raw = params.get(PERIOD_PARAMS.preset)
  const preset: PeriodPreset =
    raw === 'month' || raw === 'quarter' || raw === 'custom' ? raw : 'fy'
  const from = params.get(PERIOD_PARAMS.from) ?? undefined
  const to = params.get(PERIOD_PARAMS.to) ?? undefined
  return preset === 'custom' ? { preset, from, to } : { preset }
}

/** Encodes a period selection into a query string (without leading '?'). */
export function encodePeriod(period: AnalyticsPeriod): string {
  const params = new URLSearchParams()
  if (period.preset !== 'fy') params.set(PERIOD_PARAMS.preset, period.preset)
  if (period.preset === 'custom') {
    params.set(PERIOD_PARAMS.from, period.from)
    params.set(PERIOD_PARAMS.to, period.to)
  }
  const s = params.toString()
  return s ? `?${s}` : ''
}
