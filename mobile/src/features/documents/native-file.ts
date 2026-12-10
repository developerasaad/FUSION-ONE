// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * native-file — the ONE native file-platform transport of the mobile
 * application's document delivery (the native variant's device-side
 * plumbing, shared by every document adapter: the invoice actions, the
 * party-document dispositions, the report exports and the full-screen
 * preview surface).
 *
 * The delivery CONTRACT (the native document batch's core discipline):
 * every byte that leaves the application for the platform — Save As,
 * Share, Print, the PDF renderer — is written ONCE from the EXACT
 * acquired artifact blob into the app-private delivery store, and every
 * transport consumes that same file. No base64 round-trips in the
 * acquisition path (the durable cache stores files; `File.write` takes
 * raw bytes), no repeated full-file copies per action beyond the single
 * per-press delivery write, and no public document URLs.
 *
 * The modules (the dependency set this batch installs):
 *   - expo-file-system (the new File/Directory/Paths API): the
 *     app-private delivery store + the byte-exact writes.
 *   - StorageAccessFramework (expo-file-system/legacy): the Android
 *     system destination-selection + file-creation flow of Save As.
 *   - expo-sharing: the Android share panel over the delivery file
 *     (FileProvider content URI + the read grant — never a bare URL).
 *   - expo-print (printAsync { uri }): the Android print interface over
 *     the existing PDF — the platform's PrintManager prints the FILE.
 *
 * Failure honesty: every transport reports only what actually happened
 * — SAF cancellation resolves as 'canceled' (never an error), success is
 * reported only after the platform write completed, and any platform
 * failure propagates with its real message.
 */
import { Directory, File, Paths } from 'expo-file-system'
import { StorageAccessFramework } from 'expo-file-system/legacy'
import { shareAsync } from 'expo-sharing'
import { printAsync } from 'expo-print'

/** The app-private delivery directory (the artifact hand-off store the
 *  transports consume). Created idempotently; app-private by platform
 *  construction — never a public location. */
const DELIVERY_DIR_NAME = 'fusion-document-delivery'

/** A name safe for a single path segment (SAF/FS-agnostic). */
function sanitizeSegment(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '_')
  return cleaned.length > 0 ? cleaned.slice(0, 96) : 'document'
}

/** The delivery directory (created on first use, fail-open). */
function deliveryDir(): Directory {
  const dir = new Directory(Paths.cache, DELIVERY_DIR_NAME)
  if (!dir.exists) {
    try {
      dir.create({ idempotent: true })
    } catch {
      // A transport-visible failure surfaces at the write below; the
      // directory may legitimately already exist.
    }
  }
  return dir
}

/**
 * Write the EXACT artifact bytes into the app-private delivery store and
 * return the file every transport consumes. One write per invocation —
 * the bytes are always the acquired ones (never a stale same-sized file:
 * an identical name is overwritten with the current bytes; correctness
 * of the delivered document is worth the sub-millisecond rewrite).
 */
export async function writeDeliveryFile(blob: Blob, filename: string): Promise<File> {
  const file = new File(deliveryDir(), sanitizeSegment(filename))
  const bytes = new Uint8Array(await blob.arrayBuffer())
  file.write(bytes)
  return file
}

/** The documented suffix sanitation for SAF createFileAsync (no
 *  extension — the MIME type carries it). */
function fileNameForSaf(filename: string): string {
  const lower = filename.toLowerCase()
  return lower.endsWith('.pdf') || lower.endsWith('.xlsx')
    ? filename.slice(0, filename.length - 4)
    : filename
}

/** The outcome of the Android Save-As flow. */
export type SaveAsOutcome = 'saved' | 'canceled'

/**
 * The Android Save As: the system destination-selection interface
 * (StorageAccessFramework's documents tree picker), the file created at
 * the chosen destination with the canonical filename and the correct MIME
 * type, and the EXACT delivery-file bytes written through the platform's
 * documented SAF transport (base64 is SAF's own wire encoding — the app's
 * acquisition path stays file-based).
 *
 * Cancellation is a normal outcome ('canceled', never an error). Success
 * ('saved') is reported ONLY after the SAF write completed.
 */
export async function saveFileViaSaf(
  deliveryFile: File,
  filename: string,
  mimeType: string,
): Promise<SaveAsOutcome> {
  const permissions = await StorageAccessFramework.requestDirectoryPermissionsAsync()
  if (!permissions?.granted) return 'canceled'

  const createdUri = await StorageAccessFramework.createFileAsync(
    permissions.directoryUri,
    fileNameForSaf(sanitizeSegment(filename)),
    mimeType,
  )
  // SAF's documented binary transport: the content URI receives the
  // base64-encoded bytes of the delivery file.
  const content = await deliveryFile.base64()
  await StorageAccessFramework.writeAsStringAsync(createdUri, content, {
    encoding: 'base64',
  })
  return 'saved'
}

/**
 * The Android system share panel with the actual FILE attached: the
 * delivery file's content URI (FileProvider) with the read grant, the
 * correct MIME type, no preselected destination application — the user
 * picks any compatible installed app.
 */
export async function shareFile(deliveryFile: File, mimeType: string): Promise<void> {
  await shareAsync(deliveryFile.uri, {
    mimeType,
    dialogTitle: 'Share document',
  })
}

/**
 * The Android system print interface for the EXISTING PDF: the platform
 * PrintManager prints the delivery file itself (paper settings, printer
 * selection, page options belong to the Android print UI). The promise
 * resolves when the print flow is handed to the platform — never a
 * fabricated physical-print claim.
 */
export async function printPdfFile(deliveryFile: File): Promise<void> {
  await printAsync({ uri: deliveryFile.uri })
}

/**
 * Clear the delivery store (the scope-loss hygiene: sign-out, account
 * switch, authorization loss — the same boundary the durable cache
 * clears; a stale hand-off file must not outlive its session scope).
 * Fail-open: delivery files are a transport cache, not a security
 * boundary — the app-private sandbox already confines them.
 */
export function clearDeliveryFiles(): void {
  try {
    const dir = new Directory(Paths.cache, DELIVERY_DIR_NAME)
    if (dir.exists) dir.delete()
  } catch {
    // Fail-open hygiene.
  }
}
