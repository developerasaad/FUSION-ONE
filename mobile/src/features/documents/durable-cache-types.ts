// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * durable-cache-types — the shared record shape of the durable
 * document-artifact tier (the one interface BOTH platform variants of the
 * durable cache implement: the honest native no-op in durable-cache.ts and
 * the real IndexedDB store in durable-cache.web.ts).
 *
 * The record mirrors the web target's PdfCacheRecord (the versioned
 * persisted artifact + the minimal metadata needed to serve it safely):
 * scope (the signed-in user id) · kind · document id · version · the PDF
 * blob · byte size · cachedAt · lastAccessedAt · the canonical billNumber
 * filename. Exact-version keying is the entire safety model — a cached
 * artifact is only ever served for the exact backend-issued version it was
 * rendered under.
 */

/** One durably cached rendered-document artifact (a versioned PDF blob). */
export interface DocumentDurableRecord {
  /** User/security scope — the signed-in user's id (never shared across accounts). */
  scope: string
  /** The rendered-artifact kind ('sale' | 'purchase' | 'proforma'). */
  kind: string
  /** The business object id. */
  id: string
  /** The backend-issued canonical document version this blob was rendered under. */
  version: string
  /** The rendered PDF bytes (the ONE binary representation the mobile
   *  pipeline relies on natively — see client.ts's DownloadedFile note). */
  bytes: Uint8Array
  /** The blob's byte size (denormalized for bound checks without reading the blob). */
  byteSize: number
  /** When this artifact was first cached (epoch ms). */
  cachedAt: number
  /** The last time this artifact served a request (epoch ms) — the LRU clock. */
  lastAccessedAt: number
  /** The canonical bill number (the Save/Share filename) for this artifact. */
  billNumber: string
}
