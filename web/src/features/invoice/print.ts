// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Client-side invoice printing (browser-only) — the PDF.js print adapter.
 *
 * THE ARTIFACT (unchanged): `printInvoicePdf` obtains the PDF through the
 * ONE acquisition ladder (`buildInvoicePdf` in download.ts — memory →
 * in-flight dedupe → IndexedDB → backend, exact-version serving). The
 * print adapter never fetches, regenerates, or caches a PDF itself: once
 * the document viewer has acquired the current artifact, Print runs with
 * ZERO backend PDF requests and prints byte-for-byte the document being
 * previewed. The backend-generated canonical PDF stays the single source
 * of document truth — pdf.js below is only a rendering layer.
 *
 * THE TRANSPORT (why this file exists in its current form): the previous
 * print path handed the artifact to the browser's EMBEDDED PDF VIEWER over
 * a hidden iframe (`iframe.src = blobURL` → `contentWindow.print()`). That
 * integration surface is not stabilizable:
 *   - `contentWindow.print()` is not a standardized API — the embedded
 *     viewer may not expose it, may throw, or may silently no-op (Firefox's
 *     built-in viewer, locked-down engine configurations);
 *   - the iframe `load` event fires while the viewer is still
 *     initializing — printing at that moment produces a BLANK preview, and
 *     any fixed delay is a race, not a handshake;
 *   - `afterprint` is unreliable on subframe windows, and the blob URL
 *     must outlive the viewer's use of it.
 * Instead the adapter now renders the artifact ITSELF, with the
 * application's existing pdf.js capability, into a temporary print-only
 * DOM and invokes `window.print()` on the application window — the
 * standard, engine-neutral print path:
 *
 *   artifact Blob → ArrayBuffer → pdf.js document
 *     → EVERY page rendered to a canvas at a bounded print resolution
 *     → print-only DOM (screen: hidden · @media print: the ONLY content)
 *     → window.print() (the user's own browser/system print dialog)
 *     → cleanup (afterprint + a fallback timer — both idempotent)
 *
 * Print quality: each page canvas is rasterized at ~200 DPI (bounded by a
 * total-pixel budget for long documents) and displayed at its EXACT
 * physical size in CSS points, with `@page { size: …; margin: 0 }` derived
 * from the document's own first page — so an A4 invoice prints at true A4
 * proportions with its baked-in invoice margins, never stretched to a
 * viewport. pdf.js is never exposed to invoice components: the exported
 * surface of this module is exactly `printInvoicePdf`.
 */
import type { InvoiceType } from './types'
import { buildInvoicePdf, invoicePdfFilename } from './download'
import { loadPdfjs } from './pdfjs'

export async function printInvoicePdf(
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
  await printPdfArtifact(blob, invoicePdfFilename(billNumber))
}

// ── Print rendering resolution ───────────────────────────────────────────────

/** PDF units are points; CSS points are the same 1/72in — page boxes can
 *  carry their physical size directly. */
const POINTS_PER_INCH = 72

/**
 * Target print rasterization quality. 200 DPI keeps invoice body text, QR
 * codes and signatures crisp on paper (≈1654×2339 device px per A4 page,
 * ~15 MB of RGBA backing store) while staying far below every target
 * engine's canvas limits. (pdf.js's own print service uses 150 DPI; 200 is
 * the deliberate step up for small invoice typography.)
 */
const PRINT_DPI = 200

/** Floor for the DPI step-down of pathologically long documents — below
 *  this, printed text stops being acceptable; the pixel budget is allowed
 *  to be exceeded instead. */
const PRINT_DPI_FLOOR = 100

/**
 * Total device-pixel budget across ALL rendered pages (≈132 MB of RGBA
 * backing store). Multi-page documents step the DPI down to fit instead of
 * exhausting memory; a typical 1–3 page invoice always prints at full
 * PRINT_DPI.
 */
const MAX_TOTAL_PRINT_PIXELS = 33_000_000

/**
 * Leak-guard for engines that return from `window.print()` without ever
 * emitting `afterprint` (headless runs, embedded configurations). On every
 * supported engine (Chromium/Edge/Firefox/WebView2) `afterprint` fires on
 * dialog dismissal — usually before `print()` even returns — so this timer
 * almost always finds cleanup already done and no-ops (settle/dispose are
 * idempotent). It only ever actually fires when nothing else would clean
 * up.
 */
const PRINT_SETTLE_FALLBACK_MS = 5_000

// ── Print-only DOM (class names are the contract with the print CSS) ────────

const PRINT_ROOT_CLASS = 'fusionone-print-root'
const PRINT_PAGE_CLASS = 'fusionone-print-page'
const PRINT_STYLE_ID = 'fusionone-print-style'

/** pt → mm, 2 decimals (CSS absolute units; used for the `@page` sheet). */
function ptToMm(pt: number): string {
  return ((pt * 25.4) / POINTS_PER_INCH).toFixed(2)
}

/** A physical length in pt, 2 decimals (stable, float-noise-free CSS). */
function pt(value: number): string {
  return `${value.toFixed(2)}pt`
}

/**
 * The print DPI for a job of `pageCount` uniform `sheetW×sheetH` pt pages:
 * PRINT_DPI while the total raster fits the pixel budget, stepped down
 * proportionally (never below the floor) for long documents.
 */
function printDpiFor(sheetW: number, sheetH: number, pageCount: number): number {
  const sheetArea = sheetW * sheetH
  if (!(sheetArea > 0) || !(pageCount >= 1)) return PRINT_DPI
  const pixelsAt = (dpi: number) => pageCount * sheetArea * (dpi / POINTS_PER_INCH) ** 2
  if (pixelsAt(PRINT_DPI) <= MAX_TOTAL_PRINT_PIXELS) return PRINT_DPI
  const fitting = PRINT_DPI * Math.sqrt(MAX_TOTAL_PRINT_PIXELS / pixelsAt(PRINT_DPI))
  return Math.max(PRINT_DPI_FLOOR, Math.floor(fitting))
}

/** Fit a page into the job's sheet box, preserving aspect ratio — never
 *  upscaled, never stretched, never cropped (mixed-size documents). */
function fitToSheet(pageW: number, pageH: number, sheetW: number, sheetH: number): { width: number; height: number } {
  const scale = Math.min(1, sheetW / pageW, sheetH / pageH)
  return { width: pageW * scale, height: pageH * scale }
}

/** Remove any print-session leftovers (a prior print that never settled —
 *  defense in depth; the normal flow always cleans up after itself). */
function removeStalePrintDom(): void {
  document.getElementById(PRINT_STYLE_ID)?.remove()
  for (const el of Array.from(document.getElementsByClassName(PRINT_ROOT_CLASS))) el.remove()
}

/** The print stylesheet — present ONLY while a print flow is active (a
 *  user's own Ctrl+P prints the application normally, unaffected). */
function buildPrintStyle(sheetW: number, sheetH: number): HTMLStyleElement {
  const style = document.createElement('style')
  style.id = PRINT_STYLE_ID
  style.textContent = `
/* FUSION ONE invoice print — active only during a print flow. */
.${PRINT_ROOT_CLASS} { display: none; }
@media print {
  /* The normal application — including every portal (toasts, dialogs,
     menus) — is excluded from the print output: ONLY the rendered
     document pages print. */
  body > *:not(.${PRINT_ROOT_CLASS}) { display: none !important; }
  .${PRINT_ROOT_CLASS} { display: block !important; }
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  .${PRINT_PAGE_CLASS} {
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    overflow: hidden;
    background: #fff;
    page-break-after: always; /* legacy engines */
    break-after: page;
  }
  .${PRINT_PAGE_CLASS}:last-child { page-break-after: auto; break-after: auto; }
  .${PRINT_PAGE_CLASS} canvas { display: block; }
}
/* The sheet IS the document's own first page (e.g. A4 → 210.00mm ×
   297.00mm), so engines that honor @page size print at the intended
   physical proportions with the PDF's baked-in margins. */
@page { size: ${ptToMm(sheetW)}mm ${ptToMm(sheetH)}mm; margin: 0; }
`
  return style
}

/**
 * The print-only DOM: one sheet box per page (the job's sheet size, in
 * physical pt), each carrying the page's canvas displayed at its exact
 * physical size (aspect-preserved fit for mixed-size pages).
 */
function buildPrintRoot(
  pages: Array<{ canvas: HTMLCanvasElement; pageW: number; pageH: number }>,
  sheetW: number,
  sheetH: number,
): HTMLDivElement {
  const root = document.createElement('div')
  root.className = PRINT_ROOT_CLASS
  root.setAttribute('aria-hidden', 'true')
  for (const page of pages) {
    const sheetBox = document.createElement('div')
    sheetBox.className = PRINT_PAGE_CLASS
    sheetBox.style.width = pt(sheetW)
    sheetBox.style.height = pt(sheetH)
    const fit = fitToSheet(page.pageW, page.pageH, sheetW, sheetH)
    page.canvas.style.width = pt(fit.width)
    page.canvas.style.height = pt(fit.height)
    sheetBox.appendChild(page.canvas)
    root.appendChild(sheetBox)
  }
  return root
}

// ── The adapter ──────────────────────────────────────────────────────────────

/**
 * Print-transport adapter — renders the artifact with pdf.js and hands the
 * flow to the browser's native print dialog.
 *
 * Creates NO object URLs (no blob-URL lifecycle to manage), keeps the
 * application DOM untouched, and releases every temporary resource on
 * every settle path (dialog dismissal, engine without afterprint, or
 * failure) — the cleanup is idempotent.
 */
async function printPdfArtifact(blob: Blob, filename: string): Promise<void> {
  removeStalePrintDom()

  let loadingTask: ReturnType<typeof import('pdfjs-dist').getDocument> | null = null
  const canvases: HTMLCanvasElement[] = []
  let printRoot: HTMLDivElement | null = null
  let printStyle: HTMLStyleElement | null = null
  let afterprintHandler: (() => void) | null = null
  let fallbackTimer: number | null = null
  let previousTitle: string | null = null
  let settled = false
  /** Resolved by settle() — the flow's single completion signal. */
  let resolveFlow!: () => void
  const flowDone = new Promise<void>((resolve) => {
    resolveFlow = resolve
  })

  /** Release EVERY temporary resource (idempotent by contract of callers). */
  const dispose = (): void => {
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer)
      fallbackTimer = null
    }
    if (afterprintHandler !== null) {
      window.removeEventListener('afterprint', afterprintHandler)
      afterprintHandler = null
    }
    printStyle?.remove()
    printStyle = null
    printRoot?.remove()
    printRoot = null
    for (const canvas of canvases) {
      // Release the backing store — a multi-page 200 DPI render holds
      // ~15 MB of RGBA per page; never leak it across prints.
      canvas.width = 0
      canvas.height = 0
    }
    canvases.length = 0
    if (loadingTask !== null) {
      // v6: the loading task owns the worker-side document lifecycle.
      void loadingTask.destroy()
      loadingTask = null
    }
    if (previousTitle !== null && document.title !== previousTitle) {
      document.title = previousTitle
    }
    previousTitle = null
  }

  /** The print flow finished (dialog dismissed, or fallback) — normal end. */
  const settle = (): void => {
    if (settled) return
    settled = true
    dispose()
    resolveFlow()
  }

  try {
    const pdfjs = await loadPdfjs()
    // A fresh byte copy — pdf.js transfers the buffer to its worker, and
    // the cached artifact Blob must stay untouched for viewer/Save/Share.
    const bytes = new Uint8Array(await blob.arrayBuffer())
    loadingTask = pdfjs.getDocument({ data: bytes })
    const doc = await loadingTask.promise

    const pageCount = doc.numPages
    if (!Number.isFinite(pageCount) || pageCount < 1) {
      throw new Error('The document has no printable pages.')
    }

    // The first page defines the job's sheet (paper size) for every page.
    const firstPage = await doc.getPage(1)
    const sheet = firstPage.getViewport({ scale: 1 })
    if (!(sheet.width > 0) || !(sheet.height > 0)) {
      throw new Error('The document page has no printable geometry.')
    }
    const dpi = printDpiFor(sheet.width, sheet.height, pageCount)

    // Render EVERY page — print() is invoked only after all of them have
    // painted (page order preserved; a later page can never be blank in
    // the dialog because the dialog opens after its render resolved).
    const pages: Array<{ canvas: HTMLCanvasElement; pageW: number; pageH: number }> = []
    for (let n = 1; n <= pageCount; n++) {
      const page = n === 1 ? firstPage : await doc.getPage(n)
      const base = n === 1 ? sheet : page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: dpi / POINTS_PER_INCH })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      const task = page.render({ canvas, viewport, background: '#ffffff' })
      canvases.push(canvas)
      await task.promise
      pages.push({ canvas, pageW: base.width, pageH: base.height })
    }

    // The print-only DOM + stylesheet (hidden on screen; the only content
    // in print). The document title carries the invoice filename for the
    // dialog's "Save as PDF" suggestion and is restored on cleanup.
    printStyle = buildPrintStyle(sheet.width, sheet.height)
    printRoot = buildPrintRoot(pages, sheet.width, sheet.height)
    previousTitle = document.title
    document.title = filename
    document.body.append(printStyle, printRoot)

    // Hand over to the browser's print dialog on the application window.
    // Chromium/Edge/WebView2/Firefox block here until the dialog is
    // dismissed and emit `afterprint` (usually before print() returns) —
    // the dialog cancel is a normal outcome, not a failure.
    afterprintHandler = () => settle()
    window.addEventListener('afterprint', afterprintHandler)
    window.print()

    // print() returned. If afterprint already settled the flow, this timer
    // is never set (or no-ops); engines that never emit afterprint get the
    // fallback — a leak-guard, never a race.
    if (!settled) {
      fallbackTimer = window.setTimeout(() => settle(), PRINT_SETTLE_FALLBACK_MS)
    }
    await flowDone
  } catch (cause) {
    settle()
    // Technical detail stays in the console; the user sees the friendly
    // message (surfaced by the action layer's toast).
    console.warn('[invoice-print] print preparation failed:', cause)
    throw new Error('The invoice PDF could not be prepared for printing. Use Save PDF instead.')
  }
}
