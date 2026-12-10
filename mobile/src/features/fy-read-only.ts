// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useFyReadOnly — the mobile FY read-only seam (§ the CreateSheet + editor
 * gating contract).
 *
 * The ONLY frontend creation gate on the web target is the explicit
 * historical financial-year context (web OperationalActions: creation
 * actions disable while the user deliberately browses a closed year; ROLE
 * never gates creation — owner AND user create, the backend remains the
 * enforcement boundary). The mobile application has no historical-FY
 * context yet: it always operates on the open year the backend resolves.
 *
 * SEAM (documented): when the mobile historical-FY context lands (the
 * mobile equivalent of useHistoricalFY), wire it here — every creation
 * surface (the CreateSheet's actions, the sale editor, the add-item form)
 * consumes THIS hook and gains the read-only gate in one place. Until
 * then the hook honestly reports false and the editors gate on the live
 * session only (state === 'READY').
 */
export function useFyReadOnly(): boolean {
  // No historical-FY context exists on mobile this batch — the open year is
  // the only operable scope, so creation is never FY-disabled.
  return false
}
