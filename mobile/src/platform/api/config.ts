// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The ONE mobile API base configuration — the MOBILE PLATFORM BINDING.
 *
 * The canonical resolution, validation, trailing-slash normalization and
 * query-merge semantics live in @fusion-one/core (api/base-url.ts) and are
 * shared with the web target. This module is the Expo application's
 * binding only: it reads the build-time environment value
 * (EXPO_PUBLIC_API_BASE_URL — Expo's public-env convention) and configures
 * the core exactly once at module load. Domain modules keep importing
 * apiUrl/API_BASE from here (paths unchanged).
 *
 * STARTUP DEFECT HARDENING (the verified native startup defect class):
 * the core contract deliberately fails LOUDLY on a missing or malformed
 * base ("no fallback to a device location" — a silent wrong origin is a
 * data-integrity defect, never a UX choice). But on NATIVE a module-load
 * throw means the application bundle never executes its first render —
 * the device sits on the system splash forever, the exact defect this
 * batch eliminates. So the binding still fails loudly — but OBSERVABLY:
 * the configuration error is captured here and the application's root
 * gate (app/index.tsx) renders the terminal configuration screen from
 * it. Every transport call still throws the core's loud error (the
 * session probe included), so the misconfigured build can NEVER silently
 * talk to a wrong origin — it surfaces a specific, actionable screen
 * instead of a dead splash.
 */
import { configureApiBase } from '@fusion-one/core'

export { apiBase, apiUrl, resolveApiBaseUrl } from '@fusion-one/core'
export type { ApiBaseUrl } from '@fusion-one/core'

/**
 * The configuration failure captured at module load (null when the build
 * is configured correctly). Read by the root startup gate; the value is
 * the core's own loud validation message, verbatim.
 */
let capturedConfigurationError: string | null = null

/** The app-wide resolved API base (validated once at module load). */
export const API_BASE = (() => {
  try {
    return configureApiBase(process.env.EXPO_PUBLIC_API_BASE_URL)
  } catch (err) {
    const coreMessage = err instanceof Error ? err.message : 'The API base URL is not configured.'
    // The core's validation copy names the web build variable
    // (VITE_API_BASE_URL — the shared contract's documented wording); the
    // MOBILE build reads EXPO_PUBLIC_API_BASE_URL, so the surfaced copy
    // names the variable the operator must actually set. The core message
    // is preserved in full below it (nothing hidden).
    capturedConfigurationError = `The application build is missing its server address (EXPO_PUBLIC_API_BASE_URL is not set or invalid). ${coreMessage}`
    // A placeholder that keeps every subsequent call FAILING LOUDLY through
    // the core's validation (it is never a real origin — the app cannot
    // issue a request anywhere).
    return ''
  }
})()

/** The startup gate's accessor: null when the build configuration is sound. */
export function apiConfigurationError(): string | null {
  return capturedConfigurationError
}
