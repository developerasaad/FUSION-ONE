// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import {
  STORE_CURRENT_KEY,
  STORE_PATH,
  storeFromBody,
  type Store,
  type StoreResponse,
} from '@fusion-one/core'

/**
 * The single cached store query — replaces the 8 scattered store fetches of
 * the reference app (audit D2). Everyone (Sidebar, FY provider, settings,
 * detail pages, invoice loader) consumes this one query.
 *
 * GET /api/store returns the singleton store row wrapped as {store}; when
 * no store exists yet the server answers the ZERO record (id: '',
 * onboarding_complete: false) — the same shape, so every consumer's
 * falsy-field handling treats it exactly like "no store".
 *
 * Unified application milestone 2: the Store wire type, the endpoint
 * identity and the response derivation live in @fusion-one/core
 * (domains/store/contracts.ts); this hook is the web query binding only.
 */
export function useStore() {
  return useQuery({
    queryKey: STORE_CURRENT_KEY,
    queryFn: async ({ signal }): Promise<Store | null> => {
      const body = await apiFetch<StoreResponse>(STORE_PATH, { signal })
      return storeFromBody(body)
    },
    staleTime: 60 * 1000,
  })
}
