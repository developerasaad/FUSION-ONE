// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Message System's frontend wire contract (WEB PATH-STABILITY RE-EXPORT).
 *
 * The canonical TypeScript mirrors of the server's /api/message/* responses
 * (the Go messaging domain) live in @fusion-one/core
 * (domains/messaging/contracts.ts) — the overview read model, the settings
 * switches, the durable job record (+ MessageJobRow, the list-endpoint row
 * the per-job detail read turns into a full MessageJob by attaching the
 * delivery attempts, and MessageJobsQuery, the history-list request shape),
 * the manual-send outcomes, the reminder configuration, the payment
 * destination, the integration sync result and the SSE job-observation
 * payload. This module re-exports them so existing consumer
 * paths stay stable during the staged migration; it remains types ONLY: no
 * runtime code, no imports.
 */
export type {
  IntegrationSyncResult,
  MessageDelivery,
  MessageDeliveryStatus,
  MessageJob,
  MessageJobRow,
  MessageJobStatus,
  MessageJobType,
  MessageJobsFilter,
  MessageJobsQuery,
  MessageJobStreamEvent,
  MessageSendOutcome,
  MessageSettings,
  MessageSettingsPatch,
  MessageTriggerSource,
  MessagingOverview,
  MessagingOverviewJobs,
  MessagingOverviewMeta,
  PaymentDetails,
  PaymentDetailsPatch,
  PaymentDetailsSendResult,
  ReminderConfig,
  ReminderUpsertResult,
} from '@fusion-one/core'
