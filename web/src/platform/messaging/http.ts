// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Authenticated HTTP client for the FUSION ONE Message System API
 * (/api/message/*) (WEB PLATFORM BINDING).
 *
 * Every call rides the ONE cookie-session API client (apiFetch): the
 * `fusion_session` cookie authenticates (HttpOnly, same-origin — the browser
 * attaches it automatically) and errors surface the canonical envelope as
 * ApiError. This module is the ONLY place that KNOWS the Message System's
 * HTTP mechanics; the endpoint identities + path builders and every wire
 * type live in @fusion-one/core (domains/messaging/contracts.ts — unified
 * application milestone 2, batch 5b), re-exported here so existing consumer
 * paths (`api.MessageJobRow`, the MessageJobsQuery filter shape) stay
 * stable during the staged migration.
 */
import { apiFetch } from '@/platform/api/client'
import {
  MESSAGE_INTEGRATION_SYNC_PATH,
  MESSAGE_OVERVIEW_PATH,
  MESSAGE_PAYMENT_DETAILS_PATH,
  MESSAGE_PAYMENT_DETAILS_SEND_PATH,
  MESSAGE_SETTINGS_PATH,
  messageJobCancelPath,
  messageJobPath,
  messageJobRetryPath,
  messageJobsPath,
  messagePaymentInReceiptSendPath,
  messagePaymentOutReceiptSendPath,
  messageProformaInvoiceSendPath,
  messagePurchaseInvoiceSendPath,
  messagePurchaseStatementSendPath,
  messageSaleInvoiceSendPath,
  messageSaleStatementSendPath,
  reminderConfigPath,
  reminderSendNowPath,
} from '@fusion-one/core'
import type {
  IntegrationSyncResult,
  MessageDelivery,
  MessageJobRow,
  MessageJobsQuery,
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

// Stable re-exports (canonical definitions live in @fusion-one/core,
// re-exported through the platform wire-contract module):
export type { MessageJobRow, MessageJobsQuery } from './types'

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
  return request<MessagingOverview>(MESSAGE_OVERVIEW_PATH, { signal })
}

/** GET /api/message/settings — the five automatic-sending switches (the
 *  backend answers the singleton with false defaults when unconfigured). */
export function fetchMessageSettings(signal?: AbortSignal): Promise<{ settings: MessageSettings }> {
  return request<{ settings: MessageSettings }>(MESSAGE_SETTINGS_PATH, { signal })
}

/** PUT /api/message/settings (OWNER ONLY) — partial switch update. */
export function putMessageSettings(
  patch: MessageSettingsPatch,
): Promise<{ settings: MessageSettings }> {
  return request<{ settings: MessageSettings }>(MESSAGE_SETTINGS_PATH, {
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
  return request(messageJobRetryPath(jobId), { method: 'POST', body: { confirm: true } })
}

/** POST /api/message/jobs/:jobId/cancel — pending jobs only. */
export function cancelMessageJob(jobId: string): Promise<{
  success: boolean
  jobId: string
  status: string
}> {
  return request(messageJobCancelPath(jobId), { method: 'POST', body: {} })
}

// ─── Jobs / history (read models) ────────────────────────────────────────────

/** GET /api/message/jobs — the keyset-paginated history list (created_at
 *  DESC, rows carry no deliveries). */
export function fetchMessageJobs(
  query: MessageJobsQuery = {},
  signal?: AbortSignal,
): Promise<{ jobs: MessageJobRow[] }> {
  return request<{ jobs: MessageJobRow[] }>(messageJobsPath(query), { signal })
}

/** GET /api/message/jobs/:jobId — one job row + its delivery attempts
 *  (ordered attempt_number ASC). */
export function fetchMessageJob(jobId: string, signal?: AbortSignal): Promise<{
  job: MessageJobRow | null
  deliveries: MessageDelivery[]
}> {
  return request(messageJobPath(jobId), { signal })
}

// ─── Manual sends (durable intent + transactional wake-up; never inline Meta) ──

/** POST /api/message/send/sale/:saleId */
export function sendSaleInvoice(saleId: string): Promise<MessageSendOutcome> {
  return request(messageSaleInvoiceSendPath(saleId), { method: 'POST', body: {} })
}

/** POST /api/message/send/purchase/:purchaseId */
export function sendPurchaseInvoice(purchaseId: string): Promise<MessageSendOutcome> {
  return request(messagePurchaseInvoiceSendPath(purchaseId), { method: 'POST', body: {} })
}

/** POST /api/message/send/proforma/:proformaId */
export function sendProformaInvoice(proformaId: string): Promise<MessageSendOutcome> {
  return request(messageProformaInvoiceSendPath(proformaId), { method: 'POST', body: {} })
}

/** POST /api/message/send/payment-in/:paymentId/receipt */
export function sendPaymentInReceipt(paymentId: string): Promise<MessageSendOutcome> {
  return request(messagePaymentInReceiptSendPath(paymentId), {
    method: 'POST',
    body: {},
  })
}

/** POST /api/message/send/payment-out/:paymentId/receipt */
export function sendPaymentOutReceipt(paymentId: string): Promise<MessageSendOutcome> {
  return request(messagePaymentOutReceiptSendPath(paymentId), {
    method: 'POST',
    body: {},
  })
}

/** POST /api/message/send/sale/:saleId/statement */
export function sendSaleStatement(saleId: string): Promise<MessageSendOutcome> {
  return request(messageSaleStatementSendPath(saleId), { method: 'POST', body: {} })
}

/** POST /api/message/send/purchase/:purchaseId/statement */
export function sendPurchaseStatement(purchaseId: string): Promise<MessageSendOutcome> {
  return request(messagePurchaseStatementSendPath(purchaseId), {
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
  return request<{ config: ReminderConfig | null }>(reminderConfigPath(saleId), { signal })
}

/** PUT /api/message/reminder/:saleId — create/update the reminder config. */
export function putReminderConfig(
  saleId: string,
  body: { enabled: boolean; frequencyDays: number; maxReminders: number },
): Promise<ReminderUpsertResult> {
  return request<ReminderUpsertResult>(reminderConfigPath(saleId), {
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
  return request(reminderSendNowPath(saleId), { method: 'POST', body: {} })
}

// ─── Payment details (owner only) ────────────────────────────────────────────

/** GET /api/message/payment-details (OWNER) — the ONE UPI payment
 *  destination (UPI ID + QR) with a short-lived preview URL. */
export function fetchPaymentDetails(signal?: AbortSignal): Promise<{ paymentDetails: PaymentDetails }> {
  return request<{ paymentDetails: PaymentDetails }>(MESSAGE_PAYMENT_DETAILS_PATH, { signal })
}

/** PUT /api/message/payment-details (OWNER) — atomic configuration save
 *  (enabled / UPI ID; the QR image itself flows through the dedicated
 *  upload endpoint below). */
export function updatePaymentDetails(
  patch: PaymentDetailsPatch,
): Promise<{ paymentDetails: PaymentDetails }> {
  return request<{ paymentDetails: PaymentDetails }>(MESSAGE_PAYMENT_DETAILS_PATH, {
    method: 'PUT',
    body: patch,
  })
}

/** POST /api/message/payment-details/send (OWNER) — manual "Send payment
 *  details" to a party; the backend owns the 24h suppression and the
 *  customer-service-window rule. */
export function sendPaymentDetails(partyId: string): Promise<PaymentDetailsSendResult> {
  return request<PaymentDetailsSendResult>(MESSAGE_PAYMENT_DETAILS_SEND_PATH, {
    method: 'POST',
    body: { partyId },
  })
}

// ─── Integration health sync (owner only) ───────────────────────────────────

/** POST /api/message/integration/whatsapp/sync (OWNER) — read-only Meta
 *  health check that refreshes the integration telemetry rendered by the
 *  Overview card (GET /api/message/overview is the one status read). */
export function syncIntegration(): Promise<IntegrationSyncResult> {
  return request<IntegrationSyncResult>(MESSAGE_INTEGRATION_SYNC_PATH, {
    method: 'POST',
    body: {},
  })
}
