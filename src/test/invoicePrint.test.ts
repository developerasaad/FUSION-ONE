// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * printInvoicePdf — the PDF.js print adapter's contract (mandate §14):
 *
 *   - Print consumes the EXISTING DocumentArtifact: the ONE acquisition
 *     pipeline (`buildInvoicePdf`) is the only artifact source, exact
 *     version threaded; pdf.js receives the pipeline artifact's bytes and
 *     NOTHING ELSE (no independent fetch, no regeneration, no special
 *     print endpoint, no object URLs at all);
 *   - `window.print()` runs ONLY after EVERY page has rendered;
 *   - the temporary print DOM is print-only: one sheet box per page at the
 *     document's own physical size, canvases rasterized at a bounded print
 *     resolution, and the normal application excluded from the print
 *     output by the adapter's print CSS;
 *   - cleanup runs on every settle path — afterprint, the fallback timer
 *     (engines that never emit afterprint), and every failure — releasing
 *     the DOM, the canvases, and the pdf.js document;
 *   - failures reject with the friendly user-facing message (raw pdf.js
 *     detail stays in the console), so the caller's toast never shows an
 *     engine stack trace.
 *
 * jsdom has no real pdf.js/canvas engine: `pdfjs-dist` is mocked with a
 * controllable fake document (render promises are held until the test
 * resolves them — proving the print() gate), and `window.print` is a spy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ── Mocks ────────────────────────────────────────────────────────────────────

const buildInvoicePdfMock = vi.hoisted(() => vi.fn())
const getDocumentMock = vi.hoisted(() => vi.fn())

vi.mock('@/features/invoice/download', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/invoice/download')>()
  return { ...actual, buildInvoicePdf: buildInvoicePdfMock }
})
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: getDocumentMock,
}))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'pdf-worker.js' }))

import { printInvoicePdf } from '@/features/invoice/print'

// ── Fixtures ─────────────────────────────────────────────────────────────────

/** A4 portrait, in PDF points (pdf.js viewport scale 1). */
const A4: { width: number; height: number } = { width: 595.28, height: 841.89 }

/** Mirrors the adapter's fallback constant (kept local — the adapter's
 *  internals are not part of its public surface). */
const PRINT_FALLBACK_MS = 5_000

function artifact(bytes: string, version: string, billNumber = 'SAL-2027-28-0004') {
  return {
    blob: new Blob([bytes], { type: 'application/pdf' }),
    billNumber,
    cached: true,
    version,
  }
}

/** A controllable fake pdf.js: render promises are held per page until the
 *  test resolves them (the print() gate proof), and every render's canvas +
 *  viewport is recorded. */
interface FakePdf {
  renders: Array<{ canvas: HTMLCanvasElement; viewport: { width: number; height: number } }>
  resolveNextRender: () => void
  pendingRenders: () => number
  timesDestroyed: () => number
}

function fakePdf(
  pages: Array<{ width: number; height: number }>,
  options: { autoResolve?: boolean; rejectRender?: Error } = {},
): FakePdf {
  const renders: FakePdf['renders'] = []
  const resolvers: Array<() => void> = []
  let destroyed = 0
  const doc = {
    numPages: pages.length,
    getPage: (n: number) =>
      Promise.resolve({
        getViewport: ({ scale = 1 }: { scale?: number }) => ({
          width: pages[n - 1].width * scale,
          height: pages[n - 1].height * scale,
        }),
        render: (params: { canvas: HTMLCanvasElement; viewport: { width: number; height: number } }) => {
          renders.push(params)
          const promise =
            options.rejectRender !== undefined
              ? Promise.reject(options.rejectRender)
              : options.autoResolve
                ? Promise.resolve()
                : new Promise<void>((resolve) => resolvers.push(resolve))
          return { promise, cancel: () => undefined }
        },
      }),
  }
  const loadingTask = {
    promise: Promise.resolve(doc),
    destroy: () => {
      destroyed += 1
      return Promise.resolve()
    },
  }
  getDocumentMock.mockImplementation(() => loadingTask)
  return {
    renders,
    resolveNextRender: () => resolvers.shift()?.(),
    pendingRenders: () => resolvers.length,
    timesDestroyed: () => destroyed,
  }
}

/** The single active print root (body's direct child — required by the
 *  adapter's `body > *:not(.fusionone-print-root)` exclusion rule). */
function printRoot(): HTMLDivElement {
  const roots = document.body.querySelectorAll('.fusionone-print-root')
  expect(roots.length, 'exactly one print root').toBe(1)
  return roots[0] as HTMLDivElement
}

function printStyle(): HTMLStyleElement {
  const style = document.getElementById('fusionone-print-style')
  expect(style, 'the print stylesheet is present during the flow').toBeTruthy()
  return style as HTMLStyleElement
}

/** Decodes the byte payload a given getDocument call received. */
async function documentBytesAt(call: number): Promise<string> {
  expect(getDocumentMock).toHaveBeenCalledTimes(call + 1)
  const { data } = getDocumentMock.mock.calls[call][0] as { data: Uint8Array }
  expect(data).toBeInstanceOf(Uint8Array)
  return new TextDecoder().decode(data)
}

// ── Harness ──────────────────────────────────────────────────────────────────

let printSpy: ReturnType<typeof vi.spyOn>
let warnSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
  document.title = ''
  // Defensive stubs — the print path must not use either (no blob URLs).
  URL.createObjectURL = vi.fn()
  URL.revokeObjectURL = vi.fn()
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  buildInvoicePdfMock.mockResolvedValue(artifact('%PDF-1.4 artifact-v1', 'v1'))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('printInvoicePdf — the artifact source (the ONE pipeline)', () => {
  it('consumes the existing DocumentArtifact — pdf.js receives the pipeline artifact bytes (exact version), no object URLs', async () => {
    const pdf = fakePdf([A4])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')

    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('afterprint'))
    await printed

    // The ONE pipeline, exact-version artifact.
    expect(buildInvoicePdfMock).toHaveBeenCalledTimes(1)
    expect(buildInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', { version: 'v1' })
    // pdf.js loaded the ARTIFACT BLOB's bytes — nothing else.
    await expect(documentBytesAt(0)).resolves.toBe('%PDF-1.4 artifact-v1')
    // The print path creates no object URLs — there is no blob-URL
    // lifecycle to manage at all.
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('a version-less target (list dropdown) threads null — the same ONE pipeline, ETag path', async () => {
    const pdf = fakePdf([A4])
    const printed = printInvoicePdf('sale-1', 'sale')
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('afterprint'))
    await printed

    expect(buildInvoicePdfMock).toHaveBeenCalledWith('sale-1', 'sale', { version: null })
  })

  it('a STALE version can never be printed as current — the adapter renders the artifact answered for the asked version', async () => {
    // The ladder's exact-version rule (an older artifact is never served
    // for a newer version) is pinned in download.test.ts; what THIS test
    // pins is that the print adapter renders exactly the artifact the
    // pipeline answered for the asked version — never anything else it may
    // still hold.
    const v1 = fakePdf([A4])
    const first = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(v1.pendingRenders()).toBe(1))
    v1.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('afterprint'))
    await first
    await expect(documentBytesAt(0)).resolves.toBe('%PDF-1.4 artifact-v1')

    // v2 becomes authoritative — the pipeline answers v2's artifact.
    buildInvoicePdfMock.mockResolvedValue(artifact('%PDF-1.4 artifact-v2', 'v2'))
    const v2 = fakePdf([A4])
    const second = printInvoicePdf('sale-1', 'sale', 'v2')
    await vi.waitFor(() => expect(v2.pendingRenders()).toBe(1))
    v2.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(2))
    window.dispatchEvent(new Event('afterprint'))
    await second
    await expect(documentBytesAt(1)).resolves.toBe('%PDF-1.4 artifact-v2')
  })
})

describe('printPdfArtifact — preparation, print DOM, and handover', () => {
  it('invokes window.print() only after EVERY page has rendered', async () => {
    const pdf = fakePdf([A4, A4, A4])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')

    // Page 1 renders; pages 2 and 3 still pending — no print() yet.
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    expect(printSpy).not.toHaveBeenCalled()

    // The LAST page resolves — only now does the dialog open.
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('afterprint'))
    await printed
  })

  it('creates the temporary print DOM — one sheet per page, canvases at bounded 200 DPI, exact physical sizes', async () => {
    const pdf = fakePdf([A4, A4])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))

    // The print root is a DIRECT child of body (the exclusion rule's
    // contract) and carries one sheet box per page, in page order.
    const root = printRoot()
    expect(root.parentElement).toBe(document.body)
    const sheets = root.querySelectorAll('.fusionone-print-page')
    expect(sheets.length).toBe(2)

    // Each sheet is the document's own page size in physical CSS points.
    expect((sheets[0] as HTMLElement).style.width).toBe('595.28pt')
    expect((sheets[0] as HTMLElement).style.height).toBe('841.89pt')

    // Each canvas's backing store is the 200 DPI rasterization
    // (595.28pt × 200/72 = 1653.55 → 1653; 841.89pt × 200/72 = 2338.58 →
    // 2338) while its display size is the exact physical page.
    const firstCanvas = pdf.renders[0].canvas
    expect(firstCanvas.width).toBe(1653)
    expect(firstCanvas.height).toBe(2338)
    expect(firstCanvas.style.width).toBe('595.28pt')
    expect(firstCanvas.style.height).toBe('841.89pt')
    expect(sheets[0].contains(firstCanvas)).toBe(true)

    // The sheet IS the document's own page: @page carries its physical
    // size (A4 → 210.00mm × 297.00mm) with zero printer margins — the
    // PDF's baked-in invoice margins are the only margins.
    const css = printStyle().textContent ?? ''
    expect(css).toContain('@page { size: 210.00mm 297.00mm; margin: 0; }')

    window.dispatchEvent(new Event('afterprint'))
    await printed
  })

  it('excludes the normal application from the print output (print CSS)', async () => {
    const pdf = fakePdf([A4])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))

    const css = printStyle().textContent ?? ''
    // Screen: the print content is hidden…
    expect(css).toContain('.fusionone-print-root { display: none; }')
    // …print: ONLY the print content is visible — the application (and
    // every body-level portal: toasts, dialogs, menus) is excluded.
    expect(css).toContain('body > *:not(.fusionone-print-root) { display: none !important; }')
    expect(css).toContain('.fusionone-print-root { display: block !important; }')
    expect(css).toContain('@media print')
    // Page breaks: one sheet per printed page, no trailing blank sheet.
    expect(css).toContain('break-after: page')
    expect(css).toContain('.fusionone-print-page:last-child')

    window.dispatchEvent(new Event('afterprint'))
    await printed
  })

  it('carries the invoice filename as the dialog title and restores the previous title', async () => {
    document.title = 'FUSION ONE'
    const pdf = fakePdf([A4])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))

    // While the dialog is open, the suggested "Save as PDF" name is the
    // canonical invoice filename.
    expect(document.title).toBe('SAL-2027-28-0004.pdf')

    window.dispatchEvent(new Event('afterprint'))
    await printed
    expect(document.title).toBe('FUSION ONE')
  })

  it('steps the DPI down for long documents (bounded print memory)', async () => {
    // 20 A4 pages at 200 DPI would rasterize ~77M device pixels; the
    // budget (33M) steps the DPI down to 130 (floor(200·√(33M/77.3M))),
    // never below the 100 DPI floor.
    const pdf = fakePdf(Array.from({ length: 20 }, () => A4), { autoResolve: true })
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))

    expect(pdf.renders.length).toBe(20)
    expect(pdf.renders[0].canvas.width).toBe(Math.floor((595.28 * 130) / 72)) // 1074
    expect(pdf.renders[0].canvas.height).toBe(Math.floor((841.89 * 130) / 72)) // 1520
    // The DISPLAY size is still the exact physical page — the step-down
    // only affects raster density, never proportions.
    expect(pdf.renders[0].canvas.style.width).toBe('595.28pt')

    window.dispatchEvent(new Event('afterprint'))
    await printed
  })

  it('a mixed-size page fits its sheet — aspect preserved, never stretched or cropped', async () => {
    // A landscape page inside a portrait-sheet job: scaled DOWN to the
    // sheet width, centered by the sheet box, aspect ratio intact (the
    // expected display size is computed with the same fit math the
    // adapter uses — scale = sheetW/pageW, never upscaling).
    const pdf = fakePdf([A4, { width: 841.89, height: 595.28 }])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))

    const secondCanvas = pdf.renders[1].canvas
    const fitScale = Math.min(1, A4.width / 841.89, A4.height / 595.28)
    expect(secondCanvas.style.width).toBe(`${(841.89 * fitScale).toFixed(2)}pt`)
    expect(secondCanvas.style.height).toBe(`${(595.28 * fitScale).toFixed(2)}pt`)
    // Its raster keeps the page's own aspect (rendered at its own size).
    expect(secondCanvas.width).toBe(Math.floor((841.89 * 200) / 72))
    expect(secondCanvas.height).toBe(Math.floor((595.28 * 200) / 72))

    window.dispatchEvent(new Event('afterprint'))
    await printed
  })
})

describe('printPdfArtifact — cleanup and failure paths', () => {
  it('cleans up after the print flow (afterprint): DOM removed, canvases released, pdf.js document destroyed', async () => {
    const pdf = fakePdf([A4, A4])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    const [canvasA, canvasB] = [pdf.renders[0].canvas, pdf.renders[1].canvas]
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))
    expect(canvasA.width).toBe(1653) // still holding the raster pre-cleanup

    window.dispatchEvent(new Event('afterprint'))
    await printed

    // The temporary print DOM is gone…
    expect(document.getElementById('fusionone-print-style')).toBeNull()
    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(0)
    // …the canvas backing stores are released…
    expect(canvasA.width).toBe(0)
    expect(canvasA.height).toBe(0)
    expect(canvasB.width).toBe(0)
    // …and the pdf.js worker-side document is destroyed.
    expect(pdf.timesDestroyed()).toBe(1)
    expect(printSpy).toHaveBeenCalledTimes(1) // exactly one dialog
  })

  it('the fallback settles and cleans when afterprint never fires', async () => {
    vi.useFakeTimers()
    const pdf = fakePdf([A4], { autoResolve: true })
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')

    // Flush the microtask chain (acquisition → parse → render → print).
    for (let i = 0; i < 50; i++) await Promise.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(printSpy).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(1)

    // afterprint never arrives. One millisecond before the fallback the
    // resources are still alive (no premature cleanup while the dialog
    // could still be consuming them)…
    await vi.advanceTimersByTimeAsync(PRINT_FALLBACK_MS - 1)
    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(1)
    expect(pdf.renders[0].canvas.width).toBe(1653)

    // …then the leak-guard settles the flow and releases everything.
    await vi.advanceTimersByTimeAsync(1)
    await printed
    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(0)
    expect(document.getElementById('fusionone-print-style')).toBeNull()
    expect(pdf.renders[0].canvas.width).toBe(0)
    expect(pdf.timesDestroyed()).toBe(1)
  })

  it('a pdf.js PARSE failure cleans resources and rejects with the friendly message (no engine detail)', async () => {
    getDocumentMock.mockImplementation(() => ({
      promise: Promise.reject(new Error('Invalid PDF structure: xref not found')),
      destroy: () => Promise.resolve(),
    }))

    await expect(printInvoicePdf('sale-1', 'sale', 'v1')).rejects.toThrow(
      'The invoice PDF could not be prepared for printing. Use Save PDF instead.',
    )

    // The technical cause stays in the console, never in the rejection.
    expect(warnSpy).toHaveBeenCalledTimes(1)
    // Nothing leaked and no dialog ever opened.
    expect(printSpy).not.toHaveBeenCalled()
    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(0)
    expect(document.getElementById('fusionone-print-style')).toBeNull()
  })

  it('a pdf.js RENDER failure cleans resources and rejects with the friendly message', async () => {
    const pdf = fakePdf([A4, A4], { rejectRender: new Error('worker render crash') })
    await expect(printInvoicePdf('sale-1', 'sale', 'v1')).rejects.toThrow(
      'The invoice PDF could not be prepared for printing. Use Save PDF instead.',
    )

    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(printSpy).not.toHaveBeenCalled()
    // No print DOM was ever attached (the DOM is built only after every
    // page rendered) and the started canvas was released.
    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(0)
    expect(pdf.renders[0].canvas.width).toBe(0)
    expect(pdf.timesDestroyed()).toBe(1)
  })

  it('replaces stale print-session leftovers (defense in depth)', async () => {
    // A prior session's leftovers that somehow never settled must not
    // leak into the new print output.
    const staleRoot = document.createElement('div')
    staleRoot.className = 'fusionone-print-root'
    const staleStyle = document.createElement('style')
    staleStyle.id = 'fusionone-print-style'
    document.body.append(staleRoot, staleStyle)

    const pdf = fakePdf([A4])
    const printed = printInvoicePdf('sale-1', 'sale', 'v1')
    await vi.waitFor(() => expect(pdf.pendingRenders()).toBe(1))
    pdf.resolveNextRender()
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1))

    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(1)
    expect(printRoot().contains(pdf.renders[0].canvas)).toBe(true)

    window.dispatchEvent(new Event('afterprint'))
    await printed
    expect(document.querySelectorAll('.fusionone-print-root').length).toBe(0)
  })
})
