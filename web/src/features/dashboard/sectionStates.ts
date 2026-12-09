// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The section-state model (pure derivation over a TanStack query result):
 * deferred / loading / refreshing / refreshFailed / error — the one
 * vocabulary every independently loaded dashboard section uses.
 *
 * The states distinguish every "no data yet" cause the dashboard has:
 *
 *   deferred      — never requested (the section is not yet relevant);
 *   loading       — first request in flight (or paused), no data yet;
 *   refreshing    — a refetch is updating already-successful data (the
 *                   last valid values stay presented);
 *   refreshFailed — a refetch FAILED but previously successful data is
 *                   still cached and presented (stale-but-visible; the
 *                   card must say so and offer a Retry — never silently
 *                   imply the refresh succeeded);
 *   error         — the first request failed; NO data exists (placeholders
 *                   only, never fabricated zero financial figures).
 *
 * Successful-zero datasets and historical unavailability are DATA states
 * the section components derive from the resolved response itself (an
 * all-zero series, a `state: 'unavailable'`, a `basis: 'missing'`) — they
 * are never conflated with these request lifecycle states here.
 */
import type { UseQueryResult } from '@tanstack/react-query'

export interface SectionStates {
  /** Not yet requested — the section has never been visible. */
  deferred: boolean
  /** First request in flight, no successful data yet. */
  loading: boolean
  /** Background refresh in flight — previously successful data stays visible. */
  refreshing: boolean
  /** Background refresh failed — cached data stays visible (stale, Retryable). */
  refreshFailed: boolean
  /** First request failed — no data. Never rendered as zero figures. */
  error: boolean
}

export function sectionStates<T>(query: UseQueryResult<T>, enabled: boolean): SectionStates {
  // A section never observed (enabled false, nothing fetched) is DEFERRED:
  // it has created no database workload and renders placeholder geometry.
  const hasData = !!query.data
  return {
    deferred: !hasData && !enabled && query.fetchStatus === 'idle',
    loading: !hasData && (query.fetchStatus === 'fetching' || query.fetchStatus === 'paused'),
    refreshing: query.isFetching && hasData,
    // A retry-after-failed-refresh is a FETCH in flight (refreshing), not a
    // standing failure — suppressing refreshFailed while fetching keeps the
    // two header indicators from overlapping at the same anchor.
    refreshFailed: query.isError && hasData && !query.isFetching,
    error: query.isError && !hasData,
  }
}
