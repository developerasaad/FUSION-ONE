// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useAlerts — the MOBILE binding of the alerts summary read (the header
 * badge's ONLY data source, mirroring web/src/features/alerts/useAlerts.ts
 * — the alerts domain contracts remain web-owned until their extraction
 * batch; the summary wire shape below is that same wire contract).
 *
 *   GET /api/alerts/summary → { count, unreadCount, highestSeverity }
 *
 * The badge renders `count` (the server-prepared number of open alerts)
 * with the 99+ display cap; zero alerts render no badge. Alert state is
 * maintained by the backend at business transitions — the shell only
 * displays the prepared summary, never deriving counts at request time.
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import { ALERTS_KEY } from '@fusion-one/core'

/** The alerts key family (the invalidation prefix target). */
export const alertsKeys = {
  all: ALERTS_KEY,
  summary: [...ALERTS_KEY, 'summary'] as const,
}

/** The badge display cap — above this the badge shows `99+`. */
export const ALERT_BADGE_CAP = 99

/** How urgently a condition deserves attention (server-computed). */
export type AlertSeverity = 'critical' | 'warning' | 'info'

/** GET /api/alerts/summary — the shell badge payload. */
export interface AlertsSummaryResponse {
  count: number
  unreadCount: number
  highestSeverity: AlertSeverity | null
}

export interface UseAlertsSummaryResult {
  count: number
  unreadCount: number
  highestSeverity: AlertSeverity | null
  isLoading: boolean
  isError: boolean
}

/** The shell badge hook: fetches ONLY the summary (never alert rows). */
export function useAlertsSummary(): UseAlertsSummaryResult {
  const query = useQuery({
    queryKey: alertsKeys.summary,
    queryFn: ({ signal }) => apiFetch<AlertsSummaryResponse>('/api/alerts/summary', { signal }),
    staleTime: 30 * 1000,
  })
  return {
    count: query.data?.count ?? 0,
    unreadCount: query.data?.unreadCount ?? 0,
    highestSeverity: query.data?.highestSeverity ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
  }
}

/** Format the badge label: the exact number up to the cap, `99+` above. */
export function alertBadgeLabel(count: number): string {
  if (count <= ALERT_BADGE_CAP) return String(count)
  return `${ALERT_BADGE_CAP}+`
}
