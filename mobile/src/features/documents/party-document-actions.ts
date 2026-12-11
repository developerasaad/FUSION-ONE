// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * party-document-actions — the ONE party-document disposition adapter of
 * the mobile application (NATIVE VARIANT): delivering the decrypted
 * document bytes to the user (in-app preview + download).
 *
 * The in-app preview is the shared full-screen document viewer
 * (preview.tsx — the party-documents section passes it the decrypted
 * blob and the document's real MIME type; PDFs render through the pdfium
 * viewer, images through the RN Image).
 *
 * The download is the Android Save-As flow over the SAME decrypted bytes
 * (native-file.ts): the system destination-selection interface, the
 * document's STORED ORIGINAL filename, the correct MIME type, and the
 * exact bytes written — success reported only after the platform write
 * completed; cancellation resolves silently. The party-documents API
 * hands the byte stream and its Content-Disposition filename to this
 * adapter, exactly as the web variant receives them.
 */
import { apiDownload } from '@/platform/api/client'
import { partyDocumentBytesPath } from '@fusion-one/core'

import { saveFileViaSaf, writeDeliveryFile } from './native-file'

/** True on native — the shared full-screen viewer renders the preview. */
export const PARTY_DOCUMENT_PREVIEW_AVAILABLE = true

/** True on native — the Save-As transport delivers the download. */
export const PARTY_DOCUMENT_DOWNLOAD_AVAILABLE = true

/** Unused on this variant (the dispositions are real). */
export const PARTY_DOCUMENT_ACTIONS_NOTE = ''

/** The MIME type of a party document whose stored type is missing or
 *  opaque — the browser download equivalent of an unknown binary. */
const FALLBACK_MIME = 'application/octet-stream'

/** Download the document with its stored original filename: the
 *  authenticated decrypted stream (the same bytes the preview shows),
 *  written exactly once into the delivery store and saved through the
 *  Android Save-As flow with the correct MIME type. Cancellation is a
 *  normal outcome (resolves silently). */
export async function downloadPartyDocumentFile(
  partyId: string,
  documentId: string,
): Promise<void> {
  const { bytes, filename } = await apiDownload(
    partyDocumentBytesPath(partyId, documentId, 'download'),
  )
  const resolved = filename ?? 'document'
  const mimeType =
    resolved.toLowerCase().endsWith('.pdf')
      ? 'application/pdf'
      : resolved.toLowerCase().endsWith('.png')
        ? 'image/png'
        : resolved.toLowerCase().endsWith('.jpg') || resolved.toLowerCase().endsWith('.jpeg')
          ? 'image/jpeg'
          : resolved.toLowerCase().endsWith('.webp')
            ? 'image/webp'
            : FALLBACK_MIME
  const delivery = await writeDeliveryFile(bytes, resolved)
  const outcome = await saveFileViaSaf(delivery, resolved, mimeType)
  if (outcome === 'canceled') return // the user closed the destination picker
}
