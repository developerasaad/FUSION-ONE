// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Message job observation over Server-Sent Events — the ONE browser-side
 * SSE consumer.
 *
 * A surface that just created (or reused) a durable manual-send job opens
 * this stream and receives the job's terminal outcome as asynchronous
 * server feedback: `event: status` frames carrying a minimal semantic
 * payload (`{ jobId, status }`, plus the failure reason on terminal
 * failure). No polling is involved from the browser — the server observes
 * its own durable PostgreSQL state and pushes changes.
 *
 * Transport contract (mirrors the Go endpoint
 * GET /api/message/jobs/:jobId/stream):
 *   - authenticated by the normal HttpOnly session cookie, sent
 *     cross-origin via `withCredentials` + the server's CORS configuration
 *     (same configuration as every other request — see ./config);
 *   - every (re)connection first emits the job's CURRENT durable state, so
 *     a reconnect repairs the view from PostgreSQL — there is no missed-
 *     event history to replay;
 *   - the server finishes the stream when the job reaches a terminal state
 *     (succeeded / failed / cancelled / ambiguous);
 *   - rejected connections (401/403/404/503) fail the EventSource: the
 *     browser fires `error` once with readyState CLOSED and does not retry.
 *
 * Nothing here touches TanStack Query: callers decide what a terminal
 * outcome means for their caches and toasts.
 */
import { apiUrl } from '@/platform/api/config'
import type { MessageJobStatus } from './types'

/** One `status` event frame from the job observation stream. */
export interface MessageJobStreamEvent {
  jobId: string
  status: MessageJobStatus
  /** Terminal failure detail (present on failed/ambiguous/cancelled). */
  lastErrorCode?: string
  lastErrorMessage?: string
  /** The stable product-level outcome code — the normal-UI contract. */
  productCode?: string
  /** The backend-authored safe text for the outcome. */
  productMessage?: string
}

/** The durable job statuses that end an observation. */
const TERMINAL_STATUSES: ReadonlySet<MessageJobStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'ambiguous',
])

/** Is this job status terminal (the observation finishes)? */
export function isTerminalJobStatus(status: MessageJobStatus): boolean {
  return TERMINAL_STATUSES.has(status)
}

export interface ObserveMessageJobHandlers {
  /** Called for every status frame (including the initial one). */
  onEvent: (event: MessageJobStreamEvent) => void
  /** Called exactly once when a terminal status frame arrives; the stream is closed. */
  onTerminal: (event: MessageJobStreamEvent) => void
  /**
   * The connection failed permanently (rejected by the server, or the
   * session died mid-observation). Transient network drops are NOT reported
   * here — the browser reconnects automatically and the server re-emits the
   * current durable state.
   */
  onConnectionError?: (reason: string) => void
}

/** The stream URL for a job (the same configured API base as every call). */
function jobStreamUrl(jobId: string): string {
  return apiUrl(`/api/message/jobs/${encodeURIComponent(jobId)}/stream`)
}

/**
 * Observe one durable message job until its terminal outcome.
 *
 * Returns a dispose function that closes the stream (component unmount,
 * superseded observation). Safe to call repeatedly; each call owns its own
 * EventSource.
 */
export function observeMessageJob(
  jobId: string,
  handlers: ObserveMessageJobHandlers,
): () => void {
  const source = new EventSource(jobStreamUrl(jobId), { withCredentials: true })
  let finished = false

  const close = () => {
    if (finished) return
    finished = true
    source.close()
  }

  source.addEventListener('status', (frame: MessageEvent) => {
    let event: MessageJobStreamEvent | null = null
    try {
      event = JSON.parse(frame.data as string) as MessageJobStreamEvent
    } catch {
      return // a malformed frame is ignored; the next frame repairs the view
    }
    if (!event || event.jobId !== jobId) return
    if (isTerminalJobStatus(event.status)) {
      close()
      handlers.onTerminal(event)
      return
    }
    handlers.onEvent(event)
  })

  source.onerror = () => {
    if (finished) return
    if (source.readyState === EventSource.CLOSED) {
      // The server rejected the connection (or ended it without a terminal
      // frame we accepted) — no automatic retry is coming.
      close()
      handlers.onConnectionError?.('The live update connection was closed by the server.')
      return
    }
    // readyState CONNECTING: a transient drop — the browser reconnects and
    // the server re-emits the current durable state.
  }

  return close
}
