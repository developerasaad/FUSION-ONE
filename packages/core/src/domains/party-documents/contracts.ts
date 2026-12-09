// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — party-documents domain contracts (shared core).
 *
 * The canonical wire types, endpoint identities, path builders, cache-key
 * family and pure derivations of the party-scoped document-attachment
 * surface — the `/api/parties/{id}/documents…` family: the metadata
 * list (active + archived rows, newest first), the multipart upload, the
 * replace-with-history action (the uploaded file becomes the active
 * document; the superseded row archives — nothing is ever deleted), the
 * archive disposition action, and the encrypted byte streams (one shared
 * path, two dispositions: in-app preview and download).
 *
 * Documents NEVER touch a storage client: storage is a PRIVATE encrypted
 * bucket accessed ONLY through these authenticated backend routes. The
 * wire carries document metadata and — through the preview/download
 * endpoints — decrypted file bytes; never storage credentials, encryption
 * keys, object paths or public URLs.
 *
 * The upload/replace REQUEST bodies are TYPES ONLY here: the multipart
 * mechanics (FormData/Blob/File) are platform-side and stay in each
 * application target's transport adapter — this module owns the endpoint
 * identities, the row shape, the response envelopes and the derivations
 * those calls exchange.
 *
 * The wire surface moved here from web/src/features/party-documents/api.ts
 * (unified application milestone 2, batch 5c — the final shared-core
 * batch); the web module keeps only the TanStack hooks, the
 * apiFetch/apiUpload/apiDownload bindings and the browser download
 * mechanics. The parties domain module deliberately stops at the
 * directory/ledger/detail surface — this module owns the document routes
 * hanging off the same `/api/parties` root.
 */

import { PARTIES_PATH } from '../parties/contracts'
import { PARTY_DOCUMENTS_KEY } from '../../query/keys'

// ── Wire types ──────────────────────────────────────────────────────────────

/** The lifecycle vocabulary of an attached document row. */
export type PartyDocumentStatus = 'active' | 'archived'

/** One party document (metadata only — exactly the backend's public row). */
export interface PartyDocument {
  id: string
  party_id: string
  file_name: string
  mime_type: string
  file_size: number
  checksum_sha256: string
  status: PartyDocumentStatus
  created_at: string
  archived_at: string | null
}

// ── Response envelopes ───────────────────────────────────────────────────────

/** The document-list response body (active + archived, newest first). */
export interface PartyDocumentsResponse {
  documents: PartyDocument[]
}

/** The upload / archive response body — the `{ document }` envelope. */
export interface PartyDocumentResponse {
  document: PartyDocument
}

/**
 * The replace response body: the new active document plus the archived
 * superseded row (replace keeps the history — the old row archives,
 * never deletes).
 */
export interface PartyDocumentReplaceResponse {
  document: PartyDocument
  archived: PartyDocument
}

// ── The disposition vocabulary (the encrypted byte streams) ────────────────

/**
 * The two dispositions of the decrypted byte stream — one shared
 * endpoint, one path segment apart: `preview` is fetched as a Blob and
 * rendered IN-APP (never a new browser tab); `download` saves the file
 * with its stored original filename (carried by the Content-Disposition
 * header).
 */
export type PartyDocumentDisposition = 'preview' | 'download'

// ── Endpoint identities + path builders ─────────────────────────────────────

/**
 * Build the party-documents base path — GET (the metadata list) and
 * POST (the multipart upload) share it. The party id is interpolated
 * exactly as the source built it.
 */
export function partyDocumentsPath(partyId: string): string {
  return `${PARTIES_PATH}/${partyId}/documents`
}

/**
 * Build the replace path — POST (multipart): the uploaded file becomes
 * the active document and the superseded row archives.
 */
export function partyDocumentReplacePath(partyId: string, documentId: string): string {
  return `${PARTIES_PATH}/${partyId}/documents/${documentId}/replace`
}

/**
 * Build the archive path — POST (body: {} — the empty JSON object the
 * source sends). Archiving is the only disposition action; no delete
 * endpoint exists.
 */
export function partyDocumentArchivePath(partyId: string, documentId: string): string {
  return `${PARTIES_PATH}/${partyId}/documents/${documentId}/archive`
}

/**
 * Build the encrypted byte-stream path — GET: preview and download
 * share this path, one disposition segment apart. The
 * Content-Disposition filename (RFC 5987) carries the stored original.
 */
export function partyDocumentBytesPath(
  partyId: string,
  documentId: string,
  disposition: PartyDocumentDisposition,
): string {
  return `${PARTIES_PATH}/${partyId}/documents/${documentId}/${disposition}`
}

// ── Cache identity ───────────────────────────────────────────────────────────

/**
 * The document list's cache-key family — one entry per party, built on
 * the canonical PARTY_DOCUMENTS_KEY root. Query invalidation is scoped
 * to exactly one party's document list: no broad application
 * invalidation.
 */
export const partyDocumentKeys = {
  /** Root prefix — the family's invalidation target. */
  all: PARTY_DOCUMENTS_KEY,
  /** One party's document list. */
  list: (partyId: string) => [...PARTY_DOCUMENTS_KEY, partyId] as const,
}

// ── Pure response derivations ────────────────────────────────────────────────

/**
 * Derive the document rows from the list response body — the ONE
 * canonical derivation of the `{ documents }` boundary, so no
 * application target re-implements it.
 */
export function partyDocumentsFromBody(body: PartyDocumentsResponse): PartyDocument[] {
  return body.documents
}

/**
 * Derive the saved document from the upload/archive response body — the
 * ONE canonical derivation of the `{ document }` boundary.
 */
export function partyDocumentFromBody(body: PartyDocumentResponse): PartyDocument {
  return body.document
}
