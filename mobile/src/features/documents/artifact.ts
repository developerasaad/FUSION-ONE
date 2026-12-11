// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * artifact — the ONE rendered-document acquisition layer of the mobile
 * application (the mirror of the web target's invoice pipeline,
 * web/src/features/invoice/download.ts — the acquisition DISCIPLINE of
 * mandate §68–§72, bound to the mobile transport).
 *
 * `buildInvoiceArtifact` is the single authoritative operation that obtains
 * a rendered invoice/bill/quotation PDF, and it resolves every artifact
 * through the SAME ladder the web runs, keyed by the backend-issued
 * canonical document version (the detail bodies' `document.version`, the
 * download's X-Document-Version):
 *
 *   1. the BOUNDED in-memory cache (exact version — survives navigation
 *      within the session; LRU-evicted by lastAccessedAt)
 *   2. in-flight dedupe (concurrent identical acquisitions share ONE
 *      network request)
 *   3. the platform durable cache (the .web/.native pair `durable-cache`:
 *      IndexedDB on the Expo web verification target; on native the honest
 *      no-op this build — the app-private file store is the next-build
 *      requirement)
 *   4. the network (GET /api/documents/{sale|purchase|proforma}/{id}), with
 *      ETag revalidation (If-None-Match → 304, zero PDF bytes) whenever a
 *      cached-but-unversioned acquisition must be proven current
 *
 * Version semantics (the safety model — identical to the web pipeline):
 *   - callers that know the CURRENT version (the detail response's
 *     `document.version`) get exact-version serving: a cached PDF is only
 *     ever returned for the exact version asked for;
 *   - callers without a version use the newest cached artifact as a
 *     CANDIDATE and prove it current through the server's ETag (304 →
 *     serve it; 200 → the fresh document replaces it);
 *   - a BRANDING-DEGRADED artifact (X-Branding-Degraded — a configured
 *     branding asset was temporarily unavailable at render time) is never
 *     durable-cached and never kept as the newest: the next acquisition
 *     re-fetches so the branded render becomes the cached canonical;
 *   - a newly stored version asynchronously deletes the obsolete versions
 *     of the same document; correctness never depends on that cleanup.
 *
 * A failed request is never cached. Cache failures of any kind degrade
 * silently to the network — viewing is never broken by the cache. NO PDF
 * is ever generated, regenerated or altered client-side: the backend's
 * canonical artifact is the single source of document truth.
 */
import { apiDownloadDocument } from '@/platform/api/client'
import { documentArtifactPath, type DocumentArtifactKind } from '@fusion-one/core'

import {
  durableCacheClear,
  durableCacheDeleteObsolete,
  durableCacheGet,
  durableCacheLatestFor,
  durableCachePut,
  durableCacheSweep,
  durableCacheTouch,
} from './durable-cache'

/** The rendered-artifact kind — the documents endpoint's own vocabulary. */
export type InvoiceType = DocumentArtifactKind

export interface BuildInvoiceArtifactOptions {
  /**
   * Bypass every cache READ and re-fetch the CURRENT document from the
   * server (the preview surface's manual Refresh/Retry). The freshly
   * downloaded PDF replaces the cached entries.
   */
  force?: boolean
  /**
   * The authoritative canonical document version — the detail response's
   * `document.version`. When provided (non-empty string), serving is
   * exact-version: a cached artifact is only returned for THIS version.
   * Absent: the newest cached artifact is revalidated through the server's
   * ETag before use. `null` (not undefined) means the backend reports the
   * document is not currently renderable — the acquisition still runs so
   * the surface can show the server's own error.
   */
  version?: string | null
}

/**
 * The canonical artifact filename — the ONE naming rule shared by every
 * artifact consumer (Save, Share, the preview title). Deriving it here
 * keeps the saved, shared and previewed file byte-for-byte the same
 * document the backend rendered.
 */
export function invoicePdfFilename(billNumber: string): string {
  return `${billNumber}.pdf`
}

export interface BuiltInvoiceArtifact {
  /** The exact artifact bytes (the pipeline's ONE binary representation —
   *  see client.ts's DownloadedFile note). */
  bytes: Uint8Array
  billNumber: string
  cached: boolean
  /** The canonical document version the artifact was ACTUALLY served under
   *  (the server-issued identity of the response — the caller threads THIS,
   *  never its requested version, as the in-hand artifact's identity). */
  version: string | null
}

/**
 * The bill number from the server's Content-Disposition filename (the
 * filename IS the bill number). A defensive local fallback keeps the
 * artifact nameable even when the header is absent.
 */
function billNumberFromFilename(filename: string | null, invoiceType: InvoiceType): string {
  if (!filename) return `${invoiceType}-invoice`
  const trimmed = filename.trim()
  return trimmed.toLowerCase().endsWith('.pdf') ? trimmed.slice(0, -4) : trimmed
}

// ── Scope (the signed-in user — records are user-scoped) ─────────────────────

/** The current cache scope: the signed-in user's id ('' when unresolved). */
let artifactScope = ''

/**
 * Set the cache scope from the session. An OBSERVED identity transition
 * (user → different user, or user → signed out) clears every cache: the
 * memory map and the whole durable store. The initial resolution
 * ('' → user) preserves that user's persisted artifacts from their previous
 * session (records are scope-keyed; no other scope can ever read them —
 * key isolation is the boundary, the explicit clear is hygiene). The
 * session provider binds this exactly like the web provider binds
 * setInvoicePdfScope.
 */
export function setDocumentArtifactScope(userId: string | null | undefined): void {
  const next = userId ?? ''
  if (next === artifactScope) return
  const hadUser = artifactScope !== ''
  artifactScope = next
  if (hadUser || next === '') {
    // Identity transition (account switch or sign-out): drop everything.
    clearMemoryArtifactCache()
    void durableCacheClear()
  }
}

// ── The bounded in-memory cache (exact-version entries + per-document newest) ─

interface CachedArtifact {
  bytes: Uint8Array
  billNumber: string
  version: string
  /** The LRU clock — the bounded cache evicts the least-recently-served. */
  lastAccessedAt: number
}

/**
 * The in-memory artifact cache — survives route navigation and unmounts
 * within the session. Keyed by scope+type+id+VERSION so an entry can only
 * ever answer the exact version it was rendered under.
 *
 * BOUNDED (the mobile discipline): on native this is the ONLY cache tier,
 * so it cannot grow unbounded like the web's memory map over the durable
 * store — at most MAX_MEMORY_ARTIFACTS rendered PDFs are retained, evicted
 * LRU by lastAccessedAt. (A typical invoice PDF is a few hundred KB, so the
 * bound caps retained bytes at a few MB.)
 */
const MAX_MEMORY_ARTIFACTS = 12

const memoryCache = new Map<string, CachedArtifact>()

/** The newest cached version per document (the version-less path's candidate). */
const latestVersions = new Map<string, string>()

function versionedKey(invoiceType: InvoiceType, invoiceId: string, version: string): string {
  return `${artifactScope}:${invoiceType}:${invoiceId}:${version}`
}

function documentKey(invoiceType: InvoiceType, invoiceId: string): string {
  return `${artifactScope}:${invoiceType}:${invoiceId}`
}

/** Evict LRU entries until the bound is satisfied (called after every put).
 *
 *  The NEWEST version of each document is protected while older versions
 *  exist — it is the version-less path's revalidation candidate; older
 *  versions are the natural eviction victims (they can never be served
 *  again for the current document). If protecting the newest still exceeds
 *  the bound (more live documents than the cap), the oldest least-recently
 *  used newest-entries evict — the durable tier and the network answer any
 *  later request, so eviction is only a re-fetch, never data loss. */
function evictToBound(): void {
  if (memoryCache.size <= MAX_MEMORY_ARTIFACTS) return
  const perDocumentNewest = new Set<string>()
  for (const [docKey, version] of latestVersions) {
    // Recompose the versioned key from its parts: docKey is
    // `scope:type:id` and versionedKey appends `:version`.
    perDocumentNewest.add(`${docKey}:${version}`)
  }
  const ordered = [...memoryCache.entries()].sort(
    (a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt,
  )
  let excess = memoryCache.size - MAX_MEMORY_ARTIFACTS
  // First pass — evict the oldest NON-newest entries.
  for (const [key] of ordered) {
    if (excess <= 0) break
    if (perDocumentNewest.has(key)) continue
    memoryCache.delete(key)
    excess -= 1
  }
  // Second pass — still over the bound: evict oldest newest-entries.
  for (const [key] of ordered) {
    if (excess <= 0) break
    if (!perDocumentNewest.has(key)) continue
    memoryCache.delete(key)
    excess -= 1
  }
}

/** The memory tier's access clock — promotion on read (the LRU clock). */
function touchMemory(entry: CachedArtifact): void {
  entry.lastAccessedAt = Date.now()
}

/** Clear the cached artifacts (memory). The durable store is cleared by
 *  scope transitions. */
export function clearMemoryArtifactCache(): void {
  memoryCache.clear()
  latestVersions.clear()
}

// ── The pipeline ─────────────────────────────────────────────────────────────

/** In-flight acquisition dedupe (same document + same version/intent). */
const inFlight = new Map<string, Promise<BuiltInvoiceArtifact>>()

/**
 * Fetch a rendered invoice PDF through the ONE acquisition ladder. Every
 * artifact consumer — the preview surface, Save, Share, Print — routes
 * through here (or consumes the artifact this returned once) so the
 * actions can never drift apart and never issue a second fetch.
 */
export function buildInvoiceArtifact(
  invoiceId: string,
  invoiceType: InvoiceType,
  options: BuildInvoiceArtifactOptions = {},
): Promise<BuiltInvoiceArtifact> {
  const force = options.force === true
  const version = options.version ?? ''
  const flightKey = `${force ? 'force' : 'auto'}:${documentKey(invoiceType, invoiceId)}:${version}`
  const existing = inFlight.get(flightKey)
  if (existing) return existing

  const run = acquireInvoiceArtifact(invoiceId, invoiceType, version, force).finally(() => {
    inFlight.delete(flightKey)
  })
  inFlight.set(flightKey, run)
  return run
}

async function acquireInvoiceArtifact(
  invoiceId: string,
  invoiceType: InvoiceType,
  version: string,
  force: boolean,
): Promise<BuiltInvoiceArtifact> {
  if (!force && version) {
    // AUTHORITATIVE VERSION (the detail response's document.version): the
    // version itself is the freshness proof — an exact-version hit is
    // always current. Memory first, then the durable tier.
    const key = versionedKey(invoiceType, invoiceId, version)
    const memEntry = memoryCache.get(key)
    if (memEntry) {
      touchMemory(memEntry)
      return { bytes: memEntry.bytes, billNumber: memEntry.billNumber, cached: true, version: memEntry.version }
    }
    if (artifactScope) {
      const record = await durableCacheGet(artifactScope, invoiceType, invoiceId, version)
      if (record) {
        promoteToMemory(record)
        await durableCacheTouch(record)
        return { bytes: record.bytes, billNumber: record.billNumber, cached: true, version: record.version }
      }
    }
  } else if (!force) {
    // NO VERSION: the newest cached artifact is only a CANDIDATE — it must
    // be proven current through the server's ETag (304 → serve it; 200 →
    // the fresh document replaces it). A cached artifact is never served
    // unvalidated.
    const cached = await newestCachedArtifact(invoiceType, invoiceId)
    if (cached) {
      const fresh = await fetchAndStore(invoiceId, invoiceType, cached.version)
      if (fresh) return fresh
      // 304 Not Modified: the cached artifact IS the current document.
      return { bytes: cached.bytes, billNumber: cached.billNumber, cached: true, version: cached.version }
    }
  }

  // Network (unconditional — nothing cached to revalidate, or force). No
  // If-None-Match is sent: there is no cached artifact to fall back on, so
  // a 304 would be unanswerable; the bytes are required.
  const fetched = await fetchAndStore(invoiceId, invoiceType, null)
  if (!fetched) {
    // Unreachable by construction: no validator was sent, so the server
    // never answers 304. Guard for type honesty.
    throw new Error('Unexpected not-modified without a cached artifact.')
  }
  return fetched
}

/**
 * The newest cached artifact for a document (memory latest → durable
 * latest) — the ETag-revalidation candidate for the version-less path.
 */
async function newestCachedArtifact(
  invoiceType: InvoiceType,
  invoiceId: string,
): Promise<{ bytes: Uint8Array; billNumber: string; version: string } | null> {
  const memVersion = latestVersions.get(documentKey(invoiceType, invoiceId))
  if (memVersion) {
    const entry = memoryCache.get(versionedKey(invoiceType, invoiceId, memVersion))
    if (entry) {
      touchMemory(entry)
      return { bytes: entry.bytes, billNumber: entry.billNumber, version: entry.version }
    }
  }
  if (!artifactScope) return null
  const record = await durableCacheLatestFor(artifactScope, invoiceType, invoiceId)
  if (!record) return null
  promoteToMemory(record)
  await durableCacheTouch(record)
  return { bytes: record.bytes, billNumber: record.billNumber, version: record.version }
}

/**
 * The one network acquisition. `revalidateVersion` — when provided — sends
 * the cached artifact's version as If-None-Match: a 304 answer returns
 * null (the caller serves its cached artifact; zero PDF bytes moved) and a
 * 200 returns the fresh document. Without a validator the download is
 * unconditional. The result is stored in the caches under the SERVER-issued
 * version, and obsolete versions of the document are removed
 * asynchronously. A BRANDING-DEGRADED result is never stored (the core
 * contract): the next acquisition re-fetches.
 */
async function fetchAndStore(
  invoiceId: string,
  invoiceType: InvoiceType,
  revalidateVersion: string | null,
): Promise<BuiltInvoiceArtifact | null> {
  const result = await apiDownloadDocument(
    documentArtifactPath(invoiceType, invoiceId),
    revalidateVersion ? { ifNoneMatch: `"${revalidateVersion}"` } : {},
  )
  if (result === 'not-modified') return null

  const billNumber = billNumberFromFilename(result.filename, invoiceType)
  const version = result.version ?? revalidateVersion ?? ''
  const branded = !result.brandingDegraded && version !== ''
  if (branded) {
    const entry: CachedArtifact = { bytes: result.bytes, billNumber, version, lastAccessedAt: Date.now() }
    memoryCache.set(versionedKey(invoiceType, invoiceId, version), entry)
    latestVersions.set(documentKey(invoiceType, invoiceId), version)
    evictToBound()
    if (artifactScope) {
      void durableCachePut({
        scope: artifactScope,
        kind: invoiceType,
        id: invoiceId,
        version,
        bytes: result.bytes,
        byteSize: result.bytes.byteLength,
        cachedAt: Date.now(),
        lastAccessedAt: Date.now(),
        billNumber,
      })
        .then(() => {
          // Hygiene only — correctness never depends on these.
          void durableCacheDeleteObsolete(artifactScope, invoiceType, invoiceId, version)
          void durableCacheSweep()
        })
        .catch(() => undefined) // the store is fail-open; persistence is best-effort
    }
  }
  return { bytes: result.bytes, billNumber, cached: false, version: version || null }
}

function promoteToMemory(record: {
  kind: string
  id: string
  version: string
  bytes: Uint8Array
  billNumber: string
}): void {
  const kind = record.kind as InvoiceType
  memoryCache.set(versionedKey(kind, record.id, record.version), {
    bytes: record.bytes,
    billNumber: record.billNumber,
    version: record.version,
    lastAccessedAt: Date.now(),
  })
  latestVersions.set(documentKey(kind, record.id), record.version)
  evictToBound()
}
