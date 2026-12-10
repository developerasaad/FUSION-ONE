// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * fy-context — THE single authoritative historical financial-year context of
 * the mobile application (the mobile equivalent of the web target's
 * useHistoricalFY + the `?fy=<closed-id>` URL flag).
 *
 * ARCHITECTURE (the backend-authoritative data architecture, mandate §45):
 * normal application requests carry NO financial-year id — the Go API
 * resolves the single open year itself and echoes the resolved `FYContext`
 * in every FY-scoped response. The ONLY time the client sends `fy` is when
 * the user DELIBERATELY browses a closed historical year, and that intent is
 * an EXPLICIT, app-wide selection — entered from the Financial Year
 * management screen's "Browse history" action (the same entry point the web
 * page exposes) and left through "Return to current FY".
 *
 * PLATFORM DEVIATION (documented, deliberate): the web expresses the intent
 * as a URL search parameter so refreshes, deep links and FY-scoped
 * navigation preserve it structurally. The Expo router has no shared query
 * context — threading a `?fy=` param through every pushed route would make
 * the flag itself the navigation burden — so the mobile selection lives in
 * THIS provider at the application root. The SEMANTICS are identical: an
 * explicit deliberate selection (never a silent global default), a clear
 * persistent banner with the return action on every FY-scoped surface, and
 * the backend re-validates `fy` on every request (it rejects upcoming years,
 * enforces read-only on closed years, resolves the open year when the
 * selection is cleared). The selection resets when the signed-in identity
 * changes (a new user never inherits another user's browsing scope) and
 * when the application restarts (the flag is a browsing intent, not state).
 *
 * This is PRESENTATION/NAVIGATION state only — never authoritative business
 * context. Every FY-scoped surface keeps deriving its label + read-only
 * mode from its own response's resolved-FY echo; the backend is the
 * enforcement boundary on every write.
 */
import { createContext, useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import { useFinancialYears } from '@/features/financial-year/api'
import type { FinancialYear } from '@fusion-one/core'
import { useSession } from '@/platform/session'

export interface HistoricalFYContextValue {
  /** The explicit historical FY id, or null for normal operation (the
   *  backend resolves the open year itself). */
  fy: string | null
  /** TRUE when the user is deliberately browsing a closed historical year. */
  isHistorical: boolean
  /** The browsed year's row (from the FY list — the same backend read the web
   *  banner resolves its label with; null while the list resolves or when
   *  the id is unknown to it). */
  historicalYear: FinancialYear | null
  /** Navigate into historical mode for a closed FY (the Financial Year
   *  screen's Browse history action). */
  enterHistorical: (fyId: string) => void
  /** Leave historical mode — normal operation resumes (the open year the
   *  backend resolves). */
  returnToCurrent: () => void
}

const HistoricalFYContext = createContext<HistoricalFYContextValue | null>(null)

/** The single historical-FY context — must be used under FyContextProvider. */
export function useHistoricalFY(): HistoricalFYContextValue {
  const ctx = useContext(HistoricalFYContext)
  if (!ctx) throw new Error('useHistoricalFY requires <FyContextProvider> above the application.')
  return ctx
}

export function FyContextProvider({ children }: { children: ReactNode }) {
  const { user } = useSession()
  // The signed-in identity the browsing scope is keyed to (null = no user).
  const userId = user?.id ?? null

  // The explicit historical selection — null in normal operation, a closed-
  // fy id while the user deliberately browses history.
  const [historicalFy, setHistoricalFy] = useState<string | null>(null)

  // The browsing scope is user-scoped: an identity change (sign-in as
  // someone else, sign-out) always clears it — the next user must never
  // inherit the previous user's historical context (the session provider
  // clears the FY-list cache in the same transition, so the gated read
  // re-resolves for the new identity). The adjustment happens during RENDER
  // — the React-documented pattern for state that must reset when a watched
  // value changes, with no effect cascade.
  const [lastUserId, setLastUserId] = useState<string | null>(userId)
  if (lastUserId !== userId) {
    setLastUserId(userId)
    setHistoricalFy(null)
  }

  // The FY list loads ONLY while historical mode is active (it resolves the
  // browsed year's row — exactly the web banner's gate): never as part of
  // normal application startup.
  const yearsQuery = useFinancialYears(historicalFy != null)
  const years = yearsQuery.data ?? []
  const historicalYear = useMemo(
    () => (historicalFy != null ? years.find((y) => y.id === historicalFy) ?? null : null),
    [years, historicalFy],
  )

  const value = useMemo<HistoricalFYContextValue>(
    () => ({
      fy: historicalFy,
      isHistorical: historicalFy != null,
      historicalYear,
      enterHistorical: (fyId: string) => setHistoricalFy(fyId),
      returnToCurrent: () => setHistoricalFy(null),
    }),
    [historicalFy, historicalYear],
  )

  return <HistoricalFYContext.Provider value={value}>{children}</HistoricalFYContext.Provider>
}
