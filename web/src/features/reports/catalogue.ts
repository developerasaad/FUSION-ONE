// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The report catalogue (WEB PATH-STABILITY RE-EXPORT).
 *
 * The ONE declarative definition of every Excel export the Analytics tabs
 * offer (implementation spec §6–§7) — the report identities, titles,
 * filename slugs, descriptions and date semantics — lives in
 * @fusion-one/core (domains/reports/contracts.ts); this module re-exports
 * it so existing consumer paths stay stable during the staged migration.
 * The Go reports API (server-side excelize workbooks, exported through
 * /api/reports/{report}/export) is driven by those definitions — there is
 * no per-report exporter and no per-report rendering code in the
 * browser.
 */

export { REPORTS, reportInfo } from '@fusion-one/core'
export type { ReportDateKind, ReportId, ReportInfo } from '@fusion-one/core'
