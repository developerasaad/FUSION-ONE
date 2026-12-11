// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * actions — the ONE document device-action adapter of the mobile
 * application (EXPO WEB VARIANT): the save / share / print transports for
 * a backend-rendered canonical artifact (an invoice/bill/quotation PDF).
 *
 * Each action receives the EXACT acquired artifact (the blob the
 * acquisition ladder handed the surface — never a second fetch) and the
 * canonical filename; this adapter only DELIVERS it to the platform:
 *
 *   save  → a REAL browser download (the same anchor-click delivery the
 *           web application's downloadInvoicePdf performs);
 *   share → the Web Share API with the PDF FILE where the platform
 *           supports it (navigator.canShare({files}) — the user picks the
 *           destination in the platform sheet; the payload is ONLY the
 *           canonical PDF, never a screenshot or a re-render); where files
 *           cannot be shared, the action FALLS BACK to the download;
 *   print → window.print of the artifact frame: the blob is embedded in a
 *           hidden iframe and the frame's own print() is invoked — the
 *           browser's embedded PDF viewer prints the DOCUMENT, not the
 *           application (which would be a fake print). Engines whose
 *           embedded viewer does not expose frame printing (the known
 *           instability the web app documented when it moved to pdf.js —
 *           not a dependency available here) reject honestly and the
 *           surface tells the user to save the PDF instead.
 *
 * The native variant (actions.ts) keeps the same interface with its honest
 * unavailable gates (expo-file-system / expo-sharing / expo-print are the
 * next-build requirements).
 */

/** True on the web target — the document actions deliver for real. */
export const DOCUMENT_ACTIONS_AVAILABLE = true

/** The honest per-action gates (all true on this browser target). */
export const DOCUMENT_SAVE_AVAILABLE = true
export const DOCUMENT_SHARE_AVAILABLE = true
export const DOCUMENT_PRINT_AVAILABLE = true

/** Unused on this variant (the actions are real). */
export const DOCUMENT_ACTIONS_NOTE = ''

// ── Save (the browser download) ──────────────────────────────────────────────

/** Deliver a blob as a browser download under its canonical filename. */
function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

/** Save the artifact — a real browser download. */
export async function saveInvoiceArtifactPdf(bytes: Uint8Array, filename: string): Promise<void> {
  triggerDownload(new Blob([bytes as BlobPart], { type: 'application/pdf' }), filename)
}

// ── Share (the Web Share API with files; fallback: the download) ─────────────

/**
 * Whether this browser/platform can share files through the Web Share API
 * at all (`navigator.share` + `navigator.canShare` present). A precise
 * per-file verdict comes from `navigator.canShare({ files })` once the
 * File exists.
 */
function isNativeFileShareSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  )
}

/** An AbortError-shaped rejection — the user dismissed the share sheet. */
function isAbortError(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false
  const name = (cause as { name?: unknown }).name
  return typeof name === 'string' && name.toLowerCase() === 'aborterror'
}

/**
 * Share the artifact through the platform share sheet. The shared payload
 * is ONLY the canonical PDF file. Where the platform cannot share files,
 * the action FALLS BACK to the download (the document still reaches the
 * user honestly). The user dismissing the platform dialog is a normal
 * outcome (AbortError) and resolves silently.
 */
export async function shareInvoiceArtifactPdf(bytes: Uint8Array, filename: string): Promise<void> {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
  if (!isNativeFileShareSupported()) {
    // The honest fallback: the platform cannot hand a file to its share
    // sheet — deliver the download instead.
    triggerDownload(blob, filename)
    return
  }

  const file = new File([bytes as BlobPart], filename, { type: 'application/pdf' })
  // Precise verdict for the actual file on this platform.
  if (!navigator.canShare({ files: [file] })) {
    triggerDownload(blob, filename)
    return
  }

  try {
    await navigator.share({ files: [file] })
  } catch (cause) {
    if (isAbortError(cause)) return // dismissal, not a failure
    const message =
      typeof cause === 'object' && cause !== null && typeof (cause as { message?: unknown }).message === 'string'
        ? (cause as { message: string }).message
        : ''
    throw new Error(message || 'The PDF could not be shared.')
  }
}

// ── Print (window.print of the artifact frame) ───────────────────────────────

/**
 * How long the embedded PDF viewer gets to initialize after the frame's
 * load event before print() is invoked (the frame's `load` fires while the
 * viewer is still initializing — printing at that instant can produce a
 * blank sheet; a fixed settle is the best available handshake here, the
 * known instability the honest error path covers).
 */
const PRINT_FRAME_SETTLE_MS = 700

/**
 * Print the artifact: embed the blob in a hidden iframe and hand the flow
 * to the frame's print(). The browser's embedded PDF viewer prints the
 * DOCUMENT itself — the application is never the print output (that would
 * be a fake print). Engines whose viewer does not expose frame printing
 * reject honestly with the Save-PDF guidance.
 */
export async function printInvoiceArtifactPdf(bytes: Uint8Array, filename: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
    const frame = document.createElement('iframe')
    let settled = false
    const cleanup = () => {
      if (settled) return
      settled = true
      frame.remove()
      // The viewer may still hold the URL while its print dialog is open
      // in engines where print() does not block — revoke late, best-effort.
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    }
    frame.style.position = 'fixed'
    frame.style.right = '0'
    frame.style.bottom = '0'
    frame.style.width = '1px'
    frame.style.height = '1px'
    frame.style.opacity = '0'
    frame.style.border = '0'
    frame.title = filename
    frame.setAttribute('aria-hidden', 'true')
    frame.addEventListener('load', () => {
      // Give the embedded viewer a beat to lay out the document, then
      // print it — never the application.
      window.setTimeout(() => {
        const frameWindow: (Window & { print?: () => void }) | null =
          frame.contentWindow as (Window & { print?: () => void }) | null
        if (frameWindow == null || typeof frameWindow.print !== 'function') {
          cleanup()
          reject(
            new Error(
              'This browser cannot print the embedded document. Save the PDF and print it from your device.',
            ),
          )
          return
        }
        try {
          frameWindow.print()
        } catch (cause) {
          cleanup()
          reject(
            cause instanceof Error && cause.message
              ? cause
              : new Error(
                  'This browser cannot print the embedded document. Save the PDF and print it from your device.',
                ),
          )
          return
        }
        cleanup()
        resolve()
      }, PRINT_FRAME_SETTLE_MS)
    })
    frame.addEventListener('error', () => {
      cleanup()
      reject(new Error('The PDF could not be opened for printing. Use Save PDF instead.'))
    })
    document.body.appendChild(frame)
    frame.src = url
  })
}
