// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * use-list-pagination — the ONE consolidated scroll-to-load state of the
 * mobile application (the mobile mirror of the web target's
 * components/list-page/use-list-pagination.ts — the register UX reference).
 *
 * Every FlatList register derives the SAME state contract here, and every
 * "Load more" tail consumes it:
 *
 *   idle → (the list approaches its end) → request next page
 *        → append results (existing rows never move) → idle
 *
 *   - request locking: loadMore is a no-op while a request is in flight,
 *     after a failure (use retry), during the first load, or at the end —
 *     repeated onEndReached triggers can never duplicate a page request;
 *   - end detection: pagination is exhausted exactly when the data source
 *     has no further pages (never merely because a request is pending);
 *   - first-load failures are distinct from empty lists.
 */
import { useCallback } from 'react'

/** The consolidated scroll-to-load state every register list shares. */
export interface ListPagination {
  /** The first page is still loading (no rows rendered yet). */
  isLoadingFirst: boolean
  /** The next page is being fetched — silent: every loaded row stays put. */
  isFetchingNext: boolean
  /** The next page's request failed — recoverable; rows are preserved. */
  loadFailed: boolean
  /** The data source has no further pages. */
  exhausted: boolean
  /** The initial load itself failed (no rows on screen). */
  initialFailed: boolean
  /** Ask for the next page (guarded — see the request-locking contract). */
  loadMore: () => void
  /** Retry a failed next-page fetch (the cursor state is untouched). */
  retry: () => void
  /** Re-run the initial load after initialFailed. */
  retryInitial: () => void
}

/** The subset of a TanStack infinite-query result the derivation reads. */
export interface InfiniteQueryLike {
  readonly isLoading: boolean
  readonly isError: boolean
  readonly isFetchingNextPage: boolean
  readonly hasNextPage: boolean
  /** Defined only after the first page succeeded. */
  readonly data?: unknown
  readonly fetchNextPage: () => unknown
  readonly refetch: () => unknown
}

/**
 * Derive the shared state from one infinite query. The query key (search
 * text, filters, financial year, …) already owns reset semantics — a changed
 * key is a fresh query that starts at the first page, so results from an
 * old query can never be appended to a new one.
 */
export function useInfiniteListPagination(query: InfiniteQueryLike): ListPagination {
  const hasData = query.data !== undefined
  const isLoadingFirst = query.isLoading
  const isFetchingNext = query.isFetchingNextPage
  const initialFailed = query.isError && !hasData
  const loadFailed = query.isError && hasData
  const exhausted = hasData && !query.hasNextPage

  const fetchNextPage = query.fetchNextPage
  const refetch = query.refetch
  const hasNextPage = query.hasNextPage

  // Request locking — the ONE guard every trigger path goes through.
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNext && !loadFailed && !isLoadingFirst) {
      void fetchNextPage()
    }
  }, [hasNextPage, isFetchingNext, loadFailed, isLoadingFirst, fetchNextPage])

  // Retry re-requests the SAME next page (TanStack keeps the cursor), so a
  // failed request can never corrupt the pagination sequence.
  const retry = useCallback(() => {
    if (hasNextPage && !isFetchingNext && loadFailed) void fetchNextPage()
  }, [hasNextPage, isFetchingNext, loadFailed, fetchNextPage])

  const retryInitial = useCallback(() => {
    if (initialFailed) void refetch()
  }, [initialFailed, refetch])

  return {
    isLoadingFirst,
    isFetchingNext,
    loadFailed,
    exhausted,
    initialFailed,
    loadMore,
    retry,
    retryInitial,
  }
}
