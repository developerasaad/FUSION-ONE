// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useAlerts — the MOBILE binding of the alerts reads + user-state mutations
 * (the mobile mirror of web/src/features/alerts/useAlerts.ts; the alerts
 * domain contracts remain web-owned until their extraction batch — the wire
 * shapes below are that same wire contract).
 *
 * Query design (the flash-free contract — identical to the web):
 *   - `useAlertsSummary`  — the header badge ONLY
 *     (GET /api/alerts/summary); 30s staleTime.
 *   - `useAlertsGroups`   — the grouped overview, lazily enabled when the
 *     Alerts surface opens; cached groups are retained during a background
 *     refetch (stale-while-revalidate — the surface NEVER swaps to a
 *     loading state once it has data).
 *   - `useAlertGroupItems` — one group's cursor-paginated items (an
 *     infinite query keyed by the group; Back navigation returns to the
 *     cached groups instantly).
 *
 * All mutations target ONLY the ['alerts'] family — no broad invalidations,
 * no business-data coupling (alert state is maintained by the backend at
 * business transitions, not derived at request time).
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import { ALERTS_KEY } from '@fusion-one/core'
import type { Alert, AlertGroup } from './alert-model'

/** The alerts key family (the invalidation prefix target). */
export const alertsKeys = {
  all: ALERTS_KEY,
  summary: [...ALERTS_KEY, 'summary'] as const,
  groups: [...ALERTS_KEY, 'groups'] as const,
  groupItems: (key: string) => [...ALERTS_KEY, 'groups', key, 'items'] as const,
}

/** The badge display cap — above this the badge shows `99+`. */
export const ALERT_BADGE_CAP = 99

/** The group-items page size (the server's contract). */
export const ALERT_ITEMS_PAGE_SIZE = 20

/** GET /api/alerts/summary — the shell badge payload. */
export interface AlertsSummaryResponse {
  count: number
  unreadCount: number
  highestSeverity: AlertGroup['highestSeverity'] | null
}

export interface UseAlertsSummaryResult {
  count: number
  unreadCount: number
  highestSeverity: AlertGroup['highestSeverity'] | null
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

interface GroupsResponse {
  groups: AlertGroup[]
}

export interface UseAlertsGroupsResult {
  groups: AlertGroup[]
  isLoading: boolean
  isError: boolean
  isRefreshing: boolean
  refetch: () => void
}

/**
 * The grouped overview — lazily enabled when the Alerts surface opens.
 * Cached groups stay visible during a background refresh (no flash, no
 * loading-text swap once data exists).
 */
export function useAlertsGroups(enabled: boolean): UseAlertsGroupsResult {
  const query = useQuery({
    queryKey: alertsKeys.groups,
    enabled,
    queryFn: ({ signal }) => apiFetch<GroupsResponse>('/api/alerts/groups', { signal }),
    staleTime: 30 * 1000,
    placeholderData: (previous) => previous,
  })
  return {
    groups: query.data?.groups ?? [],
    isLoading: query.isLoading && !query.data,
    isError: query.isError,
    isRefreshing: query.isFetching && !!query.data,
    refetch: () => {
      void query.refetch()
    },
  }
}

/** One cursor-paginated page of a group's items. */
interface ItemsResponse {
  items: Alert[]
  nextCursor: string | null
}

export interface UseAlertGroupItemsResult {
  items: Alert[]
  isLoading: boolean
  isError: boolean
  isFetchingNextPage: boolean
  hasNextPage: boolean
  fetchNextPage: () => void
}

/**
 * The paginated items of one group — an infinite, cursor-paginated feed
 * keyed by the group (server-ordered: effective severity, then newest).
 * `null` disables the query (no group open).
 */
export function useAlertGroupItems(groupKey: string | null): UseAlertGroupItemsResult {
  const query = useInfiniteQuery({
    queryKey: [...alertsKeys.groupItems(groupKey ?? ''), 'feed'],
    enabled: groupKey !== null,
    initialPageParam: '',
    queryFn: async ({ pageParam, signal }) => {
      const cursor = pageParam as string
      const base = `/api/alerts/groups/${encodeURIComponent(groupKey!)}/items`
      const path = cursor
        ? `${base}?limit=${ALERT_ITEMS_PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`
        : `${base}?limit=${ALERT_ITEMS_PAGE_SIZE}`
      return apiFetch<ItemsResponse>(path, { signal })
    },
    getNextPageParam: (lastPage: ItemsResponse) => lastPage.nextCursor ?? undefined,
    staleTime: 30 * 1000,
  })

  const items: Alert[] = []
  for (const page of query.data?.pages ?? []) {
    items.push(...(page.items ?? []))
  }

  return {
    items,
    isLoading: query.isLoading && !query.data,
    isError: query.isError,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage,
    fetchNextPage: () => {
      void query.fetchNextPage()
    },
  }
}

// ── User-state mutations (targeted ['alerts'] invalidation only) ────────────

function useAlertMutation(path: (id: string) => string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiFetch(path(id), { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: alertsKeys.all })
    },
  })
}

/** Mark one alert read. */
export function useMarkAlertRead() {
  return useAlertMutation((id) => `/api/alerts/${id}/read`)
}

/** Mark every currently-eligible alert of a group read (server-side). */
export function useMarkGroupRead() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (groupKey: string) =>
      apiFetch(`/api/alerts/groups/${encodeURIComponent(groupKey)}/read`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: alertsKeys.all })
    },
  })
}

/** Acknowledge one alert (explicit recognition; never business resolution). */
export function useAcknowledgeAlert() {
  return useAlertMutation((id) => `/api/alerts/${id}/acknowledge`)
}

/** Dismiss one alert (per-user presentation only; may be rejected 403). */
export function useDismissAlert() {
  return useAlertMutation((id) => `/api/alerts/${id}/dismiss`)
}
