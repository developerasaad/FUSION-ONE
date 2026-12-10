// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * export-report — the ONE report-export adapter of the mobile application
 * (NATIVE VARIANT).
 *
 * The Go API renders the workbook server-side (`GET /api/reports/{report}/
 * export` — binary xlsx with the store-branded filename in
 * Content-Disposition); exporting it needs a platform file adapter to SAVE
 * or SHARE the downloaded bytes (expo-file-system / expo-sharing — a native
 * save/share target). NO new dependency may join this batch, so the native
 * variant of the adapter honestly reports unavailability
 * (REPORT_EXPORT_AVAILABLE === false) and the export surface renders its
 * clearly-labeled next-batch note instead of faking a download. When the
 * native file-adapter batch lands, it replaces exactly this module
 * (export-report.web.ts keeps the same interface — the Expo web target's
 * REAL browser download).
 */
import type { ReportExportInput, ReportId } from '@fusion-one/core'

/** False on native — the export surface renders its next-batch note. */
export const REPORT_EXPORT_AVAILABLE = false

/** The native adapter's clearly-labeled next-batch explanation. */
export const REPORT_EXPORT_NEXT_BATCH_NOTE =
  'Saving or sharing an Excel workbook on this device arrives with the native file-adapter batch. Exports work in the web preview.'

/**
 * Export one report — ALWAYS null on native this batch (never a faked
 * download). The interface matches the web variant exactly.
 */
export async function exportReport(
  id: ReportId,
  input: ReportExportInput,
): Promise<string | null> {
  void id
  void input
  return null
}
