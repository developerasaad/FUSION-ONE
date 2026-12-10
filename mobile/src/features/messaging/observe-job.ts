// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Message job observation — the MOBILE PLATFORM ADAPTER of the durable job
 * observation contract (the mobile counterpart of the web target's SSE
 * consumer, web/src/platform/messaging/job-stream.ts).
 *
 * TRANSPORT CHOICE (documented, per the batch mandate): the web target
 * observes GET /api/message/jobs/:jobId/stream over Server-Sent Events —
 * the browser's EventSource, which does not exist as a platform primitive
 * on React Native (a native SSE client would need a new dependency, which
 * this batch forbids). The mobile adapter therefore observes the SAME
 * durable PostgreSQL state the stream observes by POLLING the per-job
 * detail read (GET /api/message/jobs/:jobId — the exact read the stream's
 * frames are derived from) on a short interval until the job reaches a
 * terminal state. The classification, the event payload shape
 * (MessageJobStreamEvent) and the terminal vocabulary
 * (isTerminalJobStatus) are the SAME canonical core definitions the web
 * adapter consumes — only the delivery transport differs, and the honest
 * consequence is a bounded observation delay (the poll interval), never a
 * different outcome: a terminal frame can only be produced from the
 * server's own durable row.
 *
 * End-of-observation policy (mirroring the web adapter's connection-error
 * contract): a 404 (the job is unknown) or a run of consecutive failed
 * polls ends the observation silently — the durable job rows and Message
 * History remain the source of truth, exactly what this observer polls.
 */
import { ApiError } from '@/platform/api/client'
import {
  isTerminalJobStatus,
  type MessageJobRow,
  type MessageJobStatus,
  type MessageJobStreamEvent,
} from '@fusion-one/core'

import { fetchMessageJob } from './api'

/** The poll interval — the bounded observation delay (2.5s). */
const POLL_INTERVAL_MS = 2_500

/**
 * The observation ceiling: a job that never settles (e.g. the dispatcher is
 * paused server-side) must not poll forever. The web stream stays open
 * indefinitely; the honest mobile bound ends the silent observation after
 * five minutes — the durable rows remain readable on the history surface.
 */
const MAX_OBSERVATION_MS = 5 * 60 * 1000

/** Consecutive failed polls tolerated before the observation ends. */
const MAX_CONSECUTIVE_FAILURES = 3

export interface ObserveMessageJobHandlers {
  /** Called for every observed state (including the first read). */
  onEvent?: (event: MessageJobStreamEvent) => void
  /** Called exactly once when a terminal state is observed. */
  onTerminal: (event: MessageJobStreamEvent) => void
  /**
   * The observation ended without a terminal frame (unknown job, a run of
   * failed polls, or the observation ceiling) — the web adapter's
   * connection-error contract.
   */
  onConnectionError?: (reason: string) => void
}

/** Project one durable job row onto the observation event payload. */
function eventFromJob(job: MessageJobRow): MessageJobStreamEvent {
  const event: MessageJobStreamEvent = {
    jobId: job.id,
    status: job.status as MessageJobStatus,
  }
  if (job.last_error_code != null) event.lastErrorCode = job.last_error_code
  if (job.last_error_message != null) event.lastErrorMessage = job.last_error_message
  if (job.product_error != null) {
    event.productCode = job.product_error.code
    event.productMessage = job.product_error.message
  }
  return event
}

/**
 * Observe one durable message job until its terminal outcome (or the
 * observation end). Returns a dispose function that stops the polling
 * (component unmount, superseded observation). Safe to call repeatedly;
 * each call owns its own timer chain.
 */
export function observeMessageJob(
  jobId: string,
  handlers: ObserveMessageJobHandlers,
): () => void {
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const startedAt = Date.now()
  let failures = 0

  const finish = (reason?: string) => {
    if (disposed) return
    disposed = true
    if (timer != null) {
      clearTimeout(timer)
      timer = null
    }
    if (reason != null) handlers.onConnectionError?.(reason)
  }

  const deliver = (event: MessageJobStreamEvent) => {
    if (disposed) return
    if (isTerminalJobStatus(event.status)) {
      finish()
      handlers.onTerminal(event)
      return
    }
    handlers.onEvent?.(event)
  }

  const poll = async () => {
    if (disposed) return
    try {
      const body = await fetchMessageJob(jobId)
      failures = 0
      if (disposed) return
      if (body.job == null) {
        // Unknown job — the same fail-closed answer the rejected stream
        // connection produces; the observation ends.
        finish('The message job could not be found.')
        return
      }
      deliver(eventFromJob(body.job))
    } catch (cause) {
      if (disposed) return
      if (cause instanceof ApiError && cause.status === 404) {
        finish('The message job could not be found.')
        return
      }
      failures += 1
      if (failures >= MAX_CONSECUTIVE_FAILURES) {
        finish('The live job status could not be refreshed.')
        return
      }
    }
    if (disposed) return
    if (Date.now() - startedAt >= MAX_OBSERVATION_MS) {
      finish('The job observation window ended.')
      return
    }
    timer = setTimeout(() => void poll(), POLL_INTERVAL_MS)
  }

  void poll()

  return () => finish()
}
