// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The invoice PDF acquisition-ladder tests — the mandate §24/§26/§53
 * contract of the ONE document acquisition layer (download.ts):
 *
 *   - exact-version serving (memory → IndexedDB → network);
 *   - a changed version re-fetches; an OLD version is never served as
 *     current;
 *   - version-less acquisitions (list-row quick actions) revalidate the
 *     newest cached artifact through If-None-Match: 304 → serve the cached
 *     artifact with zero PDF bytes; 200 → the fresh document replaces it
 *     and the obsolete versions are cleaned up;
 *   - force bypasses every cache read;
 *   - identity transitions (account switch / sign-out) clear every cache;
 *   - the persistent store is mocked: its own semantics are pinned in
 *     pdfDocumentCache.test.ts against a real (fake) IndexedDB.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type PutRecord = {
  scope: string
  kind: string
  id: string
  version: string
  blob: Blob
  billNumber: string
}

const store = new Map<string, PutRecord>()
const storeKey = (r: { scope: string; kind: string; id: string; version: string }) =>
  `${r.scope}:${r.kind}:${r.id}:${r.version}`

const mocks = vi.hoisted(() => ({
  pdfCacheGet: vi.fn(),
  pdfCacheLatestFor: vi.fn(),
  pdfCachePut: vi.fn(),
  pdfCacheDeleteObsolete: vi.fn(),
  pdfCacheSweep: vi.fn(),
  pdfCacheTouch: vi.fn(),
  pdfCacheClear: vi.fn(),
  apiDownloadDocument: vi.fn(),
}))

vi.mock('./pdfDocumentCache', () => ({
  pdfCacheGet: mocks.pdfCacheGet,
  pdfCacheLatestFor: mocks.pdfCacheLatestFor,
  pdfCachePut: mocks.pdfCachePut,
  pdfCacheDeleteObsolete: mocks.pdfCacheDeleteObsolete,
  pdfCacheSweep: mocks.pdfCacheSweep,
  pdfCacheTouch: mocks.pdfCacheTouch,
  pdfCacheClear: mocks.pdfCacheClear,
}))
vi.mock('@/platform/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/api/client')>()),
  apiDownloadDocument: mocks.apiDownloadDocument,
}))

import {
  buildInvoicePdf,
  clearInvoicePdfCache,
  downloadInvoicePdf,
  setInvoicePdfScope,
} from './download'

function pdfBlob(text: string): Blob {
  return new Blob([text], { type: 'application/pdf' })
}

function networkResponse(version: string, text: string) {
  return {
    blob: pdfBlob(text),
    filename: `BILL-${version}.pdf`,
    version,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  mocks.pdfCacheGet.mockImplementation((scope: string, kind: string, id: string, version: string) =>
    store.get(`${scope}:${kind}:${id}:${version}`) ?? null,
  )
  mocks.pdfCacheLatestFor.mockImplementation((scope: string, kind: string, id: string) => {
    const candidates = [...store.values()].filter((r) => r.scope === scope && r.kind === kind && r.id === id)
    if (candidates.length === 0) return null
    return candidates[candidates.length - 1]
  })
  mocks.pdfCachePut.mockImplementation((r: PutRecord) => {
    store.set(storeKey(r), r)
    return Promise.resolve()
  })
  clearInvoicePdfCache()
  setInvoicePdfScope('user-a')
})

describe('buildInvoicePdf — the acquisition ladder', () => {
  it('version-known miss fetches without a validator and stores under the server version', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    const result = await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    expect(result.cached).toBe(false)
    expect(result.version).toBe('v1')
    expect(result.billNumber).toBe('BILL-v1')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)
    // No If-None-Match: nothing is cached to fall back on.
    const [, options] = mocks.apiDownloadDocument.mock.calls[0]
    expect(options?.ifNoneMatch).toBeUndefined()
    // Stored persistently under the server-issued version.
    await Promise.resolve()
    expect(mocks.pdfCachePut).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'user-a', kind: 'sale', id: 'sale-1', version: 'v1' }),
    )
  })

  it('same version again → memory hit, zero network', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    const second = await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    expect(second.cached).toBe(true)
    expect(second.version).toBe('v1')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)
  })

  it('memory cleared (session restart) + same version → IndexedDB exact-version hit', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    clearInvoicePdfCache() // simulate a fresh session (memory empty, store intact)
    mocks.apiDownloadDocument.mockClear()
    const second = await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    expect(second.cached).toBe(true)
    expect(second.version).toBe('v1')
    expect(mocks.pdfCacheGet).toHaveBeenCalledWith('user-a', 'sale', 'sale-1', 'v1')
    expect(mocks.apiDownloadDocument).not.toHaveBeenCalled()
  })

  it('a changed version re-fetches; the old version is never served as current', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    // The invoice changed: the detail response now carries v2.
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v2', 'pdf-v2'))
    const next = await buildInvoicePdf('sale-1', 'sale', { version: 'v2' })
    expect(next.cached).toBe(false)
    expect(next.version).toBe('v2')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(2)
    // The obsolete versions of the document are cleaned up asynchronously.
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.pdfCacheDeleteObsolete).toHaveBeenCalledWith('user-a', 'sale', 'sale-1', 'v2')
  })

  it('version-less acquisition revalidates the newest cached artifact via ETag (304 → cached bytes)', async () => {
    // Seed: a viewed invoice leaves v1 in both caches.
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    clearInvoicePdfCache() // memory gone; the persistent store answers
    mocks.apiDownloadDocument.mockReset()
    mocks.apiDownloadDocument.mockResolvedValueOnce('not-modified')
    const result = await buildInvoicePdf('sale-1', 'sale') // list-row quick action
    expect(result.cached).toBe(true)
    expect(result.version).toBe('v1')
    expect(result.billNumber).toBe('BILL-v1')
    // The revalidation carried the cached version as If-None-Match.
    expect(mocks.apiDownloadDocument).toHaveBeenCalledWith(
      '/api/documents/sale/sale-1',
      { ifNoneMatch: '"v1"' },
    )
  })

  it('version-less acquisition with a stale cached artifact → 200 replaces it', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    clearInvoicePdfCache()
    mocks.apiDownloadDocument.mockReset()
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v2', 'pdf-v2'))
    const result = await buildInvoicePdf('sale-1', 'sale')
    expect(result.cached).toBe(false)
    expect(result.version).toBe('v2')
    expect(result.billNumber).toBe('BILL-v2')
  })

  it('force bypasses every cache read and replaces the entries', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    mocks.apiDownloadDocument.mockClear()
    mocks.pdfCacheGet.mockClear()
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1-regenerated'))
    const forced = await buildInvoicePdf('sale-1', 'sale', { version: 'v1', force: true })
    expect(forced.cached).toBe(false)
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)
    expect(mocks.pdfCacheGet).not.toHaveBeenCalled()
    // The forced result replaces the normal slot: the next ordinary open
    // is a memory hit on the refreshed document.
    const next = await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    expect(next.cached).toBe(true)
  })

  it('a failed network revalidation never silently serves the cached artifact', async () => {
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    clearInvoicePdfCache()
    mocks.apiDownloadDocument.mockReset()
    mocks.apiDownloadDocument.mockRejectedValueOnce(new Error('network down'))
    await expect(buildInvoicePdf('sale-1', 'sale')).rejects.toThrow('network down')
  })

  it('identity transition (account switch) clears memory and the persistent store', async () => {
    mocks.apiDownloadDocument.mockResolvedValue(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    setInvoicePdfScope('user-b')
    expect(mocks.pdfCacheClear).toHaveBeenCalled()
    // The new scope serves nothing from the previous account: a fresh fetch.
    mocks.apiDownloadDocument.mockClear()
    mocks.pdfCacheGet.mockClear()
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-user-b'))
    const result = await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    expect(result.cached).toBe(false)
    expect(mocks.pdfCacheGet).toHaveBeenCalledWith('user-b', 'sale', 'sale-1', 'v1')
  })

  it('sign-out (scope → null) clears every cache', async () => {
    mocks.apiDownloadDocument.mockResolvedValue(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    setInvoicePdfScope(null)
    expect(mocks.pdfCacheClear).toHaveBeenCalled()
    const after = await buildInvoicePdf('sale-1', 'sale', { version: 'v1' }).catch(() => null)
    expect(after?.cached ?? false).toBe(false)
  })

  it('concurrent identical acquisitions share ONE request (in-flight dedupe)', async () => {
    let resolveDownload!: (value: unknown) => void
    const gate = new Promise((resolve) => {
      resolveDownload = resolve
    })
    mocks.apiDownloadDocument.mockImplementationOnce(() => gate)
    const first = buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    const second = buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    // Wait until the in-flight request has actually started before
    // releasing it (the ladder reaches the network after a cache miss).
    await vi.waitFor(() => expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1))
    resolveDownload(networkResponse('v1', 'pdf-v1'))
    const [a, b] = await Promise.all([first, second])
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)
    expect(a.version).toBe('v1')
    expect(b.version).toBe('v1')
  })
})

describe('downloadInvoicePdf — the Save action', () => {
  it('threads the AUTHORITATIVE version: after the viewer acquired the artifact, Save causes ZERO backend requests', async () => {
    // jsdom lacks URL.createObjectURL (the download anchor needs it).
    URL.createObjectURL = vi.fn(() => 'blob:mock')
    URL.revokeObjectURL = vi.fn()

    // The document viewer acquires the current artifact (ONE request).
    mocks.apiDownloadDocument.mockResolvedValueOnce(networkResponse('v1', 'pdf-v1'))
    await buildInvoicePdf('sale-1', 'sale', { version: 'v1' })
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)

    // Save with the authoritative version: an exact-version memory hit —
    // the SAME artifact, zero additional backend PDF requests.
    await downloadInvoicePdf('sale-1', 'sale', 'v1')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(1)

    // A version-less Save (the list-dropdown path) revalidates via ETag —
    // one conditional request, never an unvalidated cache serve.
    mocks.apiDownloadDocument.mockResolvedValueOnce('not-modified')
    await downloadInvoicePdf('sale-1', 'sale')
    expect(mocks.apiDownloadDocument).toHaveBeenCalledTimes(2)
    expect(mocks.apiDownloadDocument).toHaveBeenLastCalledWith('/api/documents/sale/sale-1', {
      ifNoneMatch: '"v1"',
    })
  })
})
