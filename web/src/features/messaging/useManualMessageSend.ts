// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useManualMessageSend — the ONE behavior layer for manual WhatsApp sends.
 *
 * Every manual send surface (invoice share strip, list-row quick actions,
 * payment receipts/statements, payment reminders, payment details) flows
 * through this hook, which owns the finalized manual-send contract:
 *
 *   POST (durable intent) → 202 + jobId → neutral "Sending…" feedback
 *     → observe the job over SSE → truthful TERMINAL feedback only:
 *        succeeded  → success toast ("… sent successfully.")
 *        failed     → error toast with the actionable reason
 *        ambiguous  → truthful uncertain-delivery warning (never success)
 *        cancelled  → the actual cancellation outcome
 *
 * Queue creation is NOT success: no success toast is shown at HTTP 202.
 * Cache repair is surgical and happens exactly twice per lifecycle — at
 * enqueue (the object's own job rows) and once at the terminal state (the
 * affected messaging families; alerts only when a failure changed them) —
 * never per transient transition.
 *
 * Unified application milestone 2 (batch 5b): the SSE event payload type,
 * the terminal-state classification and the product-level outcome vocabulary
 * live in @fusion-one/core (domains/messaging/contracts.ts) — consumed here
 * through the path-stable platform adapters (job-stream.ts /
 * whatsappErrors.ts), so this hook's behavior is unchanged.
 */
import { useCallback, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/ui/Toast'
import { observeMessageJob } from '@/platform/messaging/job-stream'
import type { MessageJobStreamEvent } from '@/platform/messaging/job-stream'
import { messageKeys, messagingKeys } from '@/features/messaging/queries'
import { friendlyWhatsAppMessage } from '@/features/messaging/whatsappErrors'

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

export function useManualMessageSend(noun: string) {
  const { success, error, toast } = useToast()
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
          success(`${noun} sent successfully.`)
          break
        case 'failed':
          // Product-level feedback only (mandate §35): the backend's safe
          // text for the outcome code — never raw provider detail.
          error(`${noun} send failed`, event.productMessage ?? friendlyWhatsAppMessage(event.productCode))
          break
        case 'ambiguous':
          toast({
            type: 'warning',
            title: `${noun} delivery unclear`,
            message:
              event.productMessage ??
              friendlyWhatsAppMessage('WHATSAPP_DELIVERY_UNCLEAR'),
          })
          break
        case 'cancelled':
          toast({
            type: 'info',
            title: `${noun} send cancelled`,
            message: event.productMessage ?? 'The send was cancelled before delivery.',
          })
          break
      }
      repairAfterTerminal(event, options)
    },
    [noun, success, error, toast, repairAfterTerminal],
  )

  /**
   * Execute one manual send. The HTTP call itself is the caller's (errors
   * propagate for surface-specific failure handling); when the outcome
   * carries a durable jobId, this hook shows the neutral in-progress
   * feedback and observes the job to its truthful terminal outcome.
   */
  const send = useCallback(
    async <T extends ManualSendOutcome>(
      invoke: () => Promise<T>,
      options: ManualSendOptions = {},
    ): Promise<T> => {
      const target = options.target
      const outcome = await invoke()
      if (!outcome.jobId) return outcome

      // Neutral in-progress state at 202 — explicitly not a success claim.
      toast({
        type: 'info',
        title: `Sending ${noun}…`,
        message: 'You will be notified when WhatsApp delivery completes.',
      })
      // The object's own job rows refresh immediately so its durable
      // status strip reflects the queued intent.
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
            // Transient states (pending/processing/awaiting_delivery) carry
            // no user-facing action; the durable rows are repaired once at
            // the terminal state.
          },
          onTerminal: (event) => {
            observations.current.delete(jobId)
            handleTerminal(event, options)
          },
          // A permanent connection failure ends the observation silently:
          // the durable job rows and Message History remain the source of
          // truth (they are exactly what the stream observes).
          onConnectionError: () => {
            observations.current.delete(jobId)
          },
        }),
      )
      return outcome
    },
    [noun, toast, queryClient, handleTerminal],
  )

  return { send }
}
