// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * inventory/api.ts — the canonical device-register queries and the
 * add/edit operations (WEB PLATFORM BINDING).
 *
 * Unified application milestone 2: the canonical wire types (InventoryItem,
 * the full API row shape, the page/IMEI-lookup/item response bodies), the
 * endpoint identities and path builders, the register page size and the
 * pure row derivation moved to @fusion-one/core
 * (domains/inventory/contracts.ts). This module re-exports them so
 * existing web consumer paths stay stable during the staged consumer
 * migration; the hooks, the apiFetch bindings and the add/edit form
 * validator below are the web platform layer.
 */
import { useInfiniteQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import { parseMoney, validateImei, validateRamRom } from '@/features/validation/fields'
import {
  INVENTORY_PAGE_KEY,
  INVENTORY_PATH,
  inventoryImeiLookupPath,
  inventoryItemPath,
  inventoryListPath,
  toInventoryItem,
  type InventoryApiRow,
  type InventoryByImeiResponse,
  type InventoryItem,
  type InventoryItemInput,
  type InventoryItemResponse,
  type InventoryPageResponse,
} from '@fusion-one/core'

// Stable re-exports (canonical definitions live in @fusion-one/core):
export {
  INVENTORY_PAGE_SIZE,
  INVENTORY_PATH,
  inventoryImeiLookupPath,
  inventoryItemPath,
  inventoryListPath,
  toInventoryItem,
} from '@fusion-one/core'
export type {
  InventoryApiRow,
  InventoryByImeiResponse,
  InventoryItem,
  InventoryItemInput,
  InventoryItemResponse,
  InventoryPageResponse,
} from '@fusion-one/core'

export const inventoryKeys = {
  /** The paginated inventory list. Keyed by the acquisition-year filter
   *  (null = global current stock, the open year resolved by the backend),
   *  the status filter, and the server search text. Cursor state lives
   *  inside the infinite query. */
  page: (fy: string | null, status: string, search: string) =>
    [...INVENTORY_PAGE_KEY, { fy, status, search }] as const,
}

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
      const body = await apiFetch<InventoryPageResponse<InventoryApiRow>>(
        inventoryListPath(fy, status, search, pageParam),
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
  const { items } = await apiFetch<InventoryByImeiResponse>(inventoryImeiLookupPath(imei))
  return items.map(toInventoryItem)
}

/** Create one manual inventory entry (the open financial year is implied
 *  by the server). */
export async function createInventoryItem(input: InventoryItemInput): Promise<InventoryItem> {
  const { item } = await apiFetch<InventoryItemResponse>(INVENTORY_PATH, {
    method: 'POST',
    body: input,
  })
  return toInventoryItem(item)
}

/** Patch one inventory row (the same field set the edit form writes). */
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
