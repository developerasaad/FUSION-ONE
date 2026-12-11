// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * durable-cache — the durable document-artifact tier of the mobile
 * application (EXPO WEB VARIANT).
 *
 * On the Expo web verification target the browser IS the platform: the
 * durable tier is the same versioned IndexedDB store the web application
 * keeps (web/src/features/invoice/pdfDocumentCache.ts), ported with the
 * identical discipline — exact-version keying under the backend-issued
 * canonical document version, user-scoped records, fail-open on every
 * operation (a broken store never breaks viewing), bounded by entry count
 * + total bytes with LRU-by-lastAccessedAt eviction, and asynchronous
 * obsolete-version hygiene whose failure never affects correctness. The
 * store name is mobile-scoped ('fusionone-mobile-doc-cache') so it never
 * collides with the web application's store on the same origin.
 *
 * The native variant (durable-cache.ts) implements the same interface over
 * the app-private file store (expo-file-system) — both tiers carry the
 * pipeline's byte-exact Uint8Array artifacts.
 */
import type { DocumentDurableRecord } from './durable-cache-types'

export type { DocumentDurableRecord }

/** True on the web target — the acquisition ladder runs memory → IndexedDB → network. */
export const DOCUMENT_DURABLE_CACHE_AVAILABLE = true

/** Bounded store: at most this many artifacts … */
export const MAX_ENTRIES = 200
/** … and at most this many total PDF bytes (32 MB). */
export const MAX_TOTAL_BYTES = 32 * 1024 * 1024

const DB_NAME = 'fusionone-mobile-doc-cache'
const DB_VERSION = 1
const STORE = 'documents'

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
export async function durableCacheGet(
  scope: string,
  kind: string,
  id: string,
  version: string,
): Promise<DocumentDurableRecord | null> {
  const hit = await withStore('readonly', (store) =>
    requestAsPromise(
      store.get([scope, kind, id, version]) as IDBRequest<DocumentDurableRecord | undefined>,
    ),
  )
  return hit ?? null
}

/** The most recently cached artifact for a document (any version) — the ETag
 *  revalidation path's validator source. */
export async function durableCacheLatestFor(
  scope: string,
  kind: string,
  id: string,
): Promise<DocumentDurableRecord | null> {
  const records = await withStore('readonly', (store) =>
    requestAsPromise(
      store.index('by_document').getAll([scope, kind, id]) as IDBRequest<DocumentDurableRecord[]>,
    ),
  )
  if (!records || records.length === 0) return null
  return records.reduce((newest, r) => (r.cachedAt > newest.cachedAt ? r : newest))
}

/** Store one artifact (fail-open; quota errors are just misses). */
export async function durableCachePut(record: DocumentDurableRecord): Promise<void> {
  await withStore('readwrite', (store) => {
    store.put(record)
    return Promise.resolve()
  })
}

/** Delete every OTHER version of one document (async hygiene after a new
 *  version is safely stored — correctness never depends on it). */
export async function durableCacheDeleteObsolete(
  scope: string,
  kind: string,
  id: string,
  keepVersion: string,
): Promise<void> {
  await withStore('readwrite', async (store) => {
    const records = (await requestAsPromise(
      store.index('by_document').getAll([scope, kind, id]) as IDBRequest<DocumentDurableRecord[]>,
    )) ?? []
    for (const r of records) {
      if (r.version !== keepVersion) store.delete([r.scope, r.kind, r.id, r.version])
    }
  })
}

/** Bounded-store hygiene: LRU eviction by lastAccessedAt over both bounds. */
export async function durableCacheSweep(): Promise<void> {
  await withStore('readwrite', async (store) => {
    const all = (await requestAsPromise(store.getAll() as IDBRequest<DocumentDurableRecord[]>)) ?? []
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
export async function durableCacheTouch(record: DocumentDurableRecord): Promise<void> {
  await withStore('readwrite', (store) => {
    store.put({ ...record, lastAccessedAt: Date.now() })
    return Promise.resolve()
  })
}

/**
 * Clear the persistent store entirely — sign-out / account switch (cached
 * documents are user-scoped and must never survive an identity transition).
 * Fail-open: a failed clear is a hygiene issue, not a security boundary
 * (records are keyed by scope; a different account can never read another
 * scope's entries).
 */
export async function durableCacheClear(): Promise<void> {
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
