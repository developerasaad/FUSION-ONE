// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * party-documents/api.ts — the party-scoped document-attachment client
 * (MOBILE PLATFORM BINDING): the ONE mobile access path to the backend's
 * party-document routes (the metadata list, the multipart upload, the
 * replace-with-history action, the archive disposition action).
 *
 * Documents NEVER touch a storage client: storage is a PRIVATE encrypted
 * bucket accessed ONLY through these authenticated backend routes. The
 * upload/replace calls go through the platform transport's apiUpload with a
 * NATIVE FILE DESCRIPTOR (the RN FormData {uri,name,type} shape on native,
 * a File on the Expo web target) — the platform-side mechanics the core
 * contracts deliberately leave to each target's transport adapter. The
 * canonical wire surface (the row shape, the endpoint identities + path
 * builders, the response envelopes, the cache-key family and the body
 * derivations) lives in @fusion-one/core
 * (domains/party-documents/contracts.ts) and is shared with the web target.
 *
 * The encrypted byte streams (preview/download) are NOT bound here yet:
 * the in-app document preview is the next mobile documents batch, and the
 * mobile surfaces render those two actions as clearly-labeled next-batch
 * rows — the list/upload/replace/archive semantics of THIS batch never need
 * the bytes.
 *
 * Query invalidation is scoped to exactly one party's document list
 * (['party-documents', partyId]) through the centralized semantic map —
 * no broad application invalidation.
 */
import { useQuery } from '@tanstack/react-query'

import { apiFetch, apiUpload, type NativeFilePart } from '@/platform/api/client'
import {
  partyDocumentArchivePath,
  partyDocumentKeys,
  partyDocumentReplacePath,
  partyDocumentsPath,
  partyDocumentFromBody,
  partyDocumentsFromBody,
  type PartyDocument,
  type PartyDocumentReplaceResponse,
  type PartyDocumentResponse,
  type PartyDocumentsResponse,
} from '@fusion-one/core'

// Path stability: the row type + the cache-key family are the canonical
// shared vocabulary — re-exported so the consumers import the one set.
export type { PartyDocument }
export { partyDocumentKeys }

/** The transport part the upload adapter produces (the platform client's
 *  NativeFilePart: the RN FormData {uri,name,type} descriptor on native, a
 *  File on the Expo web target). */
export type { NativeFilePart } from '@/platform/api/client'

// ── Operations (plain functions) ────────────────────────────────────────────

/** One party's documents (newest first; active + archived). */
export async function fetchPartyDocuments(
  partyId: string,
  signal?: AbortSignal,
): Promise<PartyDocument[]> {
  const body = await apiFetch<PartyDocumentsResponse>(partyDocumentsPath(partyId), { signal })
  return partyDocumentsFromBody(body)
}

/** Upload a new document (multipart, single `file` part). */
export async function uploadPartyDocument(
  partyId: string,
  file: NativeFilePart,
): Promise<PartyDocument> {
  const body = await apiUpload<PartyDocumentResponse>(partyDocumentsPath(partyId), file)
  return partyDocumentFromBody(body)
}

/**
 * Replace one document: the uploaded file becomes the active document and
 * the superseded row archives (replace keeps the history — nothing is ever
 * deleted).
 */
export async function replacePartyDocument(
  partyId: string,
  documentId: string,
  file: NativeFilePart,
): Promise<PartyDocumentReplaceResponse> {
  return apiUpload<PartyDocumentReplaceResponse>(
    partyDocumentReplacePath(partyId, documentId),
    file,
  )
}

/**
 * Archive one document (the only disposition action; no delete endpoint
 * exists — the body is the empty JSON object the backend contract sends).
 */
export async function archivePartyDocument(
  partyId: string,
  documentId: string,
): Promise<PartyDocument> {
  const body = await apiFetch<PartyDocumentResponse>(
    partyDocumentArchivePath(partyId, documentId),
    { method: 'POST', body: {} },
  )
  return partyDocumentFromBody(body)
}

// ── TanStack Query layer ───────────────────────────────────────────────────

/** One party's documents (newest first; active + archived). */
export function usePartyDocuments(partyId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: partyDocumentKeys.list(partyId ?? ''),
    enabled: !!partyId && enabled,
    queryFn: ({ signal }) => fetchPartyDocuments(partyId!, signal),
  })
}
