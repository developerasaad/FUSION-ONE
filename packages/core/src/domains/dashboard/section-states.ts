// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — the dashboard section-state model (shared core).
 *
 * The one state vocabulary every independently loaded dashboard section
 * uses (deferred / loading / refreshing / refreshFailed / error) — a pure
 * derivation over the structural slice of a query result, so every
 * application target derives the identical section lifecycle from its own
 * query plumbing (web: TanStack's UseQueryResult is structurally this
 * slice; the Expo target of milestone 3: its query result).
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
 *
 * Moved here from web/src/features/dashboard/sectionStates.ts (unified
 * application milestone 2, batch 5a); the web module re-exports it so
 * existing consumer paths stay stable during the staged migration.
 */

/**
 * The structural slice of a query result the derivation reads — the
 * platform-neutral stand-in for a target's full query-result type (any
 * object with these four fields is a valid input; the web binding passes
 * TanStack's UseQueryResult, which structurally satisfies it).
 */
export interface SectionStateQuery<T> {
  /** The last successful data (undefined when none exists yet). */
  data: T | undefined
  /** The request lifecycle: idle | fetching | paused (TanStack's
   *  FetchStatus vocabulary). */
  fetchStatus: 'idle' | 'fetching' | 'paused'
  /** True while any fetch (first or background) is in flight. */
  isFetching: boolean
  /** True when the last request errored. */
  isError: boolean
}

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

/**
 * Derive the section states from one query result — the ONE canonical
 * derivation, so no application target re-implements the vocabulary.
 */
export function sectionStates<T>(query: SectionStateQuery<T>, enabled: boolean): SectionStates {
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
