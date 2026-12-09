// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Report export actions (WEB BINDING) — the ONE user-facing export API
 * (the Analytics tabs' Export action is a thin wrapper over this). The
 * Go API renders the workbook server-side (`GET /api/reports/{report}/export`
 * — binary xlsx with the store-branded filename in Content-Disposition);
 * this module downloads it through the shared authenticated binary
 * transport and delivers it as a browser download.
 *
 * The VALIDATED period selected in the export dialog drives the server's
 * dataset, workbook metadata and filename (implementation spec §10.2).
 *
 * Unified application milestone 2, batch 5c: the export request wire —
 * the ReportExportInput shape, the endpoint identity + path builder and
 * the pure filename derivations — lives in @fusion-one/core
 * (domains/reports/contracts.ts) and is re-exported below for path
 * stability; this module keeps only the download + browser-delivery
 * mechanics.
 */
import { apiDownload } from '@/platform/api/client'
import {
  reportExportPath,
  reportFallbackFilename,
  type ReportExportInput,
  type ReportId,
} from '@fusion-one/core'

export type { ReportExportInput }
export { fyFilenameFragment, reportFallbackFilename, slug } from '@fusion-one/core'

// ── Download ────────────────────────────────────────────────────────────────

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
  const { blob, filename } = await apiDownload(reportExportPath(id, input))
  const resolved = filename ?? reportFallbackFilename(input, id)
  triggerDownload(blob, resolved)
  return resolved
}
