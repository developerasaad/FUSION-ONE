// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * durable-cache — the durable document-artifact tier of the mobile
 * application (NATIVE VARIANT: the app-private FILE store).
 *
 * The acquisition DISCIPLINE is the web pipeline's (memory → in-flight
 * dedupe → durable cache → network + ETag revalidation); on a native
 * device the durable tier is the app-private document store under
 * `Paths.document` (the OS's own per-application persistent area —
 * IndexedDB does not exist on the platform). This batch installs
 * expo-file-system and implements the store the previous build's
 * next-build requirement specified: ONE artifact file per (scope, kind,
 * id, version) plus a small JSON index for the metadata (byte size,
 * cachedAt, lastAccessedAt, billNumber), with the SAME bounds the web
 * variant keeps and LRU-by-lastAccessedAt eviction.
 *
 * Robustness contract (identical to the web store):
 *   - EVERY operation is fail-open: a broken/partial store never breaks
 *     viewing — the ladder falls through to the network.
 *   - Exact-version identity is the safety model: a cached artifact is
 *     only ever returned for the exact backend-issued version it was
 *     stored under; obsolete-version files are hygiene-deleted.
 *   - Scope transitions clear the whole store (account switch /
 *     sign-out) — cached business documents never outlive their
 *     authorization scope.
 *   - The blob returned to the ladder is reconstructed from the stored
 *     FILE's exact bytes (byte-precise reads/writes — no base64, no
 *     client-side PDF regeneration).
 */
import { Directory, File, Paths } from 'expo-file-system'

import type { DocumentDurableRecord } from './durable-cache-types'
import { clearDeliveryFiles } from './native-file'

export type { DocumentDurableRecord }

/** True on native — the file store backs the acquisition ladder. */
export const DOCUMENT_DURABLE_CACHE_AVAILABLE = true

// ── The store layout ────────────────────────────────────────────────────────

/** The app-private store directory name under the document directory. */
const STORE_DIR_NAME = 'fusion-one-documents'
/** The metadata index file (the single JSON list of records). */
const INDEX_FILE_NAME = 'index.json'
/** The artifact files' extension. */
const ARTIFACT_EXT = '.pdf'

/** The store bounds — the SAME discipline the web variant keeps
 *  (bounded entries and total bytes; LRU eviction by lastAccessedAt). */
export const MAX_ENTRIES = 200
export const MAX_TOTAL_BYTES = 32 * 1024 * 1024

/** One persisted entry: the record metadata + its artifact file. */
interface StoredEntry {
  record: Omit<DocumentDurableRecord, 'blob'>
}

/** The store directory (created idempotently, fail-open on any error). */
function storeDir(): Directory | null {
  try {
    const dir = new Directory(Paths.document, STORE_DIR_NAME)
    if (!dir.exists) dir.create({ idempotent: true })
    return dir
  } catch {
    return null
  }
}

/** A file-system-safe segment (scope ids and versions are already
 *  conservative, but the store must never trust them blindly). */
function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '_')
  return cleaned.length > 0 ? cleaned.slice(0, 64) : 'x'
}

/** The artifact file name for one exact-version entry. */
function artifactFileName(scope: string, kind: string, id: string, version: string): string {
  return `${safeSegment(scope)}-${safeSegment(kind)}-${safeSegment(id)}-${safeSegment(version)}${ARTIFACT_EXT}`
}

/** Read the whole index (fail-open to empty). */
function readIndex(dir: Directory): StoredEntry[] {
  try {
    const indexFile = new File(dir, INDEX_FILE_NAME)
    if (!indexFile.exists) return []
    const parsed: unknown = JSON.parse(indexFile.textSync())
    if (!Array.isArray(parsed)) return []
    const entries: StoredEntry[] = []
    for (const raw of parsed) {
      if (typeof raw !== 'object' || raw === null) continue
      const record = (raw as Record<string, unknown>)['record']
      if (typeof record !== 'object' || record === null) continue
      const r = record as Record<string, unknown>
      if (
        typeof r['scope'] !== 'string' ||
        typeof r['kind'] !== 'string' ||
        typeof r['id'] !== 'string' ||
        typeof r['version'] !== 'string' ||
        typeof r['billNumber'] !== 'string' ||
        typeof r['byteSize'] !== 'number' ||
        typeof r['cachedAt'] !== 'number' ||
        typeof r['lastAccessedAt'] !== 'number'
      ) {
        continue
      }
      entries.push({ record: { ...r, byteSize: r['byteSize'], cachedAt: r['cachedAt'], lastAccessedAt: r['lastAccessedAt'] } as unknown as Omit<DocumentDurableRecord, 'blob'> })
    }
    return entries
  } catch {
    return []
  }
}

/** Write the whole index (fail-open — persistence is best-effort). */
function writeIndex(dir: Directory, entries: StoredEntry[]): void {
  try {
    new File(dir, INDEX_FILE_NAME).write(JSON.stringify(entries))
  } catch {
    // Fail-open: the store degrades to a miss; the ladder re-fetches.
  }
}

/** Mutate the index through a read-transform-write (single-flight per
 *  operation; the artifact ladder itself dedupes concurrent writers). */
async function withIndex(
  transform: (entries: StoredEntry[]) => StoredEntry[] | Promise<StoredEntry[]>,
): Promise<void> {
  const dir = storeDir()
  if (dir == null) return
  const entries = readIndex(dir)
  const next = await transform(entries)
  writeIndex(dir, next)
}

/** The record for an entry whose artifact file still exists. */
async function recordFor(entry: StoredEntry, dir: Directory): Promise<DocumentDurableRecord | null> {
  try {
    const file = new File(dir, artifactFileName(entry.record.scope, entry.record.kind, entry.record.id, entry.record.version))
    if (!file.exists) return null
    // The blob is reconstructed from the STORED FILE's exact bytes —
    // byte-precise, never a regeneration, never a stale substitute.
    const bytes = await file.bytes()
    const blob = new Blob([bytes])
    if (blob.size !== entry.record.byteSize) return null // integrity mismatch → miss
    return { ...entry.record, blob }
  } catch {
    return null
  }
}

/** Exact-version lookup. ALWAYS a miss on any failure (fail-open). */
export async function durableCacheGet(
  scope: string,
  kind: string,
  id: string,
  version: string,
): Promise<DocumentDurableRecord | null> {
  const dir = storeDir()
  if (dir == null) return null
  const entry = readIndex(dir).find(
    (e) =>
      e.record.scope === scope &&
      e.record.kind === kind &&
      e.record.id === id &&
      e.record.version === version,
  )
  if (entry == null) return null
  const record = await recordFor(entry, dir)
  if (record == null) return null
  // The read itself promotes the LRU clock (fire-and-forget).
  const now = Date.now()
  void withIndex((entries) =>
    entries.map((e) =>
      sameKey(e.record, entry.record) ? { record: { ...e.record, lastAccessedAt: now } } : e,
    ),
  )
  return record
}

function sameKey(
  a: { scope: string; kind: string; id: string; version: string },
  b: { scope: string; kind: string; id: string; version: string },
): boolean {
  return a.scope === b.scope && a.kind === b.kind && a.id === b.id && a.version === b.version
}

/** The newest cached artifact for a document — null on any failure. */
export async function durableCacheLatestFor(
  scope: string,
  kind: string,
  id: string,
): Promise<DocumentDurableRecord | null> {
  const dir = storeDir()
  if (dir == null) return null
  const candidates = readIndex(dir)
    .filter((e) => e.record.scope === scope && e.record.kind === kind && e.record.id === id)
    .sort((a, b) => b.record.cachedAt - a.record.cachedAt)
  for (const entry of candidates) {
    const record = await recordFor(entry, dir)
    if (record != null) return record
  }
  return null
}

/** Store one artifact: the exact bytes into its version-keyed file + the
 *  index record (fail-open — a failed store is only a future miss). */
export async function durableCachePut(record: DocumentDurableRecord): Promise<void> {
  const dir = storeDir()
  if (dir == null) return
  try {
    const file = new File(
      dir,
      artifactFileName(record.scope, record.kind, record.id, record.version),
    )
    file.write(new Uint8Array(await record.blob.arrayBuffer()))
    await withIndex((entries) => {
      // Replace any same-key record (an exact-version re-store refreshes it).
      const next = entries.filter((e) => !sameKey(e.record, record))
      next.push({
        record: {
          scope: record.scope,
          kind: record.kind,
          id: record.id,
          version: record.version,
          byteSize: record.byteSize,
          cachedAt: record.cachedAt,
          lastAccessedAt: record.lastAccessedAt,
          billNumber: record.billNumber,
        },
      })
      return next
    })
    await sweepAfterStore()
  } catch {
    // Fail-open by contract.
  }
}

/** Delete every OTHER version of one document (hygiene; fail-open). */
export async function durableCacheDeleteObsolete(
  scope: string,
  kind: string,
  id: string,
  keepVersion: string,
): Promise<void> {
  const dir = storeDir()
  if (dir == null) return
  try {
    const entries = readIndex(dir)
    const obsolete = entries.filter(
      (e) =>
        e.record.scope === scope &&
        e.record.kind === kind &&
        e.record.id === id &&
        e.record.version !== keepVersion,
    )
    if (obsolete.length === 0) return
    const keep = entries.filter((e) => !obsolete.includes(e))
    writeIndex(dir, keep)
    for (const entry of obsolete) {
      try {
        const file = new File(
          dir,
          artifactFileName(entry.record.scope, entry.record.kind, entry.record.id, entry.record.version),
        )
        if (file.exists) file.delete()
      } catch {
        // Hygiene only.
      }
    }
  } catch {
    // Fail-open by contract.
  }
}

/** Bounded-store LRU hygiene over both bounds (fail-open). */
export async function durableCacheSweep(): Promise<void> {
  const dir = storeDir()
  if (dir == null) return
  try {
    await sweep(dir)
  } catch {
    // Fail-open by contract.
  }
}

/** The sweep itself — evict least-recently-used entries (and their files)
 *  until both bounds hold; the newest version of a document is protected
 *  exactly like the web store protects it. */
async function sweep(dir: Directory): Promise<StoredEntry[]> {
  const entries = readIndex(dir)

  // The TRUE newest version per document (scope,kind,id) by cachedAt —
  // the version-less revalidation candidate the ladder protects.
  const docKey = (e: StoredEntry): string =>
    `${e.record.scope}:${e.record.kind}:${e.record.id}`
  const newestVersion = new Map<string, string>()
  for (const e of entries) {
    const key = docKey(e)
    const current = newestVersion.get(key)
    if (current == null) {
      newestVersion.set(key, e.record.version)
      continue
    }
    const currentEntry = entries.find((x) => x.record.version === current && docKey(x) === key)
    if (currentEntry == null || e.record.cachedAt > currentEntry.record.cachedAt) {
      newestVersion.set(key, e.record.version)
    }
  }
  const isProtected = (e: StoredEntry): boolean =>
    newestVersion.get(docKey(e)) === e.record.version

  const totalBytes = (list: StoredEntry[]): number => list.reduce((sum, e) => sum + e.record.byteSize, 0)

  const orderEntries = (list: StoredEntry[]): StoredEntry[] =>
    [...list].sort((a, b) => a.record.lastAccessedAt - b.record.lastAccessedAt)

  let survivors = entries
  // First pass — evict the least-recently-used NON-newest entries.
  for (const entry of orderEntries(survivors)) {
    if (survivors.length <= MAX_ENTRIES && totalBytes(survivors) <= MAX_TOTAL_BYTES) break
    if (isProtected(entry)) continue
    survivors = survivors.filter((e) => e !== entry)
    void deleteArtifactFile(dir, entry)
  }
  // Second pass — still over a bound: evict the least-recently-used
  // newest-entries (the network answers any later request).
  for (const entry of orderEntries(survivors)) {
    if (survivors.length <= MAX_ENTRIES && totalBytes(survivors) <= MAX_TOTAL_BYTES) break
    survivors = survivors.filter((e) => e !== entry)
    void deleteArtifactFile(dir, entry)
  }

  writeIndex(dir, survivors)
  return survivors
}

/** The post-put sweep hook (the same hygiene the web store runs). */
async function sweepAfterStore(): Promise<void> {
  const dir = storeDir()
  if (dir == null) return
  await sweep(dir)
}

function deleteArtifactFile(dir: Directory, entry: StoredEntry): void {
  try {
    const file = new File(
      dir,
      artifactFileName(entry.record.scope, entry.record.kind, entry.record.id, entry.record.version),
    )
    if (file.exists) file.delete()
  } catch {
    // Hygiene only.
  }
}

/** Touch the access clock (the LRU promotion; fail-open). */
export async function durableCacheTouch(record: DocumentDurableRecord): Promise<void> {
  const now = Date.now()
  await withIndex((entries) =>
    entries.map((e) =>
      sameKey(e.record, record) ? { record: { ...e.record, lastAccessedAt: now } } : e,
    ),
  )
}

/** Clear the whole durable store (scope transition; fail-open). The
 *  delivery store (the transport hand-off files) clears at the SAME
 *  boundary — a stale hand-off must not outlive its session scope. */
export async function durableCacheClear(): Promise<void> {
  const dir = storeDir()
  if (dir == null) return
  try {
    if (dir.exists) dir.delete()
  } catch {
    // Fail-open: the OS sandbox confines the files; a stale store never
    // leaks across accounts (scope-keyed paths + this best-effort clear).
  }
  clearDeliveryFiles()
}
