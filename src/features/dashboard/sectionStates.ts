// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The section-state model (pure derivation over a TanStack query result):
 * deferred / loading / refreshing / error — the one vocabulary every
 * independently loaded dashboard section uses.
 */
import type { UseQueryResult } from '@tanstack/react-query'

export interface SectionStates {
  /** Not yet requested — the section has never been visible. */
  deferred: boolean
  /** First request in flight, no successful data yet. */
  loading: boolean
  /** Background refresh in flight — previously successful data stays visible. */
  refreshing: boolean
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
    error: query.isError && !hasData,
  }
}
