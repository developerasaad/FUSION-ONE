// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * exchange/api.ts — the trade-in register query (MOBILE PLATFORM BINDING).
 *
 * GET /api/trade-ins is the exchange register: the virtual-acquisition view
 * over received trade-in devices — one bounded, server-paginated row per
 * trade-in transaction with the TRANSACTIONAL facts (credit value, quoted
 * MRP) plus the originating-sale and inventory embeds (Inventory is the
 * single source of truth for the device's physical identity). The register
 * takes NO search parameter. The canonical wire types, endpoint identity,
 * page size and path builder live in @fusion-one/core
 * (domains/exchange/contracts.ts) and are shared with the web target; the
 * hook below is the Expo application's TanStack binding only.
 */
import { useInfiniteQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  EXCHANGE_PAGE_KEY,
  tradeInsListPath,
  type PaginatedResponse,
  type TradeInRegisterRow,
} from '@fusion-one/core'

export const exchangeKeys = {
  /** The paginated trade-in register. Keyed by the explicit historical FY
   *  (null for normal operation — the backend resolves the open year). The
   *  canonical `exchange-page` prefix matches the invalidation helpers
   *  (invalidateSales / invalidateInventory both touch it). */
  page: (fy: string | null) => [...EXCHANGE_PAGE_KEY, { fy }] as const,
}

/**
 * useTradeInsPage — the bounded, server-paginated trade-in register for the
 * effective financial year (newest first).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the FY
 * list merely to construct this request). Cursor pagination is handled by
 * TanStack infinite query; the shared use-list-pagination hook derives the
 * list state.
 */
export function useTradeInsPage(fy: string | null) {
  return useInfiniteQuery({
    queryKey: exchangeKeys.page(fy),
    queryFn: async ({ pageParam, signal }) =>
      apiFetch<PaginatedResponse<TradeInRegisterRow>>(tradeInsListPath(fy, pageParam), { signal }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}
