// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * use-invoice-artifact — the document surfaces' THIN adapter over the ONE
 * acquisition layer (the mobile mirror of the web target's useInvoicePdf
 * over buildInvoicePdf).
 *
 * It introduces no second pipeline of its own — every artifact it hands to
 * the preview/actions comes from the one established obtain step,
 * `buildInvoiceArtifact` (artifact.ts → the bounded memory cache →
 * in-flight dedupe → the platform durable tier → ETag revalidation → the
 * Go documents endpoint), the exact same source Save/Share/Print consume.
 *
 * Responsibilities (presentation only):
 *   1. ask the acquisition layer for the rendered artifact,
 *   2. keep the produced blob available for the preview + the actions,
 *   3. regenerate when the AUTHORITATIVE document version changes (the
 *      detail response's `document.version`) or on manual refresh, while
 *      KEEPING the current document in hand until the refreshed one is
 *      ready (no blank states, no second fetch for the actions),
 *   4. expose whether the artifact IN HAND is the one the CURRENT version
 *      refers to (`isReady`) — an outdated artifact is never silently
 *      exportable as the latest version (§9.5: a refresh for a NEWER
 *      version that fails leaves the old artifact visible but NOT ready;
 *      a failed refresh of the SAME version keeps the in-hand artifact
 *      usable with the failure communicated truthfully).
 *
 * `enabled` gates acquisition on the surface's real need: a target whose
 * platform offers no artifact-consuming capability never downloads bytes
 * it cannot use; the backend-owned WhatsApp send needs no client artifact.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { buildInvoiceArtifact, type InvoiceType } from './artifact'

export type InvoiceArtifactStatus = 'loading' | 'ready' | 'error'

export interface InvoiceArtifactState {
  /** The current artifact's exact bytes (the previous one stays in place
   *  during a refresh). */
  bytes: Uint8Array | null
  /** The canonical bill number of the artifact (the Save/Share filename base). */
  billNumber: string | null
  /** Surface-level status: 'loading' until the first artifact is ready. */
  status: InvoiceArtifactStatus
  /** Last failure message — set for BOTH first-load failures and failed
   *  refreshes (background refresh failures keep status 'ready'; the
   *  failure is communicated truthfully, never swallowed). */
  error: string | null
  /** True while re-acquiring with an artifact already in hand. */
  isRefreshing: boolean
  /** Whether the artifact IN HAND is the CURRENT document version's
   *  artifact (gates the activation-bound export actions — an outdated
   *  artifact is never silently exported as the latest version). */
  isReady: boolean
  /** Re-acquire through the pipeline (manual refresh / retry). */
  refresh: () => void
}

export function useInvoiceArtifact(
  invoiceId: string,
  invoiceType: InvoiceType,
  /**
   * The authoritative canonical document version from the detail response
   * (`document.version`). `undefined` means "detail not loaded yet" — the
   * first acquisition starts only once the version is known to exist.
   * `null` means the backend reports the document is not currently
   * renderable — the acquisition still runs so the surface can show the
   * server's own error. A version string drives exact-version serving: the
   * artifact re-acquires ONLY when the version actually changes.
   */
  version: string | null | undefined,
  /** Whether this surface can consume an artifact at all (the platform
   *  capability gate — the native transports are real this build, so this
   *  stays true in practice; it exists for any target whose platform
   *  genuinely cannot consume one). */
  enabled = true,
): InvoiceArtifactState {
  const [bytes, setBytes] = useState<Uint8Array | null>(null)
  const [billNumber, setBillNumber] = useState<string | null>(null)
  const [status, setStatus] = useState<InvoiceArtifactStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [attempt, setAttempt] = useState(0)
  /** The version the IN-HAND artifact was ACTUALLY acquired for (the
   *  acquisition's returned identity — the server-issued version of the
   *  bytes in hand, never merely the version the caller requested) — the
   *  staleness identity (§9.5): an artifact of a superseded version stays
   *  visible but never exportable as the current document. */
  const [blobVersion, setBlobVersion] = useState<string | null>(null)

  const runIdRef = useRef(0)
  const hasArtifactRef = useRef(false)
  /** Set by refresh() — the next pipeline run bypasses the cache READ. */
  const forceNextRef = useRef(false)
  /** Whether the LATEST pipeline run has settled, and whether it was forced. */
  const lastRunSettledRef = useRef(true)
  const lastRunForcedRef = useRef(false)

  useEffect(() => {
    if (!invoiceId || !enabled || version === undefined) return

    // A forced refresh may re-resolve the same version — the run it spawned
    // must not be superseded by its own echo. Non-forced runs are only
    // skipped while a forced run is still in flight.
    if (!forceNextRef.current && !lastRunSettledRef.current && lastRunForcedRef.current) {
      return
    }

    const runId = ++runIdRef.current
    const background = hasArtifactRef.current
    const force = forceNextRef.current
    forceNextRef.current = false
    lastRunForcedRef.current = force
    lastRunSettledRef.current = false
    if (background) {
      setIsRefreshing(true)
    } else {
      setStatus('loading')
      setError(null)
    }

    buildInvoiceArtifact(invoiceId, invoiceType, { force, version: version ?? null })
      .then(({ bytes: next, billNumber: nextBillNumber, version: acquiredVersion }) => {
        if (runId !== runIdRef.current) return // superseded by a newer run
        hasArtifactRef.current = true
        setBytes(next)
        setBillNumber(nextBillNumber)
        // The identity the acquisition actually RETURNED (the server-issued
        // version of the bytes now in hand) — never the requested version:
        // a revalidation answer or a fallback serving must be tracked by
        // what it truly is, or a stale/different document would export as
        // the current one.
        setBlobVersion(acquiredVersion ?? null)
        setStatus('ready')
        setError(null)
      })
      .catch((cause: unknown) => {
        if (runId !== runIdRef.current) return
        const message =
          cause instanceof Error && cause.message
            ? cause.message
            : 'Unable to load the document.'
        // The failure is communicated truthfully in BOTH cases: a first-load
        // failure enters the error state; a refresh failure keeps the
        // in-hand artifact visible (same-version: still usable — a
        // superseded version: visible but no longer exportable).
        setError(message)
        if (!hasArtifactRef.current) {
          setStatus('error')
        }
      })
      .finally(() => {
        if (runId === runIdRef.current) {
          lastRunSettledRef.current = true
          lastRunForcedRef.current = false
          setIsRefreshing(false)
        }
      })
  }, [invoiceId, invoiceType, version, enabled, attempt])

  const refresh = useCallback(() => {
    forceNextRef.current = true
    setAttempt((a) => a + 1)
  }, [])

  return {
    bytes,
    billNumber,
    status,
    error,
    isRefreshing,
    // The in-hand artifact is READY only when it was acquired for the
    // version the detail currently reports (an artifact of a superseded
    // version — or while a newer version's acquisition is still in
    // flight — is visible but never exportable as the current document).
    isReady: status === 'ready' && bytes != null && blobVersion === (version ?? null),
    refresh,
  }
}
