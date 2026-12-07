// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/platform/api/client'
import type { Store } from '@/features/types'

/**
 * The single cached store query — replaces the 8 scattered store fetches of
 * the reference app (audit D2). Everyone (Sidebar, FY provider, settings,
 * detail pages, invoice loader) consumes this one query.
 *
 * GET /api/store returns the singleton store row wrapped as {store}; when
 * no store exists yet the server answers the ZERO record (id: '',
 * onboarding_complete: false) — the same shape, so every consumer's
 * falsy-field handling treats it exactly like "no store".
 */
export function useStore() {
  return useQuery({
    queryKey: ['store', 'current'],
    queryFn: async ({ signal }): Promise<Store | null> => {
      const body = await apiFetch<{ store: Store }>('/api/store', { signal })
      return body.store ?? null
    },
    staleTime: 60 * 1000,
  })
}
