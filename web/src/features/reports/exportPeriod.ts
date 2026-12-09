// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The export dialog's validated period model (WEB PATH-STABILITY
 * RE-EXPORT).
 *
 * The canonical export-period vocabulary lives in @fusion-one/core
 * (domains/reports/contracts.ts): the four presets, the FY-clamped
 * inclusive resolution (the workspace's established intersection
 * convention — the export can only ever cover business dates whose data
 * the shared fold actually holds), the dialog's initial state from the
 * current Analytics period, and the empty-window flag. This module
 * re-exports it so existing consumer paths stay stable during the staged
 * migration.
 */

export { EXPORT_PRESETS, initialExportState, isEmptyExportRange, resolveExportPeriod } from '@fusion-one/core'
export type { ExportPreset } from '@fusion-one/core'
