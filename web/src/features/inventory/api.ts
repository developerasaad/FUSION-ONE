// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import { parseMoney, validateImei, validateRamRom } from '@/features/validation/fields'
import type { PageInfo, FYContext } from '@/features/financial-year/api'

/**
 * One row of the canonical physical-device registry (migration 0022): one
 * row per device acquisition. financial_year_id is the ACQUISITION year
 * (provenance), not an operating scope.
 */
export interface InventoryItem {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  purchase_price: number
  base_selling_price: number
  status: 'in_stock' | 'sold'
  /** Absent on search-mapped rows (the search RPC does not return it). */
  source?: 'purchase' | 'trade_in'
  /** The acquisition year (the year the device entered stock). */
  financial_year_id?: string
}

export const inventoryKeys = {
  /** The paginated inventory list. Keyed by the acquisition-year filter
   *  (null = global current stock, the open year resolved by the backend),
   *  the status filter, and the server search text. Cursor state lives
   *  inside the infinite query. */
  page: (fy: string | null, status: string, search: string) =>
    ['inventory-page', { fy, status, search }] as const,
}

/** One /api/inventory row (the Go API's full device shape). */
interface InventoryApiRow {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string | null
  purchase_price: number
  base_selling_price: number
  status: 'in_stock' | 'sold'
  source: 'purchase' | 'trade_in'
  financial_year_id: string
  created_at: string
}

/**
 * The inventory list page response. Inventory is GLOBAL (not FY-scoped), so
 * the response carries `filter` (the optional acquisition-year filter
 * context, null when no filter) instead of the standard `fy` echo that
 * FY-scoped lists use.
 */
interface InventoryPageResponse<TItem> {
  items: TItem[]
  page: PageInfo
  filter: FYContext | null
}

/** Map an API row to the page's InventoryItem shape (nullable display
 *  columns settle to their empty strings). */
function toInventoryItem(row: InventoryApiRow): InventoryItem {
  return {
    id: row.id,
    brand: row.brand,
    model: row.model,
    imei: row.imei,
    ram_rom: row.ram_rom ?? '',
    color: row.color ?? '',
    purchase_price: row.purchase_price,
    base_selling_price: row.base_selling_price,
    status: row.status,
    source: row.source,
    financial_year_id: row.financial_year_id,
  }
}

/** The page size for the inventory list. */
const INVENTORY_PAGE_SIZE = 25

/**
 * useInventoryPage — the bounded, server-paginated inventory list (the
 * GLOBAL current stock, optionally narrowed to one acquisition year).
 *
 * `filter.fy` is the acquisition-year filter (null = global current stock,
 * the open year resolved by the backend — the frontend never fetches the FY
 * list to construct this request; an explicit acquisition-year filter is a
 * USER filter expressed as `?fy=<closed-fy-id>`, not the historical-FY
 * mechanism applied to the base list). `filter.status` is the optional
 * status filter ('' for all). `search` is the server-side search text.
 * Cursor pagination is handled by TanStack infinite query; the shared
 * `useInfiniteListPagination` derives the list state.
 */
export function useInventoryPage(
  filter: { fy?: string | null; status?: string },
  search: string,
) {
  const fy = filter.fy ?? null
  const status = filter.status ?? ''
  return useInfiniteQuery({
    queryKey: inventoryKeys.page(fy, status, search),
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      if (status) params.set('status', status)
      if (search) params.set('search', search)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(INVENTORY_PAGE_SIZE))
      const body = await apiFetch<InventoryPageResponse<InventoryApiRow>>(
        `/api/inventory?${params.toString()}`,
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

/** Exact-IMEI lookup (the entry form's duplicate pre-check): every row with
 *  that IMEI — ANY status, ALL years. The caller applies its own in-stock
 *  rule. */
export async function fetchInventoryByImei(imei: string): Promise<InventoryItem[]> {
  const { items } = await apiFetch<{ items: InventoryApiRow[] }>(
    `/api/inventory?imei=${encodeURIComponent(imei)}`,
  )
  return items.map(toInventoryItem)
}

/** Create one manual inventory entry (the open financial year is implied
 *  by the server). */
export async function createInventoryItem(input: {
  brand: string
  model: string
  imei: string
  ram_rom: string | null
  color: string
  purchase_price: number | null
  base_selling_price: number | null
}): Promise<InventoryItem> {
  const { item } = await apiFetch<{ item: InventoryApiRow }>('/api/inventory', {
    method: 'POST',
    body: input,
  })
  return toInventoryItem(item)
}

/** Patch one inventory row (the same field set the edit form writes). */
export async function updateInventoryItem(
  id: string,
  input: {
    brand: string
    model: string
    imei: string
    ram_rom: string | null
    color: string
    purchase_price: number | null
    base_selling_price: number | null
  },
): Promise<InventoryItem> {
  const { item } = await apiFetch<{ item: InventoryApiRow }>(`/api/inventory/${id}`, {
    method: 'PUT',
    body: input,
  })
  return toInventoryItem(item)
}

/** The per-field error map for the inventory add/edit form (null = fine). */
export type InventoryFormErrors = {
  brand: string | null
  model: string | null
  imei: string | null
  ram_rom: string | null
  color: string | null
  purchase_price: string | null
  base_selling_price: string | null
}

/**
 * The ONE inventory form validator — per-field errors from the canonical
 * module (the same contracts the database enforces), for inline display
 * next to each field.
 */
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
  return Object.values(errors).every(e => e === null)
}
