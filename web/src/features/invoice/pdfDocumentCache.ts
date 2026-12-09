// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * pdfDocumentCache — the versioned IndexedDB store for generated invoice
 * PDF blobs (the ONE persistent document-artifact cache; mandate §22–§26).
 *
 * What persists here — and ONLY here — is the rendered PDF artifact plus
 * the minimal cache metadata needed to serve it again safely:
 *
 *   scope (the signed-in user id) · kind · document id · version
 *   · the PDF Blob · byte size · cachedAt · lastAccessedAt
 *
 * The version is the backend-issued canonical document version (the detail
 * response's `document.version` / the PDF's X-Document-Version). Exact-
 * version keying is the entire safety model:
 *
 *   - a cached PDF is only ever served for the EXACT version the caller
 *     asked for — an older version can never be presented as current;
 *   - a changed document resolves to a DIFFERENT version and therefore a
 *     different key — no invalidation guesswork, no staleness window;
 *   - records are user-scoped, so another account can never reuse them;
 *     identity changes clear the whole store.
 *
 * Robustness rules (cache failure must never break document viewing):
 *   - every operation is fail-open: errors resolve to "miss"/no-op and the
 *     acquisition layer falls back to the network;
 *   - the store is bounded (entry count + total bytes) with LRU eviction
 *     by lastAccessedAt; a full quota is just a failed put — nothing else;
 *   - obsolete versions of a document are deleted asynchronously after a
 *     newer version has been safely stored; correctness never depends on
 *     that cleanup succeeding.
 */

/** The persisted record. `key` fields mirror the IndexedDB key path. */
export interface PdfCacheRecord {
  /** User/security scope — the signed-in user's id (never shared across accounts). */
  scope: string
  /** Document kind ('sale' | 'purchase' | 'proforma'). */
  kind: string
  /** Business object id. */
  id: string
  /** The backend-issued canonical document version this blob was rendered under. */
  version: string
  /** The rendered PDF bytes. */
  blob: Blob
  /** Byte size of the blob (denormalized for bound checks without reading the blob). */
  byteSize: number
  /** When this artifact was first cached (epoch ms). */
  cachedAt: number
  /** Last time this artifact served a request (epoch ms) — the LRU clock. */
  lastAccessedAt: number
  /** The canonical filename (bill number + .pdf) for Save/Share on cache hits. */
  billNumber: string
}

/** Bounded store: at most this many artifacts … */
export const MAX_ENTRIES = 200
/** … and at most this many total PDF bytes (32 MB). */
export const MAX_TOTAL_BYTES = 32 * 1024 * 1024

const DB_NAME = 'fusionone-pdf-cache'
const DB_VERSION = 1
const STORE = 'pdfs'

/** A lazily-opened database handle; null when IndexedDB is unavailable. */
let dbPromise: Promise<IDBDatabase | null> | null = null

function openDatabase(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null)
      return
    }
    let request: IDBOpenDBRequest
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch {
      resolve(null)
      return
    }
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: ['scope', 'kind', 'id', 'version'] })
        // For obsolete-version sweeps and latest-version lookups.
        store.createIndex('by_document', ['scope', 'kind', 'id'])
        // For LRU sweeps.
        store.createIndex('by_last_access', 'lastAccessedAt')
      }
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
  return dbPromise
}

function requestAsPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T | null> {
  const db = await openDatabase()
  if (!db) return null
  try {
    const tx = db.transaction(STORE, mode)
    const result = await run(tx.objectStore(STORE))
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
    })
    return result
  } catch {
    return null // fail-open: a broken cache must never break viewing
  }
}

/** Exact-version lookup: the artifact for THIS version, or null. */
export async function pdfCacheGet(
  scope: string,
  kind: string,
  id: string,
  version: string,
): Promise<PdfCacheRecord | null> {
  const hit = await withStore('readonly', (store) =>
    requestAsPromise(
      store.get([scope, kind, id, version]) as IDBRequest<PdfCacheRecord | undefined>,
    ),
  )
  return hit ?? null
}

/** The most recently cached artifact for a document (any version) — the ETag path's validator source. */
export async function pdfCacheLatestFor(
  scope: string,
  kind: string,
  id: string,
): Promise<PdfCacheRecord | null> {
  const records = await withStore('readonly', (store) =>
    requestAsPromise(
      store.index('by_document').getAll([scope, kind, id]) as IDBRequest<PdfCacheRecord[]>,
    ),
  )
  if (!records || records.length === 0) return null
  return records.reduce((newest, r) => (r.cachedAt > newest.cachedAt ? r : newest))
}

/** Store one artifact (fail-open; quota errors are just misses). */
export async function pdfCachePut(record: PdfCacheRecord): Promise<void> {
  await withStore('readwrite', (store) => {
    store.put(record)
    return Promise.resolve()
  })
}

/** Delete every OTHER version of one document (async hygiene after a new version is safely stored). */
export async function pdfCacheDeleteObsolete(
  scope: string,
  kind: string,
  id: string,
  keepVersion: string,
): Promise<void> {
  await withStore('readwrite', async (store) => {
    const records = (await requestAsPromise(
      store.index('by_document').getAll([scope, kind, id]) as IDBRequest<PdfCacheRecord[]>,
    )) ?? []
    for (const r of records) {
      if (r.version !== keepVersion) store.delete([r.scope, r.kind, r.id, r.version])
    }
  })
}

/** Bounded-store hygiene: LRU eviction by lastAccessedAt over both bounds. */
export async function pdfCacheSweep(): Promise<void> {
  await withStore('readwrite', async (store) => {
    const all = (await requestAsPromise(store.getAll() as IDBRequest<PdfCacheRecord[]>)) ?? []
    if (all.length <= MAX_ENTRIES) {
      const total = all.reduce((sum, r) => sum + r.byteSize, 0)
      if (total <= MAX_TOTAL_BYTES) return
    }
    const ordered = [...all].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt)
    let entries = all.length
    let bytes = all.reduce((sum, r) => sum + r.byteSize, 0)
    for (const victim of ordered) {
      if (entries <= MAX_ENTRIES && bytes <= MAX_TOTAL_BYTES) break
      store.delete([victim.scope, victim.kind, victim.id, victim.version])
      entries -= 1
      bytes -= victim.byteSize
    }
  })
}

/** Touch the access clock (LRU); fail-open by design. */
export async function pdfCacheTouch(record: PdfCacheRecord): Promise<void> {
  await withStore('readwrite', (store) => {
    store.put({ ...record, lastAccessedAt: Date.now() })
    return Promise.resolve()
  })
}

/**
 * Clear the persistent PDF cache entirely — sign-out / account switch
 * (cached documents are user-scoped and must never survive an identity
 * transition). Fail-open: a failed clear is a hygiene issue, not a
 * security boundary (records are keyed by scope and a different account
 * can never read another scope's entries).
 */
export async function pdfCacheClear(): Promise<void> {
  const db = await openDatabase()
  if (!db) return
  try {
    await new Promise<void>((resolve) => {
      const request = db.transaction(STORE, 'readwrite').objectStore(STORE).clear()
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
    })
  } catch {
    // fail-open
  }
}
