// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Report export actions — the ONE user-facing export API (the Analytics
 * tabs' Export action is a thin wrapper over this). The Go API renders the
 * workbook server-side (`GET /api/reports/{report}/export` — binary xlsx
 * with the store-branded filename in Content-Disposition); this module
 * downloads it through the shared authenticated binary transport and
 * delivers it as a browser download.
 *
 * The VALIDATED period selected in the export dialog drives the server's
 * dataset, workbook metadata and filename (implementation spec §10.2).
 */
import { apiDownload } from '@/platform/api/client'
import { reportInfo } from './catalogue'
import type { ReportId } from './catalogue'
import type { ExportPreset } from './exportPeriod'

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

// ── Filenames ────────────────────────────────────────────────────────────────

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
 * "Sales_Register_FY2026-2027.xlsx". Snapshot reports carry the As of date
 * instead — "…_Inventory_Snapshot_2026-10-09.xlsx".
 */
export function reportFallbackFilename(input: ReportExportInput, id: ReportId, asOf?: string): string {
  const info = reportInfo(id)
  const when =
    info.dateKind === 'as-of'
      ? (asOf ?? new Date().toISOString().slice(0, 10)).slice(0, 10)
      : fyFilenameFragment(input.fy)
  return `${info.filenameSlug}_${when}.xlsx`
}

// ── Download ─────────────────────────────────────────────────────────────────

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// ── Exports ──────────────────────────────────────────────────────────────────

/**
 * Exports one report: downloads the server-rendered workbook with the
 * VALIDATED period (which drives the dataset, the workbook's displayed
 * period and the filename) and delivers it as a browser download. Returns
 * the filename the file was saved under.
 */
export async function exportReport(id: ReportId, input: ReportExportInput): Promise<string> {
  const params = new URLSearchParams({ fy: input.fyId, preset: input.preset })
  if (input.preset === 'custom') {
    if (input.from) params.set('from', input.from)
    if (input.to) params.set('to', input.to)
  }
  const { blob, filename } = await apiDownload(`/api/reports/${id}/export?${params.toString()}`)
  const resolved = filename ?? reportFallbackFilename(input, id)
  triggerDownload(blob, resolved)
  return resolved
}
