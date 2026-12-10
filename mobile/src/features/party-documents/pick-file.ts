// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * pick-file — the ONE document-upload adapter of the mobile application
 * (NATIVE VARIANT).
 *
 * The upload/replace calls of the party-documents feature need a native
 * file descriptor ({uri, name, type} — the RN FormData shape) as their
 * multipart `file` part. Producing one requires a platform document-picker
 * module (e.g. expo-document-picker), and NO new dependency may join this
 * batch — so the native variant of the adapter honestly reports
 * unavailability (DOCUMENT_PICKER_AVAILABLE === false and a null pick), and
 * the document surfaces render their clearly-labeled next-batch notes
 * instead of fake pickers. When the native picker batch lands, it replaces
 * exactly this module (pick-file.web.ts keeps the same interface).
 */
import type { NativeFilePart } from '@/platform/api/client'

/** One selected upload candidate, normalized for the document surfaces. */
export interface PickedDocument {
  name: string
  type: string
  size: number
  /** The transport part for apiUpload (the RN {uri,name,type} descriptor). */
  part: NativeFilePart
}

/** False on native — the document surfaces render their next-batch notes. */
export const DOCUMENT_PICKER_AVAILABLE = false

/** Open the platform document picker. Always null on native this batch.
 *  `accept` overrides the platform file sheet's accepted types (the image
 *  pickers of the settings surfaces pass an image-only accept). */
export async function pickDocumentFile(_accept?: string): Promise<PickedDocument | null> {
  return null
}
