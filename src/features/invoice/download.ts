// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The invoice PDF artifact provider — the ONE frontend document
 * acquisition layer (viewer · Save PDF · Print · Share).
 *
 * `buildInvoicePdf` is the single authoritative operation that obtains an
 * invoice PDF, and it resolves every artifact through a four-step ladder
 * keyed by the backend-issued canonical document version:
 *
 *   1. memory cache (exact version — survives navigation within the session)
 *   2. in-flight dedupe (concurrent identical acquisitions share ONE request)
 *   3. IndexedDB exact-version cache (persists across sessions; the ONLY
 *      persisted business data in the app — generated PDF blobs + minimal
 *      cache metadata, never business JSON)
 *   4. the network (`GET /api/documents/{sale|purchase|proforma}/{id}`),
 *      with ETag revalidation (`If-None-Match` → 304, zero PDF bytes)
 *      whenever a cached-but-unversioned acquisition must be checked
 *
 * Version semantics (the safety model, mandate §12–§14, §24–§26):
 *   - callers that know the CURRENT version (the detail response's
 *     `document.version`) get exact-version serving: a cached PDF is only
 *     ever returned for the exact version asked for — an older version can
 *     never be presented as current;
 *   - callers without a version (list-row quick actions) use the newest
 *     cached artifact and revalidate it through the server's ETag — a 304
 *     proves the cached version is still current, a 200 replaces it;
 *   - a newly stored version asynchronously deletes the obsolete versions
 *     of the same document; correctness never depends on that cleanup.
 *
 * Every browser-side consumer — the viewer (useInvoicePdf), Save PDF,
 * Print, and native Share — is a thin action wrapper over THIS function,
 * so they can never drift apart and all share one cache. `force` (the
 * manual Refresh action) bypasses every cache READ, re-fetches from the
 * server, and replaces the cached entries. A failed request is never
 * cached. Cache failures of any kind (IndexedDB unavailable, quota full)
 * degrade silently to the network — viewing is never broken by the cache.
 */
import type { InvoiceType } from './types'
import { apiDownloadDocument } from '@/platform/api/client'
import {
  pdfCacheClear,
  pdfCacheDeleteObsolete,
  pdfCacheGet,
  pdfCacheLatestFor,
  pdfCachePut,
  pdfCacheSweep,
  pdfCacheTouch,
  type PdfCacheRecord,
} from './pdfDocumentCache'
import { perfIncrement, perfMark } from '@/platform/perf'

export interface BuildInvoicePdfOptions {
  /**
   * Bypass every cache READ and re-fetch the CURRENT document from the
   * server (manual Refresh). The freshly downloaded PDF replaces the
   * cached entries.
   */
  force?: boolean
  /**
   * The authoritative canonical document version — the detail response's
   * `document.version`. When provided (non-empty string), serving is
   * exact-version: a cached artifact is only returned for THIS version.
   * Absent (list-row quick actions): the newest cached artifact is
   * revalidated through the server's ETag before use.
   */
  version?: string | null
}

/**
 * The canonical invoice PDF filename — the ONE naming rule, shared by every
 * artifact consumer (Save PDF, native Share). Deriving it here keeps the
 * download and the shared file byte-for-byte the same document the user
 * previews.
 */
export function invoicePdfFilename(billNumber: string): string {
  return `${billNumber}.pdf`
}

export interface BuiltInvoicePdf {
  blob: Blob
  billNumber: string
  cached: boolean
  /** The canonical document version the artifact was served under (when known). */
  version: string | null
}

/** The URL path segment of each invoice type on the documents endpoint. */
function documentSegment(invoiceType: InvoiceType): 'sale' | 'purchase' | 'proforma' {
  return invoiceType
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

// ── Scope (the signed-in user — records are user-scoped; mandate §26) ───────

/** The current cache scope: the signed-in user's id ('' when unresolved). */
let pdfScope = ''

/**
 * Set the cache scope from the session. An OBSERVED identity transition
 * (user → different user, or user → signed out) clears every cache: the
 * memory map and the whole IndexedDB store. The initial resolution
 * ('' → user) preserves that user's persisted artifacts from their
 * previous session (records are scope-keyed; no other scope can ever read
 * them — key isolation is the boundary, the explicit clear is hygiene).
 */
export function setInvoicePdfScope(userId: string | null | undefined): void {
  const next = userId ?? ''
  if (next === pdfScope) return
  const hadUser = pdfScope !== ''
  pdfScope = next
  if (hadUser || next === '') {
    // Identity transition (account switch or sign-out): drop everything.
    memoryCache.clear()
    latestVersions.clear()
    void pdfCacheClear()
  }
}

// ── Cache (memory — exact-version entries + the per-document newest) ────────

interface CachedInvoicePdf {
  blob: Blob
  billNumber: string
  version: string
}

/**
 * The in-memory PDF cache — survives route navigation and unmounts within
 * the session (second open of the same invoice). Keyed by
 * scope+type+id+VERSION so an entry can only ever answer the exact
 * version it was rendered under.
 */
const memoryCache = new Map<string, CachedInvoicePdf>()

/** The newest cached version per document (the version-less quick-action path). */
const latestVersions = new Map<string, string>()

function versionedKey(invoiceType: InvoiceType, invoiceId: string, version: string): string {
  return `${pdfScope}:${invoiceType}:${invoiceId}:${version}`
}

function documentKey(invoiceType: InvoiceType, invoiceId: string): string {
  return `${pdfScope}:${invoiceType}:${invoiceId}`
}

/** Clear the cached invoice PDFs (memory). The persistent store is cleared by scope transitions. */
export function clearInvoicePdfCache(): void {
  memoryCache.clear()
  latestVersions.clear()
}

// ── The pipeline ─────────────────────────────────────────────────────────────

/** In-flight acquisition dedupe (same document + same version/intent). */
const inFlight = new Map<string, Promise<BuiltInvoicePdf>>()

/**
 * Fetch an invoice PDF through the ONE acquisition ladder. All client PDF
 * actions (viewer, download, print, share) route through here so they can
 * never drift apart.
 */
export function buildInvoicePdf(
  invoiceId: string,
  invoiceType: InvoiceType,
  options: BuildInvoicePdfOptions = {},
): Promise<BuiltInvoicePdf> {
  const force = options.force === true
  const version = options.version ?? ''
  const flightKey = `${force ? 'force' : 'auto'}:${documentKey(invoiceType, invoiceId)}:${version}`
  const existing = inFlight.get(flightKey)
  if (existing) return existing

  const run = acquireInvoicePdf(invoiceId, invoiceType, version, force).finally(() => {
    inFlight.delete(flightKey)
  })
  inFlight.set(flightKey, run)
  return run
}

async function acquireInvoicePdf(
  invoiceId: string,
  invoiceType: InvoiceType,
  version: string,
  force: boolean,
): Promise<BuiltInvoicePdf> {
  perfIncrement('pipelineRuns')

  if (!force && version) {
    // AUTHORITATIVE VERSION (the detail response's document.version): the
    // version itself is the freshness proof — an exact-version hit is
    // always current. Memory first, then the persistent store.
    const memEntry = memoryCache.get(versionedKey(invoiceType, invoiceId, version))
    if (memEntry) {
      perfIncrement('memoryHits')
      perfMark('cache-hit-mem')
      return { blob: memEntry.blob, billNumber: memEntry.billNumber, cached: true, version: memEntry.version }
    }
    perfIncrement('misses')
    perfMark('cache-miss')
    if (pdfScope) {
      const record = await pdfCacheGet(pdfScope, invoiceType, invoiceId, version)
      if (record) {
        perfIncrement('idbHits')
        perfMark('cache-hit-idb')
        promoteToMemory(record)
        await pdfCacheTouch(record)
        return { blob: record.blob, billNumber: record.billNumber, cached: true, version: record.version }
      }
    }
  } else if (!force) {
    // NO VERSION (list-row quick actions): the newest cached artifact is
    // only a CANDIDATE — it must be proven current through the server's
    // ETag (304 → serve it; 200 → the fresh document replaces it). A
    // cached artifact is never served unvalidated.
    perfIncrement('misses')
    perfMark('cache-miss')
    const cached = await newestCachedArtifact(invoiceType, invoiceId)
    if (cached) {
      const fresh = await fetchAndStore(invoiceId, invoiceType, cached.version)
      if (fresh) return fresh
      // 304 Not Modified: the cached artifact IS the current document.
      perfIncrement('idbHits')
      perfMark('cache-hit-idb')
      return { blob: cached.blob, billNumber: cached.billNumber, cached: true, version: cached.version }
    }
  } else {
    perfIncrement('misses')
    perfMark('cache-miss')
  }

  // Network (unconditional — nothing cached to revalidate, or force). No
  // If-None-Match is sent: there is no cached artifact to fall back on, so
  // a 304 would be unanswerable; the bytes are required.
  perfIncrement('generationRuns')
  perfMark('gen-start')
  const fetched = await fetchAndStore(invoiceId, invoiceType, null)
  perfMark('gen-end')
  if (!fetched) {
    // Unreachable by construction: no validator was sent, so the server
    // never answers 304. Guard for type honesty.
    throw new Error('Unexpected not-modified without a cached artifact.')
  }
  return fetched
}

/**
 * The newest cached artifact for a document (memory latest → IndexedDB
 * latest) — the ETag-revalidation candidate for the version-less path.
 */
async function newestCachedArtifact(
  invoiceType: InvoiceType,
  invoiceId: string,
): Promise<{ blob: Blob; billNumber: string; version: string } | null> {
  const memVersion = latestVersions.get(documentKey(invoiceType, invoiceId))
  if (memVersion) {
    const entry = memoryCache.get(versionedKey(invoiceType, invoiceId, memVersion))
    if (entry) return entry
  }
  if (!pdfScope) return null
  const record = await pdfCacheLatestFor(pdfScope, invoiceType, invoiceId)
  if (!record) return null
  promoteToMemory(record)
  await pdfCacheTouch(record)
  return { blob: record.blob, billNumber: record.billNumber, version: record.version }
}

/**
 * The one network acquisition. `revalidateVersion` — when provided — sends
 * the cached artifact's version as If-None-Match: a 304 answer returns
 * null (the caller serves its cached artifact; zero PDF bytes moved) and
 * a 200 returns the fresh document. Without a validator the download is
 * unconditional (a 304 cannot occur). The result is stored in both caches
 * under the SERVER-issued version, and obsolete versions of the document
 * are removed asynchronously.
 */
async function fetchAndStore(
  invoiceId: string,
  invoiceType: InvoiceType,
  revalidateVersion: string | null,
): Promise<BuiltInvoicePdf | null> {
  const result = await apiDownloadDocument(
    `/api/documents/${documentSegment(invoiceType)}/${encodeURIComponent(invoiceId)}`,
    revalidateVersion ? { ifNoneMatch: `"${revalidateVersion}"` } : {},
  )
  if (result === 'not-modified') return null

  const billNumber = billNumberFromFilename(result.filename, invoiceType)
  const version = result.version ?? revalidateVersion ?? ''
  const entry: CachedInvoicePdf = { blob: result.blob, billNumber, version }
  // A degraded render (configured branding temporarily unavailable) must
  // never become the canonical cached artifact for this version: skip
  // every cache write — the next acquisition re-fetches and, once the
  // branding asset is reachable again, the branded render is cached.
  if (version && !result.brandingDegraded) {
    memoryCache.set(versionedKey(invoiceType, invoiceId, version), entry)
    latestVersions.set(documentKey(invoiceType, invoiceId), version)
    if (pdfScope) {
      const record: PdfCacheRecord = {
        scope: pdfScope,
        kind: invoiceType,
        id: invoiceId,
        version,
        blob: result.blob,
        byteSize: result.blob.size,
        cachedAt: Date.now(),
        lastAccessedAt: Date.now(),
        billNumber,
      }
      void pdfCachePut(record)
        .then(() => {
          // Hygiene only — correctness never depends on these.
          void pdfCacheDeleteObsolete(pdfScope, invoiceType, invoiceId, version)
          void pdfCacheSweep()
        })
        .catch(() => undefined) // the store is fail-open; persistence is best-effort
    }
  }
  return { blob: result.blob, billNumber, cached: false, version: version || null }
}

function promoteToMemory(record: PdfCacheRecord): void {
  const entry: CachedInvoicePdf = { blob: record.blob, billNumber: record.billNumber, version: record.version }
  memoryCache.set(versionedKey(record.kind as InvoiceType, record.id, record.version), entry)
  latestVersions.set(documentKey(record.kind as InvoiceType, record.id), record.version)
}

export async function downloadInvoicePdf(
  invoiceId: string,
  invoiceType: InvoiceType,
  /**
   * The authoritative canonical document version (the detail response's
   * `document.version`). When provided, the artifact is served by
   * EXACT-VERSION lookup (memory → IndexedDB) — zero network once the
   * document viewer has already acquired it. Absent (list-row quick
   * actions), the newest cached artifact is revalidated through the
   * server's ETag.
   */
  version?: string | null,
): Promise<void> {
  const { blob, billNumber } = await buildInvoicePdf(invoiceId, invoiceType, {
    version: version ?? null,
  })
  triggerDownload(blob, invoicePdfFilename(billNumber))
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
