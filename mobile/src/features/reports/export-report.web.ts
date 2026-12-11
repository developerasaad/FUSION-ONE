// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * export-report — the ONE report-export adapter of the mobile application
 * (EXPO WEB VARIANT).
 *
 * On the Expo web verification target the browser IS the platform file
 * adapter: the export downloads the server-rendered workbook through the
 * shared authenticated binary transport (apiDownload) and delivers it as a
 * REAL browser download (the same anchor-click delivery the web target's
 * features/reports/export.ts performs). The native variant
 * (export-report.ts) keeps the same interface with its honest
 * next-batch note — no fake downloads anywhere.
 */
import { apiDownload } from '@/platform/api/client'
import {
  reportExportPath,
  reportFallbackFilename,
  type ReportExportInput,
  type ReportId,
} from '@fusion-one/core'

/** True on the web target — the export action performs a real download. */
export const REPORT_EXPORT_AVAILABLE = true

/** Unused on this variant (the download is real). */
export const REPORT_EXPORT_NEXT_BATCH_NOTE = ''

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

/**
 * Export one report: downloads the server-rendered workbook with the
 * VALIDATED period (which drives the dataset, the workbook's displayed
 * period and the filename) and delivers it as a browser download. Returns
 * the filename the file was saved under.
 */
export async function exportReport(id: ReportId, input: ReportExportInput): Promise<string | null> {
  const { bytes, filename } = await apiDownload(reportExportPath(id, input))
  const resolved = filename ?? reportFallbackFilename(input, id)
  triggerDownload(new Blob([bytes as BlobPart]), resolved)
  return resolved
}
