// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * inventory/api.ts — the canonical device-register queries, the ranked
 * stock search and the add operation (MOBILE PLATFORM BINDING).
 *
 * The canonical wire types, endpoint identities and path builders, the
 * register page size and the pure row derivation live in @fusion-one/core
 * (domains/inventory/contracts.ts) and are shared with the web target; the
 * hooks, the apiFetch bindings and the add-form validator below are the
 * Expo application's platform layer. The ONE inventory form validator
 * composes the CORE field contracts (validateImei, validateRamRom,
 * parseMoney) — the same contracts the database enforces.
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  INVENTORY_PAGE_KEY,
  INVENTORY_PATH,
  INVENTORY_SEARCH_KEY,
  inventoryImeiLookupPath,
  inventoryItemPath,
  inventoryListPath,
  parseMoney,
  toInventoryItem,
  validateImei,
  validateRamRom,
  type InventoryApiRow,
  type InventoryByImeiResponse,
  type InventoryItem,
  type InventoryItemInput,
  type InventoryItemResponse,
  type InventoryPageResponse,
} from '@fusion-one/core'

export const inventoryKeys = {
  /** The paginated inventory register. Keyed by the acquisition-year
   *  filter (null = global current stock, the open year resolved by the
   *  backend), the status filter, and the server search text. */
  page: (fy: string | null, status: string, search: string) =>
    [...INVENTORY_PAGE_KEY, { fy, status, search }] as const,
}

/**
 * useInventoryPage — the bounded, server-paginated inventory register (the
 * GLOBAL current stock, optionally narrowed to one acquisition year).
 * Browse mode (empty search) is server-paginated via the list endpoint.
 */
export function useInventoryPage(filter: { fy?: string | null; status?: string }) {
  const fy = filter.fy ?? null
  const status = filter.status ?? ''
  return useInfiniteQuery({
    queryKey: inventoryKeys.page(fy, status, ''),
    queryFn: async ({ pageParam, signal }) => {
      const body = await apiFetch<InventoryPageResponse<InventoryApiRow>>(
        inventoryListPath(fy, status, '', pageParam),
        { signal },
      )
      return {
        items: body.items.map(toInventoryItem),
        page: body.page,
        filter: body.filter,
      } satisfies InventoryPageResponse<InventoryItem>
    },
    initialPageParam: '',
    getNextPageParam: (last) =>
      last.page.has_more ? last.page.next_cursor ?? undefined : undefined,
  })
}

// ── The ONE canonical inventory search (the ranked, server-side
//    /api/inventory/search endpoint — the same contract the web target's
//    features/inventory/search.ts binds; the wire row stays a per-target
//    declaration until its shared-core extraction batch) ────────────────────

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
  /** Prefix for centralized invalidation (inventory changed → searches
   *  refresh) — the core's canonical family. */
  all: INVENTORY_SEARCH_KEY,
  /** The ranked search, keyed by the acquisition-FY scope, the status
   *  scope and the query text. */
  search: (fyId: string | null | undefined, status: string, query: string) =>
    [...INVENTORY_SEARCH_KEY, fyId ?? 'global', status, query] as const,
}

export interface UseInventorySearchOptions {
  /** 'in_stock' (default), 'sold', or null for all statuses. */
  status?: 'in_stock' | 'sold' | null
  /** Result cap (default 10 — a comfortable picker dropdown; the register
   *  search passes 50 like the web register). */
  limit?: number
  /** Rows to hide from the results (e.g. devices already added to the
   *  document). Filtered client-side so the cache stays stable while the
   *  selection changes. */
  excludeIds?: string[]
  /** Fetch gate (default: enabled while the query has content). */
  enabled?: boolean
}

export function useInventorySearch(rawQuery: string, opts: UseInventorySearchOptions = {}) {
  const { status = 'in_stock', limit = 10, excludeIds, enabled } = opts
  const hasQuery = rawQuery.trim() !== ''
  // The search runs on query text alone — the GLOBAL scope (the whole
  // current stock regardless of acquisition year, the RPC's default).
  const isEnabled = (enabled ?? true) && hasQuery

  const queryResult = useQuery<InventorySearchRow[]>({
    queryKey: inventorySearchKeys.search(null, status ?? 'all', rawQuery.trim()),
    enabled: isEnabled,
    staleTime: 30_000,
    placeholderData: (previous: InventorySearchRow[] | undefined) => previous, // typing never flickers
    queryFn: async ({ signal }): Promise<InventorySearchRow[]> => {
      const params = new URLSearchParams({
        q: rawQuery.trim(),
        // 'all' is the endpoint's explicit all-status scope (an omitted
        // status would default to in_stock).
        status: status ?? 'all',
        limit: String(limit),
        offset: '0',
      })
      const { rows } = await apiFetch<{ rows: InventorySearchRow[] }>(
        `/api/inventory/search?${params.toString()}`,
        { signal },
      )
      return rows
    },
  })

  // Exclusions apply client-side AFTER the (cached) ranked fetch.
  const excluded = new Set(excludeIds ?? [])
  const rows = (queryResult.data ?? []).filter((r) => !excluded.has(r.id))

  return {
    ...queryResult,
    /** True while a NON-EMPTY query is fetching (and no results yet for it). */
    isSearching: isEnabled && queryResult.isFetching && rows.length === 0,
    rows,
  }
}

// ── Exact-IMEI lookup + the manual add ───────────────────────────────────────

/** Exact-IMEI lookup (the entry form's duplicate pre-check): every row with
 *  that IMEI — ANY status, ALL years. The caller applies its own in-stock
 *  rule. */
export async function fetchInventoryByImei(imei: string): Promise<InventoryItem[]> {
  const { items } = await apiFetch<InventoryByImeiResponse>(inventoryImeiLookupPath(imei))
  return items.map(toInventoryItem)
}

/** Create one manual inventory entry (the open financial year is implied
 *  by the server; the backend rejects the insert when no year is open). */
export async function createInventoryItem(input: InventoryItemInput): Promise<InventoryItem> {
  const { item } = await apiFetch<InventoryItemResponse>(INVENTORY_PATH, {
    method: 'POST',
    body: input,
  })
  return toInventoryItem(item)
}

/** Patch one inventory row (the same field set the edit form writes — the
 *  web target's edit binding, mirrored over the shared core path). */
export async function updateInventoryItem(
  id: string,
  input: InventoryItemInput,
): Promise<InventoryItem> {
  const { item } = await apiFetch<InventoryItemResponse>(inventoryItemPath(id), {
    method: 'PUT',
    body: input,
  })
  return toInventoryItem(item)
}

// ── The ONE inventory form validator (per-field errors from the canonical
//    module — the same contracts the database enforces) ─────────────────────

export type InventoryFormErrors = {
  brand: string | null
  model: string | null
  imei: string | null
  ram_rom: string | null
  color: string | null
  purchase_price: string | null
  base_selling_price: string | null
}

/** The inventory add/edit form's error map (null = that field is fine). */
export function validateInventoryForm(data: {
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  purchase_price: string
  base_selling_price: string
}): InventoryFormErrors {
  return {
    brand: data.brand.trim() ? null : 'Brand is required.',
    model: data.model.trim() ? null : 'Model is required.',
    imei: validateImei(data.imei),
    ram_rom: validateRamRom(data.ram_rom),
    color: data.color.trim() ? null : 'Color is required.',
    purchase_price: parseMoney(data.purchase_price) === null ? 'Enter a valid purchase price.' : null,
    base_selling_price: parseMoney(data.base_selling_price) === null ? 'Enter a valid selling price.' : null,
  }
}

/** True when every field of the inventory form error map is clean. */
export function isInventoryFormValid(errors: InventoryFormErrors): boolean {
  return Object.values(errors).every((e) => e === null)
}
