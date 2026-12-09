// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — reports domain contracts (shared core).
 *
 * The canonical wire surface of the Excel export family — the ONE
 * declarative catalogue of every report the Analytics tabs offer, the
 * export endpoint identity + path builder (GET /api/reports/{report}/export
 * — the Go API renders the workbook server-side; there is no per-report
 * exporter and no rendering code in any application target), the export
 * request/input wire shapes, the export-period vocabulary (the export
 * dialog's validated, FY-clamped, inclusive period model) and the pure
 * filename derivations.
 *
 * Exactly five reports exist, one per Analytics tab (Inventory offers
 * two scopes through the same shared dialog):
 *
 *   Overview  → Business Summary
 *   Sales     → Sales Register (register + item detail)
 *   Money     → Money Register (the account-ledger movements)
 *   Inventory → Current Inventory Snapshot  |  Inventory Acquisitions
 *   Purchase  → Purchase Register (register + item detail)
 *
 * Reports are actions inside their Analytics tab — there is no separate
 * Reports destination, no master workbook and no overlapping catalogue.
 * A catalogue entry is pure metadata: identity, naming and date
 * semantics; the VALIDATED period selected in the export dialog drives
 * the server's dataset, workbook metadata and filename (implementation
 * spec §6–§7, §10.2).
 *
 * The export-period model resolves every preset against the SELECTED
 * financial year using the workspace's established intersection
 * convention, so the export can only ever cover business dates whose
 * data the shared fold actually holds. Boundaries are INCLUSIVE on both
 * ends (from ≤ date ≤ to); an empty window (from > to) is representable
 * — the dialog explains it and disables the export. The presets are the
 * report family's OWN vocabulary (This Month / Last Month / Financial
 * Year / Custom) — deliberately distinct from the Analytics workspace's
 * tab-period presets, so the two models never share a URL parameter.
 *
 * The wire surface moved here from web/src/features/reports/
 * {catalogue,export,exportPeriod}.ts (unified application milestone 2,
 * batch 5c); the web modules keep only the re-exports for path
 * stability and the browser download binding (apiDownload +
 * triggerDownload). The analytics domain owns the period-request
 * vocabulary that FEEDS the export dialog; this module owns the report
 * identity, the export request and the resolved export period.
 */

import { dateOnly, monthEnd } from '../analytics/contracts'
import type { AnalyticsPeriod, DateRange } from '../analytics/contracts'
import type { FinancialYear } from '../financial-year/contracts'

// ── The report catalogue ─────────────────────────────────────────────────────

/** The six report identities (five surfaces; Inventory has two scopes). */
export type ReportId =
  | 'business-summary'
  | 'sales-register'
  | 'money-register'
  | 'inventory-snapshot'
  | 'inventory-acquisitions'
  | 'purchase-register'

/** How a report is dated (drives the export dialog and the masthead). */
export type ReportDateKind = 'period' | 'as-of'

export interface ReportInfo {
  id: ReportId
  /** The human report title (workbook heading + export dialog subject). */
  title: string
  /** The export dialog's title, e.g. "Export Sales Register". */
  dialogTitle: string
  /** The filename fragment, e.g. "Sales_Register". */
  filenameSlug: string
  /** One-line explanation shown in the export dialog. */
  description: string
  dateKind: ReportDateKind
}

/** The complete catalogue — one entry per report identity. */
export const REPORTS: ReadonlyArray<ReportInfo> = [
  {
    id: 'business-summary',
    title: 'Business Summary',
    dialogTitle: 'Export Business Summary',
    filenameSlug: 'Business_Summary',
    description: 'Period activity (sales, purchases, payments) beside current outstanding balances and the current inventory position.',
    dateKind: 'period',
  },
  {
    id: 'sales-register',
    title: 'Sales Register',
    dialogTitle: 'Export Sales Register',
    filenameSlug: 'Sales_Register',
    description: 'Every qualifying sales invoice in the period, with a Sale Items worksheet for the individual devices sold.',
    dateKind: 'period',
  },
  {
    id: 'money-register',
    title: 'Money Register',
    dialogTitle: 'Export Money Register',
    filenameSlug: 'Money_Register',
    description: 'The actual account movements in the period — payments, reversals and classified transfers — from the authoritative ledger.',
    dateKind: 'period',
  },
  {
    id: 'inventory-snapshot',
    title: 'Current Inventory Snapshot',
    dialogTitle: 'Export Current Inventory Snapshot',
    filenameSlug: 'Inventory_Snapshot',
    description: 'The current state of every inventory record in this financial year, with an explicit As of date.',
    dateKind: 'as-of',
  },
  {
    id: 'inventory-acquisitions',
    title: 'Inventory Acquisitions',
    dialogTitle: 'Export Inventory Acquisitions',
    filenameSlug: 'Inventory_Acquisitions',
    description: 'The individual inventory acquisitions recorded during the selected period, with each device\u2019s current status.',
    dateKind: 'period',
  },
  {
    id: 'purchase-register',
    title: 'Purchase Register',
    dialogTitle: 'Export Purchase Register',
    filenameSlug: 'Purchase_Register',
    description: 'Every qualifying supplier purchase bill in the period, with a Purchase Items worksheet for the acquired devices.',
    dateKind: 'period',
  },
]

const BY_ID = new Map<ReportId, ReportInfo>(REPORTS.map((r) => [r.id, r]))

/** Catalogue lookup by report id. */
export function reportInfo(id: ReportId): ReportInfo {
  const info = BY_ID.get(id)
  if (!info) throw new Error(`Unknown report: ${id}`)
  return info
}

// ── The export-period vocabulary ────────────────────────────────────────────

/** The export dialog's four period presets. */
export type ExportPreset = 'this-month' | 'last-month' | 'financial-year' | 'custom'

/** The selectable presets, in dialog order. */
export const EXPORT_PRESETS: ReadonlyArray<{ value: ExportPreset; label: string }> = [
  { value: 'this-month', label: 'This Month' },
  { value: 'last-month', label: 'Last Month' },
  { value: 'financial-year', label: 'Financial Year' },
  { value: 'custom', label: 'Custom Period' },
]

/** Intersection bounds: never outside the selected financial year. */
function lowerBound(value: string, fyStart: string): string {
  return value > fyStart ? value : fyStart
}

function upperBound(value: string, fyEnd: string): string {
  return value < fyEnd ? value : fyEnd
}

/** The previous calendar month of `today` (YYYY-MM-DD), as a range. */
function lastMonthBounds(today: string): DateRange {
  let y = Number(today.slice(0, 4))
  let m = Number(today.slice(5, 7)) - 1
  if (m < 1) {
    m = 12
    y -= 1
  }
  const mm = String(m).padStart(2, '0')
  return { from: `${y}-${mm}-01`, to: monthEnd(`${y}-${mm}-15`) }
}

/**
 * Resolves a preset (+ custom bounds) into the authoritative, FY-clamped,
 * inclusive export range. An empty window (from > to) is representable —
 * the dialog explains it and disables the export. Without a selected
 * financial year the wide fallback bounds (1900-01-01 → 2999-12-31) keep
 * the resolution total, exactly like the source.
 */
export function resolveExportPeriod(
  preset: ExportPreset,
  fy: Pick<FinancialYear, 'start_date' | 'end_date'> | null,
  custom: Partial<DateRange>,
  today: string,
): DateRange {
  const fyStart = dateOnly(fy?.start_date) || '1900-01-01'
  const fyEnd = dateOnly(fy?.end_date) || '2999-12-31'

  let from = fyStart
  let to = fyEnd
  if (preset === 'this-month') {
    from = lowerBound(`${today.slice(0, 7)}-01`, fyStart)
    to = upperBound(monthEnd(today), fyEnd)
  } else if (preset === 'last-month') {
    const lm = lastMonthBounds(today)
    from = lowerBound(lm.from, fyStart)
    to = upperBound(lm.to, fyEnd)
  } else if (preset === 'custom') {
    const cFrom = dateOnly(custom.from) || fyStart
    const cTo = dateOnly(custom.to) || fyEnd
    // Auto-order the pair — an inverted range is never useful.
    const [lo, hi] = cFrom <= cTo ? [cFrom, cTo] : [cTo, cFrom]
    from = lowerBound(lo, fyStart)
    to = upperBound(hi, fyEnd)
  }
  return { from, to }
}

/**
 * The dialog's initial state from the current Analytics period — the
 * dialog opens on EXACTLY the period the workspace is showing (never a
 * silently different range). The workspace's quarter preset opens as a
 * custom export (the export family has no quarter preset) seeded with
 * the resolved bounds.
 */
export function initialExportState(
  workspace: AnalyticsPeriod,
): { preset: ExportPreset; custom: DateRange } {
  if (workspace.preset === 'fy') {
    return { preset: 'financial-year', custom: { from: workspace.from, to: workspace.to } }
  }
  if (workspace.preset === 'month') {
    return { preset: 'this-month', custom: { from: workspace.from, to: workspace.to } }
  }
  return { preset: 'custom', custom: { from: workspace.from, to: workspace.to } }
}

/** TRUE when the resolved window contains no possible business dates. */
export function isEmptyExportRange(range: DateRange): boolean {
  return range.from > range.to
}

// ── The export endpoint identity + the request wire shapes ───────────────────

/** GET — the reports API root (the /api/reports family). */
export const REPORTS_PATH = '/api/reports'

/**
 * The export request input — everything the server's dataset and the
 * fallback filename derive from. The VALIDATED period drives the
 * workbook's dataset, its displayed period and its filename.
 */
export interface ReportExportInput {
  /** The selected financial year (REQUIRED query param). */
  fyId: string
  /** The validated export preset selected in the dialog. */
  preset: ExportPreset
  /** The validated, inclusive custom bounds (present for the custom preset). */
  from?: string
  to?: string
  /** The selected FY's own bounds — the fallback filename's FY fragment. */
  fy?: { start_date: string; end_date: string } | null
}

/**
 * Build one report's export request URL — the ONE canonical
 * query-string construction. Parameter order is part of the contract:
 * fy (ALWAYS present), preset (ALWAYS present), then from/to — set only
 * for the custom preset, each only when present.
 */
export function reportExportPath(id: ReportId, input: ReportExportInput): string {
  const params = new URLSearchParams({ fy: input.fyId, preset: input.preset })
  if (input.preset === 'custom') {
    if (input.from) params.set('from', input.from)
    if (input.to) params.set('to', input.to)
  }
  return `${REPORTS_PATH}/${id}/export?${params.toString()}`
}

// ── Pure filename derivations ───────────────────────────────────────────────

/** Sanitizes a label for filenames (spec §9: meaningful and safe). */
export function slug(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/**
 * The financial-year fragment of a filename: "FY2026-2027" from the FY's
 * own start/end years.
 */
export function fyFilenameFragment(fy: { start_date: string; end_date: string } | null | undefined): string {
  const start = (fy?.start_date ?? '').slice(0, 4)
  const end = (fy?.end_date ?? '').slice(0, 4)
  return `FY${start}-${end}`
}

/**
 * The fallback report filename when the server does not provide one:
 * the report name and the financial year — e.g.
 * "Sales_Register_FY2026-2027.xlsx". Snapshot reports carry the As of
 * date instead — "…_Inventory_Snapshot_2026-10-09.xlsx".
 */
export function reportFallbackFilename(input: ReportExportInput, id: ReportId, asOf?: string): string {
  const info = reportInfo(id)
  const when =
    info.dateKind === 'as-of'
      ? (asOf ?? new Date().toISOString().slice(0, 10)).slice(0, 10)
      : fyFilenameFragment(input.fy)
  return `${info.filenameSlug}_${when}.xlsx`
}
