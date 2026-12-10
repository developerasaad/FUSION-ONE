// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * pick-file — the ONE document-upload adapter of the mobile application
 * (NATIVE VARIANT).
 *
 * The upload/replace calls of the party-documents feature need a native
 * file descriptor ({uri, name, type} — the RN FormData shape) as their
 * multipart `file` part. This batch installs expo-file-system, whose
 * current API carries the system document picker (`File.pickFileAsync`
 * with the accepted MIME types) — the native variant now picks for real:
 *
 *   pick → the system picker filtered by the same accept contract the
 *          web input enforces (images + PDF for documents; image-only
 *          accepts for the settings surfaces),
 *   copy → the picked file is copied ONCE into the app-private pickup
 *          store (a stable file:// URI that stays alive for the duration
 *          of the upload — a content:// pick can be revoked the moment
 *          the picker closes),
 *   part → the copied file's {uri, name, type} descriptor, with the
 *          MIME type derived from the document's real extension.
 *
 * Cancellation resolves null (never an error). pick-file.web.ts keeps the
 * same interface with the browser input for the Expo web target.
 */
import { Directory, File, Paths } from 'expo-file-system'

import type { NativeFilePart } from '@/platform/api/client'

/** One selected upload candidate, normalized for the document surfaces. */
export interface PickedDocument {
  name: string
  type: string
  size: number
  /** The transport part for apiUpload (the RN {uri,name,type} descriptor). */
  part: NativeFilePart
}

/** True on native — the system document picker is real this build. */
export const DOCUMENT_PICKER_AVAILABLE = true

/** The default accepted types (the backend document-upload contract —
 *  the same list the web variant's input accepts). */
const DEFAULT_ACCEPT = 'image/jpeg,image/png,image/webp,.pdf'

/** The app-private pickup store (the stable upload source). */
const PICKUP_DIR_NAME = 'fusion-document-pickup'

/** Translate the web-style accept list into the picker's MIME filters. */
function mimeTypesFor(accept: string): string[] {
  const parts = accept
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0)
  const mimes = parts.map((entry) => {
    if (entry.startsWith('.')) return extensionMime(entry)
    if (entry.includes('/*')) return entry
    return entry
  })
  // Wildcard-bearing entries (image/*) dominate the filter list; the
  // picker accepts the merged vocabulary.
  return mimes.length > 0 ? mimes : ['*/*']
}

/** The MIME type of one extension ('.pdf' → 'application/pdf'). */
function extensionMime(extension: string): string {
  switch (extension) {
    case '.pdf':
      return 'application/pdf'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    default:
      return 'application/octet-stream'
  }
}

/** The MIME type of a document from its real filename extension. */
function mimeOfName(name: string): string {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot < 0) return 'application/octet-stream'
  return extensionMime(lower.slice(dot))
}

/** A name safe for a single path segment. */
function safeSegment(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '_')
  return cleaned.length > 0 ? cleaned.slice(0, 96) : 'upload'
}

/** Open the system document picker and resolve the picked file (null on
 *  cancel). `accept` overrides the picker's accepted types (the image
 *  pickers of the settings surfaces pass an image-only accept). */
export async function pickDocumentFile(accept?: string): Promise<PickedDocument | null> {
  const mimeTypes = mimeTypesFor(accept != null && accept.length > 0 ? accept : DEFAULT_ACCEPT)
  const result = await File.pickFileAsync({ mimeTypes })

  let picked: File | null = null
  if (result == null) return null
  if (result.canceled) return null
  picked = result.result

  try {
    // ONE copy into the app-private pickup store: a stable file:// URI
    // that survives the picker's own permission lifetime.
    const dir = new Directory(Paths.cache, PICKUP_DIR_NAME)
    if (!dir.exists) dir.create({ idempotent: true })
    const name = picked.name ?? 'upload'
    const copy = new File(dir, safeSegment(name))
    picked.copy(copy)
    const size = copy.size
    const type = mimeOfName(name)
    return {
      name,
      type,
      size,
      part: { uri: copy.uri, name, type },
    }
  } catch {
    // The pick resolved but the copy failed — an honest failure the
    // upload surfaces report; never a fabricated descriptor.
    return null
  }
}
