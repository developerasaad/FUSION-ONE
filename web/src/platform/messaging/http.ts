// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Authenticated HTTP client for the FUSION ONE Message System API
 * (/api/message/*).
 *
 * Every call rides the ONE cookie-session API client (apiFetch): the
 * `fusion_session` cookie authenticates (HttpOnly, same-origin — the browser
 * attaches it automatically) and errors surface the canonical envelope as
 * ApiError. This module is the ONLY place that knows the Message System's
 * HTTP paths.
 */
import { apiFetch } from '@/platform/api/client'
import type {
  IntegrationSyncResult,
  MessageDelivery,
  MessageJob,
  MessageJobStatus,
  MessageSendOutcome,
  MessageSettings,
  MessageSettingsPatch,
  MessagingOverview,
  PaymentDetails,
  PaymentDetailsPatch,
  PaymentDetailsSendResult,
  ReminderConfig,
  ReminderUpsertResult,
} from './types'

/** One message_jobs row as the list endpoints return it (no deliveries). */
export type MessageJobRow = Omit<MessageJob, 'deliveries'>

/** One authenticated JSON request. GETs are bounded (8s); writes use the
 *  API client's defaults (30s). */
function request<T>(
  path: string,
  init: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  return apiFetch<T>(path, {
    method: init.method ?? 'GET',
    ...(init.body !== undefined ? { body: init.body } : {}),
    ...(init.signal !== undefined ? { signal: init.signal } : {}),
    ...(init.method === 'GET' ? { timeoutMs: 8000 } : {}),
  })
}

// ─── Overview / settings ─────────────────────────────────────────────────────

/** GET /api/message/overview — integration + job health. */
export function fetchMessagingOverview(signal?: AbortSignal): Promise<MessagingOverview> {
  return request<MessagingOverview>('/api/message/overview', { signal })
}

/** GET /api/message/settings — the five automatic-sending switches (the
 *  backend answers the singleton with false defaults when unconfigured). */
export function fetchMessageSettings(signal?: AbortSignal): Promise<{ settings: MessageSettings }> {
  return request<{ settings: MessageSettings }>('/api/message/settings', { signal })
}

/** PUT /api/message/settings (OWNER ONLY) — partial switch update. */
export function putMessageSettings(
  patch: MessageSettingsPatch,
): Promise<{ settings: MessageSettings }> {
  return request<{ settings: MessageSettings }>('/api/message/settings', {
    method: 'PUT',
    body: patch,
  })
}

/** POST /api/message/jobs/:jobId/retry (OWNER ONLY, confirm: true). */
export function retryMessageJob(jobId: string): Promise<{
  success: boolean
  jobId: string
  status: string
}> {
  return request(`/api/message/jobs/${jobId}/retry`, { method: 'POST', body: { confirm: true } })
}

/** POST /api/message/jobs/:jobId/cancel — pending jobs only. */
export function cancelMessageJob(jobId: string): Promise<{
  success: boolean
  jobId: string
  status: string
}> {
  return request(`/api/message/jobs/${jobId}/cancel`, { method: 'POST', body: {} })
}

// ─── Jobs / history (read models) ────────────────────────────────────────────

/** The list-endpoint filter (GET /api/message/jobs). */
export interface MessageJobsQuery {
  /** Comma-separated status set (absent = all statuses). */
  statuses?: readonly MessageJobStatus[]
  /** Keyset cursor: only jobs created strictly before this ISO timestamp. */
  before?: string
  /** Page size (1–200). */
  limit?: number
  /** Business-object filter — sets the `{refType}_id` query parameter. */
  refType?: 'sale' | 'purchase' | 'proforma' | 'payment_in' | 'payment_out'
  refId?: string
}

/** GET /api/message/jobs — the keyset-paginated history list (created_at
 *  DESC, rows carry no deliveries). */
export function fetchMessageJobs(
  query: MessageJobsQuery = {},
  signal?: AbortSignal,
): Promise<{ jobs: MessageJobRow[] }> {
  const params = new URLSearchParams()
  if (query.statuses && query.statuses.length > 0) {
    params.set('statuses', query.statuses.join(','))
  }
  if (query.before) {
    params.set('before', query.before)
  }
  if (query.limit !== undefined) {
    params.set('limit', String(query.limit))
  }
  if (query.refType && query.refId) {
    params.set(`${query.refType}_id`, query.refId)
  }
  const qs = params.toString()
  return request<{ jobs: MessageJobRow[] }>(`/api/message/jobs${qs ? `?${qs}` : ''}`, { signal })
}

/** GET /api/message/jobs/:jobId — one job row + its delivery attempts
 *  (ordered attempt_number ASC). */
export function fetchMessageJob(jobId: string, signal?: AbortSignal): Promise<{
  job: MessageJobRow | null
  deliveries: MessageDelivery[]
}> {
  return request(`/api/message/jobs/${jobId}`, { signal })
}

// ─── Manual sends (durable intent + transactional wake-up; never inline Meta) ──

/** POST /api/message/send/sale/:saleId */
export function sendSaleInvoice(saleId: string): Promise<MessageSendOutcome> {
  return request(`/api/message/send/sale/${saleId}`, { method: 'POST', body: {} })
}

/** POST /api/message/send/purchase/:purchaseId */
export function sendPurchaseInvoice(purchaseId: string): Promise<MessageSendOutcome> {
  return request(`/api/message/send/purchase/${purchaseId}`, { method: 'POST', body: {} })
}

/** POST /api/message/send/proforma/:proformaId */
export function sendProformaInvoice(proformaId: string): Promise<MessageSendOutcome> {
  return request(`/api/message/send/proforma/${proformaId}`, { method: 'POST', body: {} })
}

/** POST /api/message/send/payment-in/:paymentId/receipt */
export function sendPaymentInReceipt(paymentId: string): Promise<MessageSendOutcome> {
  return request(`/api/message/send/payment-in/${paymentId}/receipt`, {
    method: 'POST',
    body: {},
  })
}

/** POST /api/message/send/payment-out/:paymentId/receipt */
export function sendPaymentOutReceipt(paymentId: string): Promise<MessageSendOutcome> {
  return request(`/api/message/send/payment-out/${paymentId}/receipt`, {
    method: 'POST',
    body: {},
  })
}

/** POST /api/message/send/sale/:saleId/statement */
export function sendSaleStatement(saleId: string): Promise<MessageSendOutcome> {
  return request(`/api/message/send/sale/${saleId}/statement`, { method: 'POST', body: {} })
}

/** POST /api/message/send/purchase/:purchaseId/statement */
export function sendPurchaseStatement(purchaseId: string): Promise<MessageSendOutcome> {
  return request(`/api/message/send/purchase/${purchaseId}/statement`, {
    method: 'POST',
    body: {},
  })
}

// ─── Reminders (invoice-level) ───────────────────────────────────────────────

/** GET /api/message/reminder/:saleId — the config (null when unconfigured). */
export function fetchReminderConfig(
  saleId: string,
  signal?: AbortSignal,
): Promise<{ config: ReminderConfig | null }> {
  return request<{ config: ReminderConfig | null }>(`/api/message/reminder/${saleId}`, { signal })
}

/** PUT /api/message/reminder/:saleId — create/update the reminder config. */
export function putReminderConfig(
  saleId: string,
  body: { enabled: boolean; frequencyDays: number; maxReminders: number },
): Promise<ReminderUpsertResult> {
  return request<ReminderUpsertResult>(`/api/message/reminder/${saleId}`, {
    method: 'PUT',
    body,
  })
}

/** POST /api/message/reminder/:saleId/send-now — 202 durable intent. */
export function sendReminderNow(saleId: string): Promise<{
  success: boolean
  jobId: string
  status: string
}> {
  return request(`/api/message/reminder/${saleId}/send-now`, { method: 'POST', body: {} })
}

// ─── Payment details (owner only) ────────────────────────────────────────────

/** GET /api/message/payment-details (OWNER) — the ONE UPI payment
 *  destination (UPI ID + QR) with a short-lived preview URL. */
export function fetchPaymentDetails(signal?: AbortSignal): Promise<{ paymentDetails: PaymentDetails }> {
  return request<{ paymentDetails: PaymentDetails }>('/api/message/payment-details', { signal })
}

/** PUT /api/message/payment-details (OWNER) — atomic configuration save
 *  (enabled / UPI ID; the QR image itself flows through the dedicated
 *  upload endpoint below). */
export function updatePaymentDetails(
  patch: PaymentDetailsPatch,
): Promise<{ paymentDetails: PaymentDetails }> {
  return request<{ paymentDetails: PaymentDetails }>('/api/message/payment-details', {
    method: 'PUT',
    body: patch,
  })
}

/** POST /api/message/payment-details/send (OWNER) — manual "Send payment
 *  details" to a party; the backend owns the 24h suppression and the
 *  customer-service-window rule. */
export function sendPaymentDetails(partyId: string): Promise<PaymentDetailsSendResult> {
  return request<PaymentDetailsSendResult>('/api/message/payment-details/send', {
    method: 'POST',
    body: { partyId },
  })
}

// ─── Integration health sync (owner only) ───────────────────────────────────

/** POST /api/message/integration/whatsapp/sync (OWNER) — read-only Meta
 *  health check that refreshes the integration telemetry rendered by the
 *  Overview card (GET /api/message/overview is the one status read). */
export function syncIntegration(): Promise<IntegrationSyncResult> {
  return request<IntegrationSyncResult>('/api/message/integration/whatsapp/sync', {
    method: 'POST',
    body: {},
  })
}
