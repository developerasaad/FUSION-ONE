// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * pick-file — the ONE document-upload adapter of the mobile application
 * (EXPO WEB VARIANT).
 *
 * On the Expo web verification target the browser's file input IS the
 * platform document picker: the adapter creates a hidden <input type=file>,
 * waits for the browser's own sheet, and returns the selected file as the
 * upload candidate (the File itself is the NativeFilePart the platform
 * transport's apiUpload accepts on this target). The accepted types mirror
 * the backend's upload contract exactly (JPG, PNG, WebP or PDF). A cancel
 * resolves null (the same interface the native variant exposes for the
 * surfaces' honest next-batch notes).
 */
import type { NativeFilePart } from '@/platform/api/client'

/** One selected upload candidate, normalized for the document surfaces. */
export interface PickedDocument {
  name: string
  type: string
  size: number
  /** The transport part for apiUpload (the browser File on this target). */
  part: NativeFilePart
}

/** True on the web target — the document surfaces render working pickers. */
export const DOCUMENT_PICKER_AVAILABLE = true

/** The default accepted types (the backend document-upload contract). */
const DEFAULT_ACCEPT = 'image/jpeg,image/png,image/webp,.pdf'

/** Open the browser file input and resolve the picked file (null on cancel).
 *  `accept` overrides the browser sheet's accepted types (the settings
 *  surfaces pass their image-only accepts). */
export function pickDocumentFile(accept?: string): Promise<PickedDocument | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept != null && accept.length > 0 ? accept : DEFAULT_ACCEPT
    input.style.display = 'none'

    const cleanup = () => {
      input.remove()
    }

    input.addEventListener('change', () => {
      const file = input.files?.[0] ?? null
      cleanup()
      if (file == null) {
        resolve(null)
        return
      }
      resolve({
        name: file.name,
        type: file.type || 'application/octet-stream',
        size: file.size,
        part: file,
      })
    })
    // The browser fires `cancel` when the user dismisses its file sheet
    // without a selection (all modern browsers on this verification target).
    input.addEventListener('cancel', () => {
      cleanup()
      resolve(null)
    })

    document.body.appendChild(input)
    input.click()
  })
}
