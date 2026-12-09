// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Party Documents API client (WEB BINDING) — the frontend's single access
 * path to the backend's party-scoped document routes.
 *
 * Documents NEVER touch a storage client: storage is a PRIVATE encrypted
 * bucket accessed ONLY through these authenticated backend routes (multipart
 * upload; decrypted preview/download streams). The browser receives document
 * metadata and file bytes — never storage credentials, encryption keys,
 * object paths or public URLs.
 *
 * Preview happens IN-APP: the preview stream is fetched as a Blob and
 * rendered inside the application's document preview dialog (never a
 * new browser tab). Download is a separate action that saves the file
 * with its original filename.
 *
 * Query invalidation is scoped to exactly one party's document list
 * (['party-documents', partyId]) — no broad application invalidation.
 *
 * Unified application milestone 2, batch 5c: the wire surface — the
 * PartyDocument row type, the endpoint identities + path builders, the
 * response envelopes, the cache-key family and the body derivations —
 * lives in @fusion-one/core (domains/party-documents/contracts.ts); this
 * module keeps only the TanStack hooks, the apiFetch/apiUpload/apiDownload
 * bindings and the browser download mechanics.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiDownload, apiFetch, apiUpload } from '@/platform/api/client'
import {
  partyDocumentArchivePath,
  partyDocumentBytesPath,
  partyDocumentFromBody,
  partyDocumentKeys,
  partyDocumentReplacePath,
  partyDocumentsFromBody,
  partyDocumentsPath,
  type PartyDocument,
  type PartyDocumentDisposition,
  type PartyDocumentReplaceResponse,
  type PartyDocumentResponse,
  type PartyDocumentsResponse,
} from '@fusion-one/core'

// Path stability: the row type + the cache-key family were importable
// from this module before the extraction; the re-exports keep every
// existing consumer path stable.
export type { PartyDocument }
export { partyDocumentKeys }

// ── Operations (plain functions — used by hooks and imperative flows) ───────

export async function fetchPartyDocuments(
  partyId: string,
  signal?: AbortSignal,
): Promise<PartyDocument[]> {
  const body = await apiFetch<PartyDocumentsResponse>(partyDocumentsPath(partyId), { signal })
  return partyDocumentsFromBody(body)
}

export async function uploadPartyDocument(partyId: string, file: File): Promise<PartyDocument> {
  const body = await apiUpload<PartyDocumentResponse>(partyDocumentsPath(partyId), file)
  return partyDocumentFromBody(body)
}

export async function replacePartyDocument(
  partyId: string,
  documentId: string,
  file: File,
): Promise<PartyDocumentReplaceResponse> {
  return apiUpload<PartyDocumentReplaceResponse>(
    partyDocumentReplacePath(partyId, documentId),
    file,
  )
}

export async function archivePartyDocument(
  partyId: string,
  documentId: string,
): Promise<PartyDocument> {
  const body = await apiFetch<PartyDocumentResponse>(partyDocumentArchivePath(partyId, documentId), {
    method: 'POST',
    body: {},
  })
  return partyDocumentFromBody(body)
}

/** Fetch the decrypted document stream (preview/download share this path).
 *  The Content-Disposition filename (RFC 5987) carries the stored original. */
async function fetchDocumentBytes(
  partyId: string,
  documentId: string,
  disposition: PartyDocumentDisposition,
): Promise<{ blob: Blob; fileName: string }> {
  const { blob, filename } = await apiDownload(
    partyDocumentBytesPath(partyId, documentId, disposition),
  )
  return { blob, fileName: filename ?? 'document' }
}

/** Fetch the decrypted document stream for IN-APP preview (rendered
 *  inside the application's preview dialog — never a new tab). */
export async function fetchPartyDocumentPreview(
  partyId: string,
  documentId: string,
): Promise<{ blob: Blob; fileName: string }> {
  return fetchDocumentBytes(partyId, documentId, 'preview')
}

/** Download the document with its original filename. */
export async function downloadPartyDocument(
  partyId: string,
  documentId: string,
): Promise<void> {
  const { blob, fileName } = await fetchDocumentBytes(partyId, documentId, 'download')
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// ── TanStack Query layer ──────────────────────────────────────────────────

/** One party's documents (newest first; active + archived). */
export function usePartyDocuments(partyId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: partyDocumentKeys.list(partyId ?? ''),
    enabled: !!partyId && enabled,
    queryFn: ({ signal }) => fetchPartyDocuments(partyId!, signal),
  })
}

/** Upload a new document; invalidates exactly this party's list. */
export function useUploadPartyDocument(partyId: string | null | undefined) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (file: File) => uploadPartyDocument(partyId!, file),
    onSuccess: () => {
      if (partyId) {
        void queryClient.invalidateQueries({ queryKey: partyDocumentKeys.list(partyId) })
      }
    },
  })
}

/** Replace one document (new becomes active, old becomes archived);
 *  invalidates exactly this party's list. */
export function useReplacePartyDocument(partyId: string | null | undefined) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ documentId, file }: { documentId: string; file: File }) =>
      replacePartyDocument(partyId!, documentId, file),
    onSuccess: () => {
      if (partyId) {
        void queryClient.invalidateQueries({ queryKey: partyDocumentKeys.list(partyId) })
      }
    },
  })
}

/** Archive one document; invalidates exactly this party's list. */
export function useArchivePartyDocument(partyId: string | null | undefined) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (documentId: string) => archivePartyDocument(partyId!, documentId),
    onSuccess: () => {
      if (partyId) {
        void queryClient.invalidateQueries({ queryKey: partyDocumentKeys.list(partyId) })
      }
    },
  })
}
