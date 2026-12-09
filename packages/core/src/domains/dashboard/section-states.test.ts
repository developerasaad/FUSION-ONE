// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import { sectionStates, type SectionStateQuery } from './section-states'

/** Shorthand for one query-result slice. */
function query<T>(
  data: T | undefined,
  fetchStatus: 'idle' | 'fetching' | 'paused',
  isFetching: boolean,
  isError: boolean,
): SectionStateQuery<T> {
  return { data, fetchStatus, isFetching, isError }
}

describe('dashboard section states — the request-lifecycle truth table', () => {
  it('deferred: never requested (not enabled, idle, no data)', () => {
    const s = sectionStates(query<number>(undefined, 'idle', false, false), false)
    expect(s).toEqual({
      deferred: true,
      loading: false,
      refreshing: false,
      refreshFailed: false,
      error: false,
    })
  })

  it('loading: the first request in flight (or paused), no data yet', () => {
    const fetching = sectionStates(query<number>(undefined, 'fetching', true, false), true)
    const paused = sectionStates(query<number>(undefined, 'paused', false, false), true)
    expect(fetching.loading).toBe(true)
    expect(paused.loading).toBe(true)
    expect(fetching.deferred).toBe(false)
  })

  it('refreshing: a refetch is updating already-successful data (values stay presented)', () => {
    const s = sectionStates(query(42, 'fetching', true, false), true)
    expect(s.refreshing).toBe(true)
    expect(s.loading).toBe(false)
    expect(s.deferred).toBe(false)
  })

  it('refreshFailed: the refetch failed but cached data stays visible (stale, Retryable)', () => {
    const s = sectionStates(query(42, 'idle', false, true), true)
    expect(s.refreshFailed).toBe(true)
    expect(s.error).toBe(false)
  })

  it('error: the FIRST request failed — no data exists', () => {
    const s = sectionStates(query<number>(undefined, 'idle', false, true), true)
    expect(s.error).toBe(true)
    expect(s.refreshFailed).toBe(false)
    expect(s.deferred).toBe(false)
  })

  it('a retry-after-failed-refresh is a fetch in flight (refreshing), suppressing refreshFailed', () => {
    const s = sectionStates(query(42, 'fetching', true, true), true)
    expect(s.refreshing).toBe(true)
    // The two header indicators never overlap at the same anchor.
    expect(s.refreshFailed).toBe(false)
  })

  it('enabled-but-idle with no data is neither deferred nor loading (never observed work)', () => {
    const s = sectionStates(query<number>(undefined, 'idle', false, false), true)
    expect(s.deferred).toBe(false)
    expect(s.loading).toBe(false)
  })
})
