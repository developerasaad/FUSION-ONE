// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Message System TanStack Query hooks — the ONE data layer for the Messaging
 * area and every messaging consumer (invoice share strip, reminder dialog,
 * payments surfaces).
 *
 * Query keys are namespaced ['messaging', …] — the backend-driven reads
 * (overview / settings / jobs / job / payment-details / reminder) plus the
 * per-entity jobs-ref read used by the durable status strips. Every read is
 * an authenticated /api/message/* call through the
 * platform HTTP client (cookie session). Owner-only reads/mutations are
 * gated through the session context (user_type === 'owner') — the same
 * gating pattern the Settings page uses (reads disabled for regular users;
 * the owner-only ACTION surfaces are hidden in the components).
 *
 * Unified application milestone 2 (batch 5b): the messaging wire types and
 * endpoint identities live in @fusion-one/core (domains/messaging/
 * contracts.ts); the platform modules re-export them for path stability and
 * keep ALL fetch mechanics. This module keeps the TanStack hooks and the
 * messaging cache-key families.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSession } from '@/components/providers/SessionProvider'
import { ApiError } from '@/platform/api/client'
import * as api from '@/platform/messaging/http'
import type { QueryClient } from '@tanstack/react-query'
import type {
  MessageDelivery,
  MessageJob,
  MessageJobStatus,
  MessageSettings,
  MessageSettingsPatch,
  PaymentDetailsPatch,
  ReminderConfig,
} from '@/platform/messaging/types'

// ─── Query keys ──────────────────────────────────────────────────────────────

export const messagingKeys = {
  overview: ['messaging', 'overview'] as const,
  settings: ['messaging', 'settings'] as const,
  jobs: (filter: { statuses?: readonly MessageJobStatus[] }) =>
    ['messaging', 'jobs', filter] as const,
  paymentDetails: ['messaging', 'payment-details'] as const,
  reminder: (saleId: string) => ['messaging', 'reminder', saleId] as const,
}

export const messageKeys = {
  job: (jobId: string) => ['messaging', 'job', jobId] as const,
  /** Per-business-object job rows (durable status strips). */
  jobsForRef: (refType: string, refId: string) =>
    ['message', 'jobs-ref', refType, refId] as const,
}

/** A cheap live surface — fresh enough for event-driven invalidation. */
const STALE_TIME = 15_000

/** The settings read's neutral fallback (the API answers false defaults,
 *  but a missing body must never crash the switches). */
const ALL_SETTINGS_OFF: MessageSettings = {
  autoSendSale: false,
  autoSendPurchase: false,
  autoSendProforma: false,
  autoSendReceiptIn: false,
  autoSendReceiptOut: false,
}

// ─── Overview ────────────────────────────────────────────────────────────────

/** The Messaging Overview read model (integration + job health). */
export function useMessagingOverview() {
  return useQuery({
    queryKey: messagingKeys.overview,
    queryFn: ({ signal }) => api.fetchMessagingOverview(signal),
    staleTime: STALE_TIME,
  })
}

// ─── Settings (auto-send switches) ───────────────────────────────────────────

/** The five automatic-sending switches — GET /api/message/settings (the
 *  backend answers the message_settings singleton with false defaults when
 *  no row exists; the write stays an owner-authorized command). */
export function useMessageSettings() {
  return useQuery({
    queryKey: messagingKeys.settings,
    queryFn: async ({ signal }): Promise<{ settings: MessageSettings }> => {
      const body = await api.fetchMessageSettings(signal)
      return { settings: body.settings ?? ALL_SETTINGS_OFF }
    },
    staleTime: STALE_TIME,
  })
}

/** PUT /api/message/settings — OWNER ONLY (the UI hides editing for users). */
export function useUpdateMessageSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (patch: MessageSettingsPatch) => api.putMessageSettings(patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: messagingKeys.settings })
    },
  })
}

// ─── Jobs / history ──────────────────────────────────────────────────────────

/** The filterable History list — keyset-paginated (created_at DESC) through
 *  GET /api/message/jobs (deliveries are attached in the job-detail read). */
export function useMessageJobs(filter: {
  statuses?: readonly MessageJobStatus[]
  pageSize?: number
}) {
  const pageSize = filter.pageSize ?? 50
  return useInfiniteQuery({
    queryKey: messagingKeys.jobs({ statuses: filter.statuses }),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }): Promise<{ jobs: MessageJob[] }> => {
      const body = await api.fetchMessageJobs({
        statuses: filter.statuses,
        limit: pageSize,
        ...(pageParam ? { before: pageParam } : {}),
      }, signal)
      // The list read carries no deliveries — normalize the shape.
      return { jobs: body.jobs.map((row) => ({ ...row, deliveries: [] })) }
    },
    getNextPageParam: (lastPage) => {
      const rows = lastPage.jobs
      if (rows.length < pageSize) return undefined
      return rows[rows.length - 1]?.created_at
    },
    staleTime: STALE_TIME,
  })
}

/** One job (with deliveries) — the History details surface; GET
 *  /api/message/jobs/:jobId returns the job row and its delivery attempts. */
export function useMessageJob(jobId: string | null) {
  return useQuery({
    queryKey: messageKeys.job(jobId ?? 'none'),
    queryFn: async ({ signal }): Promise<{ job: MessageJob }> => {
      let body: { job: api.MessageJobRow | null; deliveries: MessageDelivery[] }
      try {
        body = await api.fetchMessageJob(jobId as string, signal)
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 404) {
          throw new Error('Message job not found.')
        }
        throw cause
      }
      if (!body.job) throw new Error('Message job not found.')
      return {
        job: {
          ...body.job,
          deliveries: body.deliveries ?? [],
        },
      }
    },
    enabled: jobId !== null,
    staleTime: STALE_TIME,
  })
}

/** POST /api/message/jobs/:jobId/retry — OWNER ONLY (confirm modal in UI). */
export function useRetryMessageJob() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (jobId: string) => api.retryMessageJob(jobId),
    onSuccess: (_data, jobId) => {
      invalidateMessageJobCaches(queryClient, jobId)
    },
  })
}

/** POST /api/message/jobs/:jobId/cancel — pending jobs only. */
export function useCancelMessageJob() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (jobId: string) => api.cancelMessageJob(jobId),
    onSuccess: (_data, jobId) => {
      invalidateMessageJobCaches(queryClient, jobId)
    },
  })
}

/** Invalidate the caches one job's lifecycle change touches. */
export function invalidateMessageJobCaches(queryClient: QueryClient, jobId?: string): void {
  void queryClient.invalidateQueries({ queryKey: messagingKeys.overview })
  void queryClient.invalidateQueries({ queryKey: ['messaging', 'jobs'] })
  void queryClient.invalidateQueries({ queryKey: ['message', 'jobs-ref'] })
  // Failed jobs open alerts (maintained transactionally by the DB trigger);
  // a lifecycle change may have opened or resolved one.
  void queryClient.invalidateQueries({ queryKey: ['alerts'] })
  if (jobId) {
    void queryClient.invalidateQueries({ queryKey: messageKeys.job(jobId) })
  }
}

// ─── Per-business-object job rows (durable status strips) ────────────────────

/**
 * The message jobs for one business object (newest first), read through
 * GET /api/message/jobs?{refType}_id=…&limit=10. This is the durable
 * status source for the invoice share strip and the reminder dialog: the
 * persistent truth lives in message_jobs; mutations and the send flow's
 * job observation refresh this cache on completion.
 */
export function useMessageJobsForRef(
  refType: 'sale' | 'purchase' | 'proforma' | 'payment_in' | 'payment_out',
  refId: string,
) {
  return useQuery({
    queryKey: messageKeys.jobsForRef(refType, refId),
    queryFn: async ({ signal }): Promise<MessageJob[]> => {
      const body = await api.fetchMessageJobs({ refType, refId, limit: 10 }, signal)
      // The list read carries no deliveries — normalize the shape.
      return body.jobs.map((row) => ({ ...row, deliveries: [] }))
    },
    staleTime: STALE_TIME,
  })
}

// ─── Payment details (OWNER ONLY) ────────────────────────────────────────────

/** The ONE UPI payment destination (UPI ID + QR) — owner only. */
export function usePaymentDetails(enabled = true) {
  const { isOwner } = useSession()
  return useQuery({
    queryKey: messagingKeys.paymentDetails,
    queryFn: ({ signal }) => api.fetchPaymentDetails(signal),
    enabled: enabled && isOwner,
    staleTime: 30_000,
  })
}

/** PUT /api/message/payment-details — OWNER ONLY (atomic configuration
 *  save; the QR image itself flows through the upload endpoint). */
export function useUpdatePaymentDetails() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (patch: PaymentDetailsPatch) => api.updatePaymentDetails(patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: messagingKeys.paymentDetails })
      void queryClient.invalidateQueries({ queryKey: messagingKeys.overview })
    },
  })
}

/** POST /api/message/payment-details/send — OWNER ONLY manual send; the
 *  backend is the authority for the 24h suppression and service window. */
export function useSendPaymentDetails() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (partyId: string) => api.sendPaymentDetails(partyId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: messagingKeys.overview })
    },
  })
}


// ─── Integration health sync (OWNER ONLY) ─────────────────────────────────

/** POST /api/message/integration/whatsapp/sync — OWNER ONLY read-only
 *  Meta health check that refreshes the telemetry the Overview card
 *  renders (the overview endpoint is the one status read); a successful
 *  verification is also the explicit safe-resume mechanism for a dispatcher
 *  paused by a provider-wide auth failure. */
export function useSyncIntegration() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.syncIntegration(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: messagingKeys.overview })
    },
  })
}

// ─── Reminders (invoice-level) ───────────────────────────────────────────────

/** The sale's reminder configuration (null when unconfigured) — GET
 *  /api/message/reminder/:saleId. */
export function useReminderConfig(saleId: string, enabled = true) {
  return useQuery({
    queryKey: messagingKeys.reminder(saleId),
    queryFn: ({ signal }): Promise<{ config: ReminderConfig | null }> => api.fetchReminderConfig(saleId, signal),
    enabled: enabled && saleId !== '',
    staleTime: STALE_TIME,
  })
}

/** PUT /api/message/reminder/:saleId — create/update the config. */
export function useUpsertReminderConfig() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      saleId: string
      enabled: boolean
      frequencyDays: number
      maxReminders: number
    }) => api.putReminderConfig(input.saleId, input),
    onSuccess: (_data, input) => {
      void queryClient.invalidateQueries({ queryKey: messagingKeys.reminder(input.saleId) })
      void queryClient.invalidateQueries({
        queryKey: messageKeys.jobsForRef('sale', input.saleId),
      })
    },
  })
}

/** POST /api/message/reminder/:saleId/send-now — a durable reminder intent. */
export function useSendReminderNow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (saleId: string) => api.sendReminderNow(saleId),
    onSuccess: (_data, saleId) => {
      void queryClient.invalidateQueries({ queryKey: messageKeys.jobsForRef('sale', saleId) })
      void queryClient.invalidateQueries({ queryKey: messagingKeys.reminder(saleId) })
    },
  })
}

// ─── Type re-exports for consumers ───────────────────────────────────────────

export type { MessageJob, MessageJobStatus } from '@/platform/messaging/types'
export type { PaymentDetails, PaymentDetailsPatch } from '@/platform/messaging/types'
