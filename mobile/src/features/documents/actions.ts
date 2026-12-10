// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * actions — the ONE document device-action adapter of the mobile
 * application (NATIVE VARIANT): the save / share / print transports for a
 * backend-rendered canonical artifact (an invoice/bill/quotation PDF).
 *
 * Each action receives the EXACT acquired artifact (the blob the
 * acquisition ladder handed the surface — never a second fetch) and the
 * canonical filename; this adapter only DELIVERS it to the platform.
 *
 * HONEST CAPABILITY LIMITS (this build): the delivery mechanics need
 * native modules that are NOT in the dependency set (mobile/package.json),
 * and NO new dependency may join this batch:
 *
 *   save  → expo-file-system (write the blob into the app-private
 *           documents directory; then expo-sharing's save/share sheet
 *           offers "Save to Files / Drive")
 *   share → expo-sharing (the system share sheet over the app-private file)
 *   print → expo-print (the platform print panel; on Android a
 *           print-service-capable PDF renderer)
 *   preview→ a PDF renderer (react-native-pdf, or the expo-pdf module)
 *
 * So the native variant reports every capability false
 * (DOCUMENT_ACTIONS_AVAILABLE === false) with the honest explanation, and
 * the surfaces render their clearly-labeled capability notes instead of
 * fake buttons. An invoked action (a defensive path) rejects with the
 * honest message — never a silent no-op.
 *
 * THE NEXT-BUILD REQUIREMENT: add the four modules above and replace
 * exactly this file (actions.web.ts keeps the same interface with the REAL
 * browser implementations for the Expo web verification target).
 */

/** False on native — no delivery transport exists in this build's dependency
 *  set; the surfaces render their honest capability notes. */
export const DOCUMENT_ACTIONS_AVAILABLE = false

/** The honest per-action gates (all false this native build). */
export const DOCUMENT_SAVE_AVAILABLE = false
export const DOCUMENT_SHARE_AVAILABLE = false
export const DOCUMENT_PRINT_AVAILABLE = false

/** The honest native explanation the document surfaces render. */
export const DOCUMENT_ACTIONS_NOTE =
  'Previewing, saving, sharing and printing the PDF run fully in the web preview. ' +
  'On this device build they arrive with the native document batch — a PDF renderer plus the file, share and print modules.';

/** The honest rejection of a defensively-invoked native action. */
function unavailable(action: string): Error {
  return new Error(
    `${action} is not available in this device build — it arrives with the native document batch.`,
  )
}

/** Save the artifact (an app-private file + the system save sheet) — NOT
 *  available on native this build; rejects honestly. */
export async function saveInvoiceArtifactPdf(_blob: Blob, _filename: string): Promise<void> {
  throw unavailable('Saving the PDF')
}

/** Share the artifact through the system share sheet — NOT available on
 *  native this build; rejects honestly. */
export async function shareInvoiceArtifactPdf(_blob: Blob, _filename: string): Promise<void> {
  throw unavailable('Sharing the PDF')
}

/** Print the artifact through the platform print panel — NOT available on
 *  native this build; rejects honestly. */
export async function printInvoiceArtifactPdf(_blob: Blob, _filename: string): Promise<void> {
  throw unavailable('Printing the PDF')
}
