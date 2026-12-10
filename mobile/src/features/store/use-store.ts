// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useStore — the MOBILE binding of the single cached store query (the same
 * query identity and wire contract as the web target's
 * features/settings/api.ts): GET /api/store returns the singleton store row
 * wrapped as {store}; when no store exists yet the server answers the ZERO
 * record (id: '', onboarding_complete: false) — the same shape, so every
 * consumer's falsy-field handling treats it exactly like "no store".
 *
 * The Store type, the endpoint identity (STORE_PATH), the response
 * derivation (storeFromBody) and the cache identity (STORE_CURRENT_KEY —
 * ['store','current']) live in @fusion-one/core and are shared with the
 * web target; this module is the Expo application's TanStack query
 * binding only.
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  STORE_CURRENT_KEY,
  STORE_PATH,
  storeFromBody,
  type Store,
  type StoreResponse,
} from '@fusion-one/core'

export interface UseStoreResult {
  /** The store row; null when absent; undefined while resolving. */
  store: Store | null | undefined
  isLoading: boolean
}

export function useStore(): UseStoreResult {
  const query = useQuery({
    queryKey: STORE_CURRENT_KEY,
    queryFn: async ({ signal }): Promise<Store | null> => {
      const body = await apiFetch<StoreResponse>(STORE_PATH, { signal })
      return storeFromBody(body)
    },
    staleTime: 60 * 1000,
  })
  return {
    store: query.data,
    isLoading: query.isLoading,
  }
}
