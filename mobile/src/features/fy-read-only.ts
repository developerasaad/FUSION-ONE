// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useFyReadOnly — the mobile FY read-only seam (§ the CreateSheet + editor
 * gating contract) — NOW WIRED.
 *
 * The ONLY frontend creation gate on the web target is the explicit
 * historical financial-year context (web OperationalActions: creation
 * actions disable while the user deliberately browses a closed year; ROLE
 * never gates creation — owner AND user create, the backend remains the
 * enforcement boundary). The mobile historical-FY context has landed
 * (features/fy/fy-context.tsx — the Financial Year screen's Browse history
 * action enters it, Return to current FY leaves it), and it flows through
 * THIS hook: every creation surface (the CreateSheet's actions, the sale /
 * purchase / proforma editors, the add-item form) consumes it and gains the
 * read-only gate in one place.
 *
 * AUTHORITY (the backend-authoritative data architecture): the gate mirrors
 * the web exactly — the backend's resolved FYContext echo (which every
 * FY-scoped response carries, closed years arriving readOnly) and its
 * per-request re-validation remain the enforcement boundary; the app NEVER
 * derives read-only mode from the device clock or a client-side date
 * comparison. While the context is active, every FY-scoped surface requests
 * the closed year explicitly and its response's echo (status 'closed',
 * readOnly true) labels it; every write is rejected by the server
 * transactionally regardless of this gate.
 */
import { useHistoricalFY } from '@/features/fy/fy-context'

export function useFyReadOnly(): boolean {
  // The explicit historical selection — the deliberate closed-year browse.
  // Only CLOSED years are selectable (the Financial Year screen offers
  // Browse history on closed rows alone, and the backend rejects any other
  // explicit fy on every request), so a non-null selection is read-only by
  // definition — gated immediately, before the year's row re-resolves, with
  // no flash of enabled creation while the FY list loads. Normal operation
  // keeps the gate open: the backend resolves the single open year itself.
  const { isHistorical } = useHistoricalFY()
  return isHistorical
}
