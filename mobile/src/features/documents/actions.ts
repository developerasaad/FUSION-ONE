// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * actions — the ONE document device-action adapter of the mobile
 * application (NATIVE VARIANT): the save / share / print transports for a
 * backend-rendered canonical artifact (an invoice/bill/quotation PDF).
 *
 * Each action receives the EXACT acquired artifact (the blob the
 * acquisition ladder handed the surface — never a second fetch) and the
 * canonical filename; this adapter only DELIVERS it to the platform
 * through the shared native transport (native-file.ts):
 *
 *   save  → the Android system destination-selection interface
 *           (StorageAccessFramework): the user picks the supported
 *           destination, the file is created with the canonical name and
 *           the correct MIME type, and the EXACT acquired PDF bytes are
 *           written — success is reported ONLY after the platform write
 *           completed; cancellation resolves silently.
 *   share → the Android share panel (expo-sharing) with the PDF FILE
 *           attached (FileProvider content URI + the read grant) — never
 *           a URL, filename or textual description.
 *   print → the Android print interface (expo-print's printAsync over
 *           the existing file URI): the platform's PrintManager prints
 *           the acquired PDF itself — no HTML conversion, no browser
 *           print, no fabricated physical-print claim.
 *
 * Every transport consumes the SAME delivery file written once from the
 * same acquired blob (the version the viewer also shows) — the bytes
 * cannot drift apart between Save, Share and Print.
 */
import {
  printPdfFile,
  saveFileViaSaf,
  shareFile,
  writeDeliveryFile,
} from './native-file'

/** True on native — the delivery transports are real this build. */
export const DOCUMENT_ACTIONS_AVAILABLE = true

/** The honest per-action gates (all real on this native build). */
export const DOCUMENT_SAVE_AVAILABLE = true
export const DOCUMENT_SHARE_AVAILABLE = true
export const DOCUMENT_PRINT_AVAILABLE = true

/** Unused on this variant (the actions are real). */
export const DOCUMENT_ACTIONS_NOTE = ''

/** The canonical PDF MIME type of the rendered artifacts. */
const PDF_MIME = 'application/pdf'

/** Save the artifact: the Android Save-As flow (destination selection +
 *  canonical filename + the exact bytes). Cancellation is a normal
 *  outcome — it resolves without reporting an error. */
export async function saveInvoiceArtifactPdf(bytes: Uint8Array, filename: string): Promise<void> {
  const delivery = await writeDeliveryFile(bytes, filename)
  const outcome = await saveFileViaSaf(delivery, filename, PDF_MIME)
  if (outcome === 'canceled') return // the user closed the destination picker
}

/** Share the artifact through the Android system share panel, with the
 *  PDF FILE attached. */
export async function shareInvoiceArtifactPdf(bytes: Uint8Array, filename: string): Promise<void> {
  const delivery = await writeDeliveryFile(bytes, filename)
  await shareFile(delivery, PDF_MIME)
}

/** Print the artifact through the Android print interface over the
 *  existing PDF. */
export async function printInvoiceArtifactPdf(bytes: Uint8Array, filename: string): Promise<void> {
  const delivery = await writeDeliveryFile(bytes, filename)
  await printPdfFile(delivery)
}
