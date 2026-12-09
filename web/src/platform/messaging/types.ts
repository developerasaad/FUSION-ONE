// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Message System's frontend wire contract — TypeScript mirrors of the
 * server's /api/message/* responses (the Go messaging domain). This
 * file is types ONLY: no runtime code, no imports.
 */

// ─── Overview (GET /api/message/overview) ────────────────────────────────────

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

// ─── Settings (GET/PUT /api/message/settings) ────────────────────────────────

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

// ─── Jobs / history ──────────────────────────────────────────────────────────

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

/** History list filters (GET /api/message/jobs). */
export interface MessageJobsFilter {
  /** Comma-separated status set (undefined = all statuses). */
  statuses?: readonly MessageJobStatus[]
  limit?: number
  /** Keyset cursor: only jobs created strictly before this ISO timestamp. */
  before?: string
}

// ─── Manual sends (POST /api/message/send/*) ─────────────────────────────────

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

// ─── Reminders (invoice-level) ───────────────────────────────────────────────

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

// ─── Payment details (owner only) ───────────────────────────────────────────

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

// ─── Integration health sync (POST /api/message/integration/whatsapp/sync) ──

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
