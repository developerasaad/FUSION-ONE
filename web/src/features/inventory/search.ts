// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import { useDebouncedValue } from '@/components/ui/use-debounced-value'

/**
 * The ONE canonical inventory search — the ranked, server-side
 * /api/inventory/search endpoint with deterministic tiered relevance
 * (exact > prefix > token > contiguous > fuzzy), space normalization and
 * domain awareness (brand/model/IMEI/RAM-ROM/color).
 *
 * Every stock picker in the app (sale editor, proforma editor, conversion
 * dialog, inventory page) consumes THIS hook — there is no second search
 * implementation. The browser never downloads the inventory table to
 * filter it locally.
 *
 * Scope follows the canonical device model (migration 0022): the FY filter
 * is the ACQUISITION year and is OPTIONAL — null/undefined searches the
 * WHOLE current stock regardless of acquisition year (the default scope
 * for every picker).
 */

/** One ranked search result row (the search endpoint's return shape). */
export interface InventorySearchRow {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string | null
  purchase_price: number
  base_selling_price: number
  status: 'in_stock' | 'sold'
  created_at: string
  rank: number
}

export const inventorySearchKeys = {
  /** Prefix for centralized invalidation (inventory changed → searches refresh). */
  all: ['inventory-search'] as const,
  /** 'global' marks the unscoped key (whole current stock, migration 0022). */
  search: (fyId: string | null | undefined, status: string, query: string) =>
    ['inventory-search', fyId ?? 'global', status, query] as const,
}

export interface UseInventorySearchOptions {
  /**
   * Acquisition-FY scope (optional). null/undefined = GLOBAL scope — the
   * whole current stock regardless of acquisition year (the RPC's
   * DEFAULT NULL, migration 0022).
   */
  fyId?: string | null
  /** 'in_stock' (default), 'sold', or null for all statuses. */
  status?: 'in_stock' | 'sold' | null
  /** Result cap (default 10 — a comfortable picker dropdown). */
  limit?: number
  /** Rows to hide from the results (e.g. devices already added to the
   *  document). Filtered client-side so the cache stays stable while the
   *  selection changes. */
  excludeIds?: string[]
  /** Fetch gate (default: enabled while the query has content). */
  enabled?: boolean
}

export function useInventorySearch(rawQuery: string, opts: UseInventorySearchOptions = {}) {
  const { fyId, status = 'in_stock', limit = 10, excludeIds, enabled } = opts
  // Debounce keystrokes — one database round trip per pause, not per letter.
  const query = useDebouncedValue(rawQuery.trim(), 250)
  const hasQuery = query !== ''
  // The FY scope is optional (global by default) — a search runs on query
  // text alone.
  const isEnabled = (enabled ?? true) && hasQuery

  // The explicit data generic anchors TanStack's inference (the
  // function-valued placeholderData overload otherwise loses it).
  const queryResult = useQuery<InventorySearchRow[]>({
    queryKey: inventorySearchKeys.search(fyId, status ?? 'all', query),
    enabled: isEnabled,
    staleTime: 30_000,
    placeholderData: (previous: InventorySearchRow[] | undefined) => previous,   // typing never flickers
    queryFn: async ({ signal }): Promise<InventorySearchRow[]> => {
      const params = new URLSearchParams({
        q: query,
        // 'all' is the endpoint's explicit all-status scope (an omitted
        // status would default to in_stock).
        status: status ?? 'all',
        limit: String(limit),
        offset: '0',
      })
      if (fyId) params.set('fy', fyId)
      const { rows } = await apiFetch<{ rows: InventorySearchRow[] }>(
        `/api/inventory/search?${params.toString()}`,
        { signal },
      )
      return rows
    },
  })

  // Exclusions apply client-side AFTER the (cached) ranked fetch.
  const excluded = new Set(excludeIds ?? [])
  const rows = (queryResult.data ?? []).filter(r => !excluded.has(r.id))

  return {
    ...queryResult,
    /** True while a NON-EMPTY query is fetching (and no results yet for it). */
    isSearching: isEnabled && queryResult.isFetching && rows.length === 0,
    rows,
  }
}
