// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useHistoricalFY — the ONE URL-derived historical financial-year context.
 *
 * Architecture (the backend-authoritative data architecture): normal
 * application requests carry NO financial-year id — Go resolves the single
 * open year itself. The ONLY time the frontend sends `fy` is when the user
 * DELIBERATELY browses a closed historical year, and that intent is expressed
 * as an explicit `?fy=<closed-fy-id>` URL search parameter (never an
 * in-memory global selection).
 *
 * This hook is the single source of that URL context. Normal pages call it to
 * get `fy` (null for normal operation, a closed-fy id for historical). The
 * Financial Year page sets it (via `enterHistorical`); "Return to current FY"
 * clears it (via `returnToCurrent`). FY-scoped navigation preserves it (via
 * `withHistoricalFY`).
 *
 * This is PRESENTATION/NAVIGATION state only — never authoritative business
 * context. The backend re-validates `fy` on every request (it rejects upcoming
 * years, enforces read-only on closed years, resolves the open year when `fy`
 * is absent). The URL flag is user intent, exactly like a search string.
 */
import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router'

export interface HistoricalFY {
  /** The explicit historical FY id from `?fy=`, or null for normal operation. */
  fy: string | null
  /** True when the user is deliberately browsing a closed historical year. */
  isHistorical: boolean
  /** Navigate into historical mode for a closed FY (sets `?fy=<id>`). */
  enterHistorical: (fyId: string) => void
  /** Leave historical mode (removes `?fy=`) — normal operation resumes. */
  returnToCurrent: () => void
}

/** Read the explicit `?fy=` from any URL (for nav helpers outside React). */
export function readHistoricalFY(searchParams: URLSearchParams): string | null {
  return searchParams.get('fy')
}

/** Build a path with the historical `?fy=` preserved (for FY-scoped nav).
 *  Non-FY surfaces (Messages, Alerts, Settings, Profile, Users, global
 *  Inventory) never carry `fy` — call this ONLY for FY-scoped navigation. */
export function withHistoricalFY(path: string, fy: string | null): string {
  if (!fy) return path
  const q = path.indexOf('?')
  const pathname = q >= 0 ? path.slice(0, q) : path
  const existing = q >= 0 ? new URLSearchParams(path.slice(q + 1)) : new URLSearchParams()
  existing.set('fy', fy)
  return `${pathname}?${existing.toString()}`
}

/** The list of FY-scoped route prefixes where `?fy=` is preserved across
 *  navigation. Non-FY surfaces never receive the flag. */
export const FY_SCOPED_PREFIXES = [
  '/sales',
  '/purchases',
  '/proformas',
  '/payments',
  '/accounts',
  '/analytics',
  '/dashboard',
  '/exchange',
  '/parties/ledger',
] as const

/** Is a given pathname FY-scoped (eligible to carry `?fy=`)? */
export function isFYScopedPath(pathname: string): boolean {
  return FY_SCOPED_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'))
}

export function useHistoricalFY(): HistoricalFY {
  const [searchParams, setSearchParams] = useSearchParams()
  const fy = searchParams.get('fy')

  const enterHistorical = useCallback(
    (fyId: string) => {
      const next = new URLSearchParams(searchParams)
      next.set('fy', fyId)
      setSearchParams(next, { replace: false })
    },
    [searchParams, setSearchParams],
  )

  const returnToCurrent = useCallback(() => {
    const next = new URLSearchParams(searchParams)
    next.delete('fy')
    // Keep the URL clean: if no other params remain, drop the `?` entirely.
    setSearchParams(next, { replace: false })
  }, [searchParams, setSearchParams])

  return useMemo<HistoricalFY>(
    () => ({ fy, isHistorical: fy !== null, enterHistorical, returnToCurrent }),
    [fy, enterHistorical, returnToCurrent],
  )
}
