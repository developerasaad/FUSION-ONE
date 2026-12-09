// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The application's ONE lazy pdf.js loader — shared by every pdf.js
 * consumer (the invoice document viewer, the print adapter, and any future
 * document-rendering surface).
 *
 * pdf.js is loaded through a single dynamic import so the (large) pdf.js
 * core stays out of the initial bundle, and every consumer shares ONE warm
 * module + worker per session (the dynamic import is cached by the module
 * system; the loader promise below dedupes it explicitly). Consumers never
 * touch pdf.js internals directly — they call `loadPdfjs()` and receive the
 * ready-to-use module with its worker already configured.
 */
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { perfIncrement, perfMark } from '@/platform/perf';

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;

export function loadPdfjs(): Promise<typeof import('pdfjs-dist')> {
  if (!pdfjsPromise) {
    perfIncrement('pdfjsLoads');
    pdfjsPromise = import('pdfjs-dist').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      return pdfjs;
    });
  }
  return pdfjsPromise.then((pdfjs) => {
    // Marked per document load — instant when the module is already warm.
    perfMark('pdfjs-ready');
    return pdfjs;
  });
}

/**
 * Idle prewarm — loads the pdf.js module + worker in the background (after
 * the app becomes idle), so the first document surface of a session does
 * not pay their startup. Purely an optimization: failures are ignored and
 * any consumer loads pdf.js on demand exactly as before through
 * `loadPdfjs()`.
 */
export function warmPdfjs(): void {
  void loadPdfjs().catch(() => { /* best-effort prewarm */ });
}
