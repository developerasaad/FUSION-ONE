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
 * acquired artifact bytes into the app-private delivery store, and every
 * transport consumes that same file. The pipeline's binary representation
 * is Uint8Array end to end (the correction at the shared boundary): RN's
 * Blob implements NO arrayBuffer() — the exact native failure this file's
 * previous writeDeliveryFile(blob) hit — so the delivery write takes the
 * bytes directly through expo-file-system's verified File.write(
 * string | Uint8Array | ArrayBuffer) contract.
 *
 * DELIVERY-FILE IDENTITY (the lifetime contract): every write creates its
 * OWN uniquely-scoped copy in the app-private store — a per-invocation
 * run directory holding the canonical filename. Identical filenames,
 * changed documents, concurrent operations (the viewer's file beside an
 * in-flight Save/Share/Print) and asynchronous responses can therefore
 * NEVER overwrite a file another operation is still consuming. A best-
 * effort sweep removes run directories older than the sweep horizon
 * (bounded storage; the app-private sandbox confines anything the sweep
 * misses) and the whole store clears at scope transitions (sign-out,
 * account switch — clearDeliveryFiles).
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

/** The app-private delivery root (the artifact hand-off store the
 *  transports consume). Created idempotently; app-private by platform
 *  construction — never a public location. */
const DELIVERY_DIR_NAME = 'fusion-document-delivery'
/** Run directories older than this horizon are swept on the next write
 *  (bounded storage; best-effort — the app-private sandbox confines what
 *  a missed sweep leaves behind, and clearDeliveryFiles clears all). */
const RUN_SWEEP_HORIZON_MS = 60 * 60 * 1000

/** A name safe for a single path segment (SAF/FS-agnostic). */
function sanitizeSegment(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '_')
  return cleaned.length > 0 ? cleaned.slice(0, 96) : 'document'
}

/** The delivery root (created on first use, fail-open). */
function deliveryRoot(): Directory {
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

/** Best-effort sweep of run directories older than the horizon — bounded
 *  storage for the uniquely-scoped delivery copies. A run directory's OWN
 *  name carries its creation timestamp (`<epoch>-<counter>`), so the sweep
 *  needs no filesystem metadata at all. */
function sweepStaleRuns(root: Directory): void {
  try {
    const cutoff = Date.now() - RUN_SWEEP_HORIZON_MS
    for (const entry of root.list()) {
      if (!(entry instanceof Directory)) continue
      const runStamp = Number(entry.name.split('-')[0])
      if (!Number.isFinite(runStamp) || runStamp >= cutoff) continue
      try {
        entry.delete()
      } catch {
        // Best-effort hygiene only.
      }
    }
  } catch {
    // Best-effort hygiene only.
  }
}

let deliveryRunCounter = 0

/**
 * Write the EXACT artifact bytes into the app-private delivery store and
 * return the file every transport consumes — ONE uniquely-scoped copy per
 * invocation (its own run directory holding the canonical filename):
 * identical filenames, changed documents, concurrent operations and
 * asynchronous responses can never overwrite a file another operation is
 * still consuming. The bytes are written directly through File.write's
 * Uint8Array contract — byte-exact, no Blob conversion on native.
 */
export async function writeDeliveryFile(bytes: Uint8Array, filename: string): Promise<File> {
  const root = deliveryRoot()
  const runId = `${Date.now()}-${++deliveryRunCounter}`
  const runDir = new Directory(root, runId)
  runDir.create()
  const file = new File(runDir, sanitizeSegment(filename))
  file.write(bytes)
  sweepStaleRuns(root)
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
