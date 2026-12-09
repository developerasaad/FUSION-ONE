// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — messaging domain contracts (shared core).
 *
 * The canonical wire surface of the Message System — the TypeScript
 * mirrors of the Go messaging domain's `/api/message/*` contract: the
 * integration/health overview read, the five automatic-sending switches,
 * the durable message job record (with its provider delivery attempts and
 * the terminal-state vocabulary), the manual-send job-creation actions
 * (the POST /api/message/send/* document-message surface — 202 + jobId,
 * never inline provider calls), the invoice-level reminder configuration,
 * the ONE UPI payment destination, the integration health sync action and
 * the SSE job-observation event payload (types only — the EventSource /
 * stream mechanics stay in each application target's platform adapter).
 *
 * Message templates have NO list endpoint: the backend owns template
 * resolution (the Go domain's registry), and the wire carries only the
 * logical vocabulary — MessageJobType on the job row and
 * logical_template_key on each delivery attempt. Jobs are created through
 * the send actions (a durable intent per business document); there is no
 * direct jobs-create body beyond them.
 *
 * The delivery-error vocabulary is the backend-owned product-level
 * classification (mandate §35): every failure surfaces with a stable
 * product code plus safe text; raw provider codes/subcodes/fbtrace ids
 * never reach business UI. friendlyWhatsAppMessage holds ONLY the
 * presentation fallbacks for those product codes — the application-target
 * ApiError folds (which read the HTTP client's rejection shape) stay in
 * the targets.
 *
 * Moved here from web/src/platform/messaging/types.ts (+ the MessageJobRow
 * derivation from http.ts, the SSE payload + terminal classification from
 * job-stream.ts, and the friendly outcome vocabulary from
 * web/src/features/messaging/whatsappErrors.ts — unified application
 * milestone 2, batch 5b). Web re-exports keep existing consumer paths
 * stable during the staged migration; the web platform modules keep ALL
 * fetch and stream mechanics (http.ts / job-stream.ts). The QR upload
 * endpoint (POST /api/message/payment-details/qr) is the one piece of
 * the family whose identity does NOT live here: its only consumer is
 * the settings QR dialog (a browser FormData upload), so it moved with
 * the settings domain contract (domains/settings/contracts.ts, batch 5c).
 */

// ── Wire types: overview (GET /api/message/overview) ────────────────────────

/** The store's WhatsApp Business integration state, as the overview sees it.
 *  The backend ENVIRONMENT is the configuration authority; every fact here
 *  is either environment-derived (configuration) or observed telemetry. */
export interface MessagingOverviewMeta {
  /** Whether ALL capabilities required by the installation are configured
   *  in the backend environment (send + webhook). */
  configured: boolean
  /** Precise diagnostics: the missing environment variable NAMES (never
   *  values). Empty when fully configured. */
  missingConfiguration: string[]
  capabilities: {
    /** Template/text/interactive/image sends + media uploads. */
    send: boolean
    /** Webhook POST HMAC + GET challenge verification. */
    webhook: boolean
  }
  /** Environment configuration facts (the authority). */
  wabaId: string | null
  phoneNumberId: string | null
  /** Observed telemetry (message_integration singleton). */
  displayPhone: string | null
  isOnBizApp: boolean | null
  platformType: string | null
  accountStatus: string | null
  lastWebhookAt: string | null
  lastSuccessfulSendAt: string | null
  lastHealthCheckAt: string | null
}

/** Durable job health counts. */
export interface MessagingOverviewJobs {
  pending: number
  processing: number
  awaitingDelivery: number
  succeeded: number
  failed: number
  ambiguous: number
  oldestPendingAgeSeconds: number
  sentToday: number
}

/** GET /api/message/overview — one read model for the Overview section. */
export interface MessagingOverview {
  meta: MessagingOverviewMeta
  jobs: MessagingOverviewJobs
}

// ── Wire types: settings (GET/PUT /api/message/settings) ─────────────────────

/** The five automatic-sending switches (message_settings singleton). */
export interface MessageSettings {
  autoSendSale: boolean
  autoSendPurchase: boolean
  autoSendProforma: boolean
  autoSendReceiptIn: boolean
  autoSendReceiptOut: boolean
}

/** The PUT patch shape (owner only; all fields optional). */
export interface MessageSettingsPatch {
  autoSendSale?: boolean
  autoSendPurchase?: boolean
  autoSendProforma?: boolean
  autoSendReceiptIn?: boolean
  autoSendReceiptOut?: boolean
}

// ── Wire types: jobs / history (the durable record) ──────────────────────────

export type MessageJobType =
  | 'invoice_send'
  | 'reminder'
  | 'receipt'
  | 'statement'
  | 'payment_details'

export type MessageTriggerSource = 'manual' | 'automatic' | 'system'

export type MessageJobStatus =
  | 'pending'
  | 'processing'
  | 'awaiting_delivery'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'ambiguous'

export type MessageDeliveryStatus =
  | 'preparing'
  | 'submitting'
  | 'accepted'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'ambiguous'

/** One provider delivery attempt (message_deliveries row). */
export interface MessageDelivery {
  id: string
  job_id: string
  attempt_number: number
  local_correlation_id: string
  recipient: string
  logical_template_key: string | null
  meta_template_name: string | null
  document_filename: string | null
  wamid: string | null
  status: MessageDeliveryStatus
  meta_error_code: string | null
  meta_error_message: string | null
  submitted_at: string | null
  sent_at: string | null
  delivered_at: string | null
  read_at: string | null
  failed_at: string | null
  created_at: string
}

/** One durable message job, with its delivery attempts embedded. */
export interface MessageJob {
  id: string
  job_type: MessageJobType
  trigger_source: MessageTriggerSource
  sale_id: string | null
  purchase_id: string | null
  proforma_id: string | null
  payment_in_id: string | null
  payment_out_id: string | null
  /** Normalized WhatsApp recipient (E.164 digits) — payment_details jobs. */
  recipient_wa_id: string | null
  status: MessageJobStatus
  run_at: string
  attempts: number
  max_attempts: number
  last_error_category: string | null
  last_error_code: string | null
  last_error_message: string | null
  /** The normal-UI projection of the error facts: stable product code + safe text. */
  product_error: { code: string; message: string } | null
  created_at: string
  started_at: string | null
  submitted_at: string | null
  completed_at: string | null
  deliveries: MessageDelivery[]
}

/**
 * One message_jobs row as the LIST endpoints return it — the same durable
 * record with the delivery attempts omitted (they are attached only by the
 * per-job detail read; the list normalization in each target settles them
 * to an empty array).
 */
export type MessageJobRow = Omit<MessageJob, 'deliveries'>

/**
 * The business-object reference vocabulary of a message job — the five
 * document kinds a job can reference, carried on the wire as the job
 * row's `{kind}_id` column and on the history list as the `{refType}_id`
 * query parameter.
 */
export type MessageJobRefType = 'sale' | 'purchase' | 'proforma' | 'payment_in' | 'payment_out'

/** History list filters (GET /api/message/jobs). */
export interface MessageJobsFilter {
  /** Comma-separated status set (undefined = all statuses). */
  statuses?: readonly MessageJobStatus[]
  limit?: number
  /** Keyset cursor: only jobs created strictly before this ISO timestamp. */
  before?: string
}

/** The list-endpoint query (GET /api/message/jobs) the path builder consumes. */
export interface MessageJobsQuery {
  /** Comma-separated status set (absent = all statuses). */
  statuses?: readonly MessageJobStatus[]
  /** Keyset cursor: only jobs created strictly before this ISO timestamp. */
  before?: string
  /** Page size (1–200). */
  limit?: number
  /** Business-object filter — sets the `{refType}_id` query parameter. */
  refType?: MessageJobRefType
  refId?: string
}

// ── The terminal-state vocabulary ────────────────────────────────────────────

/** The durable job statuses that end an observation (the stream finishes). */
const TERMINAL_JOB_STATUSES: ReadonlySet<MessageJobStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'ambiguous',
])

/** Is this job status terminal (the observation finishes)? */
export function isTerminalJobStatus(status: MessageJobStatus): boolean {
  return TERMINAL_JOB_STATUSES.has(status)
}

// ── Wire types: manual sends (durable job creation — POST /api/message/send/*) ─

/**
 * The manual-send outcome: a durable intent was created (202) or an
 * equivalent message is already in flight (200, created: false).
 */
export interface MessageSendOutcome {
  success: boolean
  jobId?: string
  status?: string
  created: boolean
  message: string
}

// ── Wire types: reminders (invoice-level) ─────────────────────────────────────

/** The per-sale reminder configuration (reminder_configs row). */
export interface ReminderConfig {
  sale_id: string
  enabled: boolean
  frequency_days: number
  max_reminders: number
  reminders_sent: number
  last_reminder_at: string | null
}

/** PUT /api/message/reminder/:saleId response. */
export interface ReminderUpsertResult {
  success: boolean
  config: ReminderConfig
  jobCreated: boolean
  jobsCancelled: number
  saleStatus: string | null
  saleDue: string | number | null
}

// ── Wire types: payment details (owner only) ────────────────────────────────

/** The ONE UPI payment destination: QR image + UPI ID (two ways to use
 *  the SAME destination — never separate methods). GET/PUT
 *  /api/message/payment-details. */
export interface PaymentDetails {
  enabled: boolean
  upiId: string | null
  /** Whether a QR storage path is configured (the object lives in the
   *  private Supabase payment-qr bucket). */
  qrConfigured: boolean
  /** Short-lived signed preview URL resolved server-side from the CURRENT
   *  object (owner-only view). */
  qrPreviewUrl: string | null
  updatedAt: string | null
}

/** PUT /api/message/payment-details patch. The QR upload itself happens
 *  browser-side (owner-only storage policies on the private payment-qr
 *  bucket); this patch persists the verified storage path. */
export interface PaymentDetailsPatch {
  enabled?: boolean
  upiId?: string | null
  qrStoragePath?: string | null
}

/** POST /api/message/payment-details/send result (manual owner send —
 *  backend-authoritative 24h suppression + service-window rule). */
export interface PaymentDetailsSendResult {
  success: boolean
  outcome: 'created' | 'suppressed'
  jobId?: string
  message?: string
  lastSentAt?: string
}

// ── Wire types: integration health sync (POST /api/message/integration/whatsapp/sync) ──

/** POST /api/message/integration/whatsapp/sync response (OWNER ONLY). The
 *  integration's operational status itself is read from
 *  GET /api/message/overview (the one status read model); this action is the
 *  owner's read-only Meta health re-check that refreshes that telemetry
 *  (and safely resumes a dispatcher paused by a provider-wide auth
 *  failure). No OAuth / onboarding state exists anywhere in the contract,
 *  and no secret is ever present. */
export interface IntegrationSyncResult {
  success: boolean
  notConfigured: boolean
  health?: {
    wabaId: string | null
    phoneNumberId: string | null
    displayPhone: string | null
    isOnBizApp: boolean | null
    platformType: string | null
    accountStatus: string | null
  }
}

// ── Wire types: the SSE job-observation event payload ────────────────────────
//
// One `status` frame of GET /api/message/jobs/:jobId/stream — types ONLY:
// every (re)connection first emits the job's CURRENT durable state, the
// server finishes the stream at a terminal status, and the EventSource /
// stream mechanics live in each application target's platform adapter.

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

// ── The product-level outcome vocabulary (friendly fallbacks) ───────────────

/**
 * The friendly message for a product-level outcome code (the backend's own
 * safe text is preferred whenever present — this is the fallback vocabulary
 * and the single place that knows the product codes). No Meta
 * error-code taxonomy lives in any application target; raw provider
 * codes/subcodes/fbtrace ids never reach business UI.
 */
export function friendlyWhatsAppMessage(code: string | null | undefined): string {
  switch (code) {
    case 'WHATSAPP_TEMPLATE_UNAVAILABLE':
      return 'WhatsApp sending is currently unavailable for this message.'
    case 'WHATSAPP_UNDELIVERABLE':
      return "This message couldn't be delivered to the recipient."
    case 'WHATSAPP_DELIVERY_UNCLEAR':
      return "We couldn't confirm whether the message was delivered. Check Message History before trying again."
    case 'WHATSAPP_SEND_FAILED':
      return "Couldn't send this message on WhatsApp. Please try again."
    case 'PARTY_PHONE_MISSING':
      return 'This party has no valid WhatsApp number.'
    case 'REMINDER_NOT_ELIGIBLE':
      return 'A reminder is not appropriate for this invoice right now.'
    default:
      return "Couldn't send this message on WhatsApp. Please try again."
  }
}

// ── Endpoint identities + path builders ──────────────────────────────────────

/** GET — the Message System API root (the /api/message/* family). */
export const MESSAGE_PATH = '/api/message'

/** GET — the integration + job-health overview (the one status read). */
export const MESSAGE_OVERVIEW_PATH = '/api/message/overview'

/** GET (read) / PUT (owner patch) — the automatic-sending switches. */
export const MESSAGE_SETTINGS_PATH = '/api/message/settings'

/** GET — the keyset-paginated history list (created_at DESC). */
export const MESSAGE_JOBS_PATH = '/api/message/jobs'

/** GET (OWNER) / PUT (OWNER) — the ONE UPI payment destination. */
export const MESSAGE_PAYMENT_DETAILS_PATH = '/api/message/payment-details'

/** POST (OWNER) — manual "Send payment details" to a party (body: { partyId }). */
export const MESSAGE_PAYMENT_DETAILS_SEND_PATH = '/api/message/payment-details/send'

/** POST (OWNER) — read-only Meta health re-check that refreshes the
 *  overview telemetry (body: {}). */
export const MESSAGE_INTEGRATION_SYNC_PATH = '/api/message/integration/whatsapp/sync'

/**
 * Build the history-list request URL — the ONE canonical query-string
 * construction. Parameter order is part of the contract: statuses (the
 * comma-joined status set, omitted when absent/empty), before (the keyset
 * cursor, omitted when empty), limit (omitted when undefined), then the
 * business-object filter as the `{refType}_id` parameter (set only when
 * BOTH refType and refId are present). A query with no parameters yields
 * the bare path.
 */
export function messageJobsPath(query: MessageJobsQuery = {}): string {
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
  return `${MESSAGE_JOBS_PATH}${qs ? `?${qs}` : ''}`
}

/** GET — one job row + its delivery attempts (ordered attempt_number ASC). */
export function messageJobPath(jobId: string): string {
  return `${MESSAGE_JOBS_PATH}/${jobId}`
}

/** POST (OWNER, body: { confirm: true }) — requeue a failed job. */
export function messageJobRetryPath(jobId: string): string {
  return `${MESSAGE_JOBS_PATH}/${jobId}/retry`
}

/** POST (body: {}) — cancel a pending job. */
export function messageJobCancelPath(jobId: string): string {
  return `${MESSAGE_JOBS_PATH}/${jobId}/cancel`
}

/** GET (SSE) — the job observation stream. The job id is URL-encoded
 *  exactly as the source's stream URL built it. */
export function messageJobStreamPath(jobId: string): string {
  return `${MESSAGE_JOBS_PATH}/${encodeURIComponent(jobId)}/stream`
}

// ── Manual sends (durable job creation; body: {} unless noted) ────────────────

/** POST /api/message/send/sale/:saleId — the sale's invoice document. */
export function messageSaleInvoiceSendPath(saleId: string): string {
  return `${MESSAGE_PATH}/send/sale/${saleId}`
}

/** POST /api/message/send/purchase/:purchaseId — the purchase's bill document. */
export function messagePurchaseInvoiceSendPath(purchaseId: string): string {
  return `${MESSAGE_PATH}/send/purchase/${purchaseId}`
}

/** POST /api/message/send/proforma/:proformaId — the proforma's quotation document. */
export function messageProformaInvoiceSendPath(proformaId: string): string {
  return `${MESSAGE_PATH}/send/proforma/${proformaId}`
}

/** POST /api/message/send/payment-in/:paymentId/receipt — a received-payment receipt. */
export function messagePaymentInReceiptSendPath(paymentId: string): string {
  return `${MESSAGE_PATH}/send/payment-in/${paymentId}/receipt`
}

/** POST /api/message/send/payment-out/:paymentId/receipt — a made-payment receipt. */
export function messagePaymentOutReceiptSendPath(paymentId: string): string {
  return `${MESSAGE_PATH}/send/payment-out/${paymentId}/receipt`
}

/** POST /api/message/send/sale/:saleId/statement — the sale's statement. */
export function messageSaleStatementSendPath(saleId: string): string {
  return `${MESSAGE_PATH}/send/sale/${saleId}/statement`
}

/** POST /api/message/send/purchase/:purchaseId/statement — the purchase's statement. */
export function messagePurchaseStatementSendPath(purchaseId: string): string {
  return `${MESSAGE_PATH}/send/purchase/${purchaseId}/statement`
}

// ── Reminders (invoice-level) ─────────────────────────────────────────────────

/** GET / PUT /api/message/reminder/:saleId — the reminder configuration. */
export function reminderConfigPath(saleId: string): string {
  return `${MESSAGE_PATH}/reminder/${saleId}`
}

/** POST /api/message/reminder/:saleId/send-now — a durable reminder intent. */
export function reminderSendNowPath(saleId: string): string {
  return `${MESSAGE_PATH}/reminder/${saleId}/send-now`
}
