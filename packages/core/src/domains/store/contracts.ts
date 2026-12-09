// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — store domain contracts (shared core).
 *
 * The canonical wire type and endpoint identity of the store (business
 * profile) singleton. GET /api/store returns the singleton store row
 * wrapped as `{ store }`; when no store exists yet the server answers the
 * ZERO record (id: '', onboarding_complete: false) — the same shape, so
 * every consumer's falsy-field handling treats it exactly like "no store".
 *
 * The `Store` type moved here from web/src/features/types/common.ts
 * (unified application milestone 2); web re-exports keep existing consumer
 * paths stable during the staged migration. The store query is the single
 * cached read every target shares (query identity ['store', 'current']).
 */

/** GET /api/store — the ONE store read endpoint. */
export const STORE_PATH = '/api/store'

/** The store row shape (maps the database row). */
export interface Store {
  id?: string
  name?: string
  address?: string
  phone?: string
  email?: string
  website?: string
  gstin?: string
  logo_url?: string
  signature_url?: string
  active_financial_year_id?: string
  /** Store-level onboarding state (read by the access gate). */
  onboarding_complete?: boolean
}

/** The GET /api/store response body (`{ store }`). */
export interface StoreResponse {
  store: Store
}

/**
 * Derive the store payload from the response body — the ONE canonical
 * derivation (missing row → null), so no consumer re-implements the
 * `?? null` fallback. The ZERO record (id: '', onboarding_complete: false)
 * passes through unchanged: consumers' falsy-field handling treats it
 * exactly like "no store" (the server contract).
 */
export function storeFromBody(body: StoreResponse): Store | null {
  return body.store ?? null
}
