// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * pdfDocumentCache tests — the versioned IndexedDB artifact store against a
 * real (fake) IndexedDB: exact-version serving, latest-for lookups,
 * obsolete-version cleanup, LRU bounds, full clears, and the fail-open
 * contract (a broken/absent IndexedDB never throws).
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_ENTRIES,
  pdfCacheClear,
  pdfCacheDeleteObsolete,
  pdfCacheGet,
  pdfCacheLatestFor,
  pdfCachePut,
  pdfCacheSweep,
  type PdfCacheRecord,
} from './pdfDocumentCache'

function record(
  overrides: Partial<PdfCacheRecord> & { scope: string; kind: string; id: string; version: string },
): PdfCacheRecord {
  const blob = new Blob([`pdf-${overrides.version}`], { type: 'application/pdf' })
  return {
    blob,
    byteSize: blob.size,
    cachedAt: Date.now(),
    lastAccessedAt: Date.now(),
    billNumber: `BILL-${overrides.version}`,
    ...overrides,
  }
}

beforeEach(async () => {
  await pdfCacheClear()
})

afterEach(async () => {
  await pdfCacheClear()
})

describe('pdfDocumentCache', () => {
  it('stores and retrieves by exact scope+kind+id+version', async () => {
    await pdfCachePut(record({ scope: 'user-a', kind: 'sale', id: 'sale-1', version: 'v1' }))
    const hit = await pdfCacheGet('user-a', 'sale', 'sale-1', 'v1')
    expect(hit).not.toBeNull()
    expect(hit?.billNumber).toBe('BILL-v1')
    // Note: fake-indexeddb's structured clone does not reconstruct jsdom
    // Blob instances (real browsers preserve Blobs through IndexedDB by
    // specification) — the artifact identity is what these tests pin.
    expect(hit?.blob).toBeTruthy()
  })

  it('never serves across scopes (user isolation)', async () => {
    await pdfCachePut(record({ scope: 'user-a', kind: 'sale', id: 'sale-1', version: 'v1' }))
    expect(await pdfCacheGet('user-b', 'sale', 'sale-1', 'v1')).toBeNull()
    expect(await pdfCacheGet('user-a', 'purchase', 'sale-1', 'v1')).toBeNull()
    expect(await pdfCacheGet('user-a', 'sale', 'sale-2', 'v1')).toBeNull()
    expect(await pdfCacheGet('user-a', 'sale', 'sale-1', 'v2')).toBeNull()
  })

  it('latest-for returns the most recently cached version', async () => {
    const older = record({ scope: 'u', kind: 'sale', id: 's1', version: 'v1' })
    older.cachedAt = 1000
    const newer = record({ scope: 'u', kind: 'sale', id: 's1', version: 'v2' })
    newer.cachedAt = 2000
    await pdfCachePut(older)
    await pdfCachePut(newer)
    const latest = await pdfCacheLatestFor('u', 'sale', 's1')
    expect(latest?.version).toBe('v2')
    expect(await pdfCacheLatestFor('u', 'sale', 'missing')).toBeNull()
  })

  it('deleteObsolete removes every other version of the document', async () => {
    await pdfCachePut(record({ scope: 'u', kind: 'sale', id: 's1', version: 'v1' }))
    await pdfCachePut(record({ scope: 'u', kind: 'sale', id: 's1', version: 'v2' }))
    await pdfCachePut(record({ scope: 'u', kind: 'sale', id: 's1', version: 'v3' }))
    await pdfCachePut(record({ scope: 'u', kind: 'sale', id: 'other', version: 'v1' }))
    await pdfCacheDeleteObsolete('u', 'sale', 's1', 'v3')
    expect(await pdfCacheGet('u', 'sale', 's1', 'v1')).toBeNull()
    expect(await pdfCacheGet('u', 'sale', 's1', 'v2')).toBeNull()
    expect(await pdfCacheGet('u', 'sale', 's1', 'v3')).not.toBeNull()
    // Other documents untouched.
    expect(await pdfCacheGet('u', 'sale', 'other', 'v1')).not.toBeNull()
  })

  it('sweep evicts least-recently-used entries beyond the bounds', async () => {
    const total = MAX_ENTRIES + 5
    for (let i = 0; i < total; i++) {
      const r = record({ scope: 'u', kind: 'sale', id: `s${i}`, version: 'v1' })
      r.lastAccessedAt = 1000 + i // ascending access times: s0 is the LRU victim
      await pdfCachePut(r)
    }
    await pdfCacheSweep()
    // The oldest-accessed entries are gone; the newest survive.
    expect(await pdfCacheGet('u', 'sale', 's0', 'v1')).toBeNull()
    expect(await pdfCacheGet('u', 'sale', 's1', 'v1')).toBeNull()
    expect(await pdfCacheGet('u', 'sale', `s${total - 1}`, 'v1')).not.toBeNull()
    expect(await pdfCacheGet('u', 'sale', `s${total - MAX_ENTRIES}`, 'v1')).not.toBeNull()
  })

  it('clear removes every record (identity transitions)', async () => {
    await pdfCachePut(record({ scope: 'user-a', kind: 'sale', id: 's1', version: 'v1' }))
    await pdfCachePut(record({ scope: 'user-b', kind: 'purchase', id: 'p1', version: 'v1' }))
    await pdfCacheClear()
    expect(await pdfCacheGet('user-a', 'sale', 's1', 'v1')).toBeNull()
    expect(await pdfCacheGet('user-b', 'purchase', 'p1', 'v1')).toBeNull()
  })

  it('fails open when IndexedDB is unavailable', async () => {
    // A FRESH module instance with no IndexedDB global: every operation
    // resolves (null / no-op) instead of throwing — the acquisition layer
    // falls back to the network and viewing is never broken.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const saved = (globalThis as any).indexedDB
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(globalThis as any).indexedDB = undefined
    vi.resetModules()
    const fresh = await import('./pdfDocumentCache')
    await expect(
      fresh.pdfCachePut(record({ scope: 'fresh', kind: 'sale', id: 'x', version: 'v' })),
    ).resolves.toBeUndefined()
    await expect(fresh.pdfCacheGet('fresh', 'sale', 'x', 'v')).resolves.toBeNull()
    await expect(fresh.pdfCacheLatestFor('fresh', 'sale', 'x')).resolves.toBeNull()
    await expect(fresh.pdfCacheSweep()).resolves.toBeUndefined()
    await expect(fresh.pdfCacheClear()).resolves.toBeUndefined()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(globalThis as any).indexedDB = saved
  })
})
