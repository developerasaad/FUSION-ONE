// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * party-document-actions — the ONE party-document disposition adapter of
 * the mobile application (NATIVE VARIANT): delivering the decrypted
 * document bytes to the user (in-app preview + download).
 *
 * HONEST CAPABILITY LIMITS (this build): on native, an in-app PDF preview
 * needs a PDF renderer module (react-native-pdf / expo-pdf), and a download
 * needs the file adapter (expo-file-system writes the app-private file,
 * expo-sharing opens the system save/share sheet). NONE of these modules is
 * in the dependency set, and NO new dependency may join this batch — so the
 * native variant reports both dispositions honestly unavailable and the
 * party-documents section renders its clearly-labeled capability note
 * instead of fake buttons. A defensively-invoked action rejects with the
 * honest message.
 *
 * THE NEXT-BUILD REQUIREMENT: add the four modules above and replace
 * exactly this file (party-document-actions.web.ts keeps the same interface
 * with the REAL browser implementations for the Expo web verification
 * target: the in-app embed preview + the authenticated download).
 */

/** False on native — the section renders its honest capability note. */
export const PARTY_DOCUMENT_PREVIEW_AVAILABLE = false
export const PARTY_DOCUMENT_DOWNLOAD_AVAILABLE = false

/** The honest native explanation the party-documents section renders. */
export const PARTY_DOCUMENT_ACTIONS_NOTE =
  'Previewing and downloading a document on this device arrives with the native file batch. ' +
  'Both work in the web preview; archiving works here.';

/** The honest rejection of a defensively-invoked native disposition. */
function unavailable(action: string): Error {
  return new Error(
    `${action} is not available in this device build — it arrives with the native file batch.`,
  )
}

/** Download the document with its stored original filename — NOT available
 *  on native this build; rejects honestly. */
export async function downloadPartyDocumentFile(
  _partyId: string,
  _documentId: string,
): Promise<void> {
  throw unavailable('Downloading the document')
}
