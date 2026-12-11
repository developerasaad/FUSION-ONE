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
 * The encrypted byte streams are bound by THIS batch through the platform
 * pair features/documents/party-document-actions.{ts,web.ts} (preview +
 * download): the in-app preview renders the decrypted blob in the
 * application's preview surface, and the download delivers it with its
 * stored original filename — honestly unavailable on the native target
 * until the file-adapter batch lands. The list/upload/replace/archive
 * semantics never need the bytes.
 *
 * Query invalidation is scoped to exactly one party's document list
 * (['party-documents', partyId]) through the centralized semantic map —
 * no broad application invalidation.
 */
import { useQuery } from '@tanstack/react-query'

import { apiDownload, apiFetch, apiUpload, type NativeFilePart } from '@/platform/api/client'
import {
  partyDocumentArchivePath,
  partyDocumentBytesPath,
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

// ── The encrypted byte streams (the documents-pipeline milestone 5) ─────────

/**
 * Fetch the decrypted document stream for IN-APP preview (the `preview`
 * disposition — rendered inside the application's preview surface, never
 * handed to an external app). The Content-Disposition filename carries the
 * stored original; the row's mime_type tells the surface how to render the
 * blob. The transport is the ONE authenticated binary download — the client
 * never touches storage.
 */
export async function fetchPartyDocumentPreview(
  partyId: string,
  documentId: string,
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const { bytes, filename } = await apiDownload(
    partyDocumentBytesPath(partyId, documentId, 'preview'),
  )
  return { bytes, fileName: filename ?? 'document' }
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
