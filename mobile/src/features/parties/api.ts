// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * parties/api.ts — the ranked party search behind the sale editor's
 * customer picker (MOBILE PLATFORM BINDING).
 *
 * GET /api/parties/search is the ranked canonical search (phone-canonical,
 * space-normalized, tiered relevance: exact phone > name > tokens >
 * substring > fuzzy). The empty query is BROWSE MODE — a name-ordered
 * directory page — so the picker's first frame presents the directory and
 * narrows per keystroke-pause. The canonical wire types, the endpoint
 * identity + path builder and the narrow option projection live in
 * @fusion-one/core; this module is the Expo application's TanStack binding
 * only (one page — the combobox's first dropdown viewport).
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch } from '@/platform/api/client'
import {
  PARTIES_KEY,
  PARTIES_SEARCH_PATH,
  partiesSearchPath,
  toPartyOption,
  type PartyOptionRow,
  type PartySearchResponse,
} from '@fusion-one/core'

export const partySearchKeys = {
  /** The picker's ranked search (page 0 — the first dropdown viewport). */
  search: (q: string) => [...PARTIES_KEY, 'search', q] as const,
}

export function usePartySearch(q: string, enabled = true) {
  return useQuery({
    queryKey: partySearchKeys.search(q),
    enabled,
    staleTime: 30 * 1000,
    queryFn: async ({ signal }): Promise<PartyOptionRow[]> => {
      const body = await apiFetch<PartySearchResponse>(partiesSearchPath(q, 0), { signal })
      return body.rows.map(toPartyOption)
    },
  })
}
