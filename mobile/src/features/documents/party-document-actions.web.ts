// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * party-document-actions — the ONE party-document disposition adapter of
 * the mobile application (EXPO WEB VARIANT): delivering the decrypted
 * document bytes to the user (in-app preview + download).
 *
 * On the Expo web verification target the browser IS the platform:
 *   - the preview disposition is fetched through the ONE authenticated
 *     binary transport and rendered IN-APP by the shared preview surface
 *     (features/documents/preview.web.tsx — the artifact's blob URL embedded
 *     as a document viewer: the browser's PDF viewer for PDFs, the image
 *     element for images; never a new tab, never a public URL);
 *   - the download disposition is a REAL browser download carrying the
 *     stored original filename from the Content-Disposition header (the
 *     same anchor-click delivery the web application's party-documents
 *     binding performs).
 *
 * The native variant (party-document-actions.ts) keeps the same interface
 * with its honest unavailable gates (expo-file-system + expo-sharing +
 * the PDF renderer are the next-build requirements).
 */
import { apiDownload } from '@/platform/api/client'
import { partyDocumentBytesPath } from '@fusion-one/core'

/** True on the web target — both dispositions deliver for real. */
export const PARTY_DOCUMENT_PREVIEW_AVAILABLE = true
export const PARTY_DOCUMENT_DOWNLOAD_AVAILABLE = true

/** Unused on this variant (both dispositions are real). */
export const PARTY_DOCUMENT_ACTIONS_NOTE = ''

/** Download the document with its stored original filename (the
 *  authenticated `download` disposition + the browser download). */
export async function downloadPartyDocumentFile(
  partyId: string,
  documentId: string,
): Promise<void> {
  const { bytes, filename } = await apiDownload(
    partyDocumentBytesPath(partyId, documentId, 'download'),
  )
  const resolved = filename ?? 'document'
  // The browser's download anchor needs a Blob — constructed at the
  // platform boundary from the pipeline's byte-exact Uint8Array.
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]))
  const a = document.createElement('a')
  a.href = url
  a.download = resolved
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
