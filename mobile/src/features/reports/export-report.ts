// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * export-report — the ONE report-export adapter of the mobile
 * application (NATIVE VARIANT).
 *
 * The Go API renders the workbook server-side (`GET /api/reports/{report}/
 * export` — binary xlsx with the store-branded filename in
 * Content-Disposition); this batch's file adapters deliver the
 * downloaded bytes on native: the workbook is written once into the
 * app-private delivery store and saved through the Android Save-As flow
 * with the XLSX MIME type — the system destination-selection interface,
 * the store-branded canonical filename, the exact workbook bytes. The
 * user may alternatively Share it from the preview surface; an Excel
 * workbook is never treated as a PDF.
 *
 * Returns the resolved workbook filename (the surface's completion
 * notice), exactly like the web variant (export-report.web.ts keeps the
 * browser-download implementation for the Expo web target).
 */
import { apiDownload } from '@/platform/api/client'
import {
  reportExportPath,
  reportFallbackFilename,
  type ReportExportInput,
  type ReportId,
} from '@fusion-one/core'

import { saveFileViaSaf, writeDeliveryFile } from '@/features/documents/native-file'

/** True on native — the Save-As transport delivers the workbook. */
export const REPORT_EXPORT_AVAILABLE = true

/** Unused on this variant (the export is real). */
export const REPORT_EXPORT_NEXT_BATCH_NOTE = ''

/** The XLSX workbook MIME type (an Excel file is an Excel file). */
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Export one report: the authenticated workbook download → the Android
 *  Save-As flow (destination selection + the store-branded filename +
 *  the exact bytes; cancellation resolves null — a canceled export
 *  delivered nothing, and the surface states exactly that). */
export async function exportReport(
  id: ReportId,
  input: ReportExportInput,
): Promise<string | null> {
  const { bytes, filename } = await apiDownload(reportExportPath(id, input))
  const resolved = filename ?? reportFallbackFilename(input, id)
  const delivery = await writeDeliveryFile(bytes, resolved)
  const outcome = await saveFileViaSaf(delivery, resolved, XLSX_MIME)
  if (outcome === 'canceled') return null // the user closed the destination picker
  return resolved
}
