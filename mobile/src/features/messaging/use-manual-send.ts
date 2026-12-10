// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useManualMessageSend — the MOBILE mirror of the web target's ONE behavior
 * layer for manual WhatsApp sends (web/src/features/messaging/
 * useManualMessageSend.ts). The contract is unchanged:
 *
 *   POST (durable intent) → 202 + jobId → neutral queued feedback
 *     → observe the job (the polling adapter — observe-job.ts; the SSE
 *       stream stays a web-only transport) → truthful TERMINAL feedback
 *       only: succeeded / failed (the product-level reason) / ambiguous
 *       (never success) / cancelled.
 *
 * Queue creation is NOT success: no success claim is made at HTTP 202. Cache
 * repair is surgical and happens exactly twice per lifecycle — at enqueue
 * (the object's own job rows) and once at the terminal state (the affected
 * messaging families; alerts only when a failure changed them).
 *
 * FEEDBACK TRANSPORT (the one mobile difference): the mobile application has
 * no toast system — the platform's honest notice surface is the
 * alertDialog. The neutral in-progress state at 202 belongs to the sending
 * surface (its own busy/queued presentation); the hook surfaces the TRUTHFUL
 * TERMINAL outcome as a platform notice with the web layer's exact copy,
 * and the friendlySendFailure fold below carries the product-code mapping
 * for immediate HTTP rejections (the same ApiError fold the web keeps in
 * its whatsappErrors.ts — the friendlyWhatsAppMessage vocabulary itself is
 * the core's).
 */
import { useCallback, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { alertDialog } from '@/platform/confirm'
import { ApiError } from '@/platform/api/client'
import { friendlyWhatsAppMessage, type MessageJobStreamEvent } from '@fusion-one/core'

import { observeMessageJob } from './observe-job'
import { messageKeys, messagingKeys } from './keys'

/** The business object a manual send targets (for precise cache repair). */
export interface ManualSendTarget {
  refType: 'sale' | 'purchase' | 'proforma' | 'payment_in' | 'payment_out'
  refId: string
}

/** The minimal response shape a manual send must return to be observable. */
export interface ManualSendOutcome {
  jobId?: string
}

/** Per-call options for one manual send. */
export interface ManualSendOptions {
  /** The business object the job references (for precise cache repair). */
  target?: ManualSendTarget
  /** Extra query keys to invalidate at the terminal state (surface-specific
   * reads that a completed send changes, e.g. the reminder configuration). */
  extraTerminalKeys?: ReadonlyArray<readonly unknown[]>
}

/** One safe failure message for a manual-send HTTP rejection: prefer the
 *  backend's product code (the ApiError carries it), fall back to the
 *  generic friendly text. Never renders raw provider bodies (the mobile
 *  fold of the web whatsappErrors.ts). */
export function friendlySendFailure(cause: unknown, fallback?: string): string {
  const code = cause instanceof ApiError ? cause.code : null
  if (code) {
    // Known product codes get their specific text; anything else (an
    // unexpected server message) uses the generic wording — never raw.
    switch (code) {
      case 'WHATSAPP_TEMPLATE_MISSING':
      case 'WHATSAPP_TEMPLATE_UNAVAILABLE':
        return friendlyWhatsAppMessage('WHATSAPP_TEMPLATE_UNAVAILABLE')
      case 'PARTY_PHONE_MISSING':
        return friendlyWhatsAppMessage('PARTY_PHONE_MISSING')
      case 'REMINDER_NOT_ELIGIBLE':
        return friendlyWhatsAppMessage('REMINDER_NOT_ELIGIBLE')
      case 'MESSAGE_JOB_CONFLICT':
        return 'A message for this document is already being delivered.'
    }
  }
  return fallback ?? friendlyWhatsAppMessage('WHATSAPP_SEND_FAILED')
}

export function useManualMessageSend(noun: string) {
  const queryClient = useQueryClient()

  // One observation per in-flight job (a surface may start several sends
  // before any finishes); disposed on unmount.
  const observations = useRef(new Map<string, () => void>())
  useEffect(() => {
    const pending = observations.current
    return () => {
      for (const dispose of pending.values()) dispose()
      pending.clear()
    }
  }, [])

  /** Surgical cache repair after the terminal state — once per lifecycle. */
  const repairAfterTerminal = useCallback(
    (event: MessageJobStreamEvent, options: ManualSendOptions) => {
      void queryClient.invalidateQueries({ queryKey: messageKeys.job(event.jobId) })
      void queryClient.invalidateQueries({ queryKey: ['messaging', 'jobs'] })
      void queryClient.invalidateQueries({ queryKey: messagingKeys.overview })
      if (options.target) {
        void queryClient.invalidateQueries({
          queryKey: messageKeys.jobsForRef(options.target.refType, options.target.refId),
        })
      }
      for (const key of options.extraTerminalKeys ?? []) {
        void queryClient.invalidateQueries({ queryKey: [...key] })
      }
      // Only failures change the alerts (the DB trigger opens/resolves an
      // alert occurrence on the attention-state transitions); a successful
      // send adds no alert.
      if (event.status === 'failed' || event.status === 'ambiguous') {
        void queryClient.invalidateQueries({ queryKey: ['alerts'] })
      }
    },
    [queryClient],
  )

  const handleTerminal = useCallback(
    (event: MessageJobStreamEvent, options: ManualSendOptions) => {
      switch (event.status) {
        case 'succeeded':
          alertDialog({
            title: `${noun} sent`,
            message: `${noun} sent successfully.`,
          })
          break
        case 'failed':
          // Product-level feedback only (mandate §35): the backend's safe
          // text for the outcome code — never raw provider detail.
          alertDialog({
            title: `${noun} send failed`,
            message: event.productMessage ?? friendlyWhatsAppMessage(event.productCode),
          })
          break
        case 'ambiguous':
          alertDialog({
            title: `${noun} delivery unclear`,
            message:
              event.productMessage ??
              friendlyWhatsAppMessage('WHATSAPP_DELIVERY_UNCLEAR'),
          })
          break
        case 'cancelled':
          alertDialog({
            title: `${noun} send cancelled`,
            message: event.productMessage ?? 'The send was cancelled before delivery.',
          })
          break
      }
      repairAfterTerminal(event, options)
    },
    [noun, repairAfterTerminal],
  )

  /**
   * Execute one manual send. The HTTP call itself is the caller's (errors
   * propagate for surface-specific failure handling); when the outcome
   * carries a durable jobId, this hook observes the job (the polling
   * adapter) to its truthful terminal outcome and surfaces it as the
   * platform notice.
   */
  const send = useCallback(
    async <T extends ManualSendOutcome>(
      invoke: () => Promise<T>,
      options: ManualSendOptions = {},
    ): Promise<T> => {
      const target = options.target
      const outcome = await invoke()
      if (!outcome.jobId) return outcome

      // The object's own job rows refresh immediately so its durable
      // status strip reflects the queued intent (the neutral in-progress
      // state at 202 belongs to the sending surface — queue creation is
      // never presented as success).
      if (target) {
        void queryClient.invalidateQueries({
          queryKey: messageKeys.jobsForRef(target.refType, target.refId),
        })
      }

      const jobId = outcome.jobId
      observations.current.get(jobId)?.() // supersede any prior observation
      observations.current.set(
        jobId,
        observeMessageJob(jobId, {
          onEvent: () => {
            // Transient states carry no user-facing action; the durable
            // rows are repaired once at the terminal state.
          },
          onTerminal: (event) => {
            observations.current.delete(jobId)
            handleTerminal(event, options)
          },
          // A permanently failed observation ends silently: the durable
          // job rows and Message History remain the source of truth (they
          // are exactly what this observer polls).
          onConnectionError: () => {
            observations.current.delete(jobId)
          },
        }),
      )
      return outcome
    },
    [queryClient, handleTerminal],
  )

  return { send }
}
