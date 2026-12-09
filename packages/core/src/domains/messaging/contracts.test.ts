// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  MESSAGE_INTEGRATION_SYNC_PATH,
  MESSAGE_JOBS_PATH,
  MESSAGE_OVERVIEW_PATH,
  MESSAGE_PATH,
  MESSAGE_PAYMENT_DETAILS_PATH,
  MESSAGE_PAYMENT_DETAILS_SEND_PATH,
  MESSAGE_SETTINGS_PATH,
  type MessageDelivery,
  type MessageJob,
  type MessageJobRow,
  type MessageJobsQuery,
  type MessagingOverview,
  friendlyWhatsAppMessage,
  isTerminalJobStatus,
  messageJobCancelPath,
  messageJobPath,
  messageJobRetryPath,
  messageJobStreamPath,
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
} from './contracts'

describe('messaging contracts — endpoint identities + path builders', () => {
  it('keeps the /api/message/* endpoint identities', () => {
    expect(MESSAGE_PATH).toBe('/api/message')
    expect(MESSAGE_OVERVIEW_PATH).toBe('/api/message/overview')
    expect(MESSAGE_SETTINGS_PATH).toBe('/api/message/settings')
    expect(MESSAGE_JOBS_PATH).toBe('/api/message/jobs')
    expect(MESSAGE_PAYMENT_DETAILS_PATH).toBe('/api/message/payment-details')
    expect(MESSAGE_PAYMENT_DETAILS_SEND_PATH).toBe('/api/message/payment-details/send')
    expect(MESSAGE_INTEGRATION_SYNC_PATH).toBe('/api/message/integration/whatsapp/sync')
  })

  it('builds the job detail / retry / cancel / stream paths', () => {
    expect(messageJobPath('job-1')).toBe('/api/message/jobs/job-1')
    expect(messageJobRetryPath('job-1')).toBe('/api/message/jobs/job-1/retry')
    expect(messageJobCancelPath('job-1')).toBe('/api/message/jobs/job-1/cancel')
    expect(messageJobStreamPath('job-1')).toBe('/api/message/jobs/job-1/stream')
    // The stream path encodes the job id exactly as the source's stream URL did.
    expect(messageJobStreamPath('job 1/2')).toBe('/api/message/jobs/job%201%2F2/stream')
  })

  it('builds the history-list URL with the exact source query construction', () => {
    // A query with no parameters yields the bare path.
    expect(messageJobsPath()).toBe('/api/message/jobs')
    expect(messageJobsPath({})).toBe('/api/message/jobs')
    // statuses (comma-joined) first, then before, then limit, then the
    // business-object filter as the `{refType}_id` parameter.
    expect(messageJobsPath({ statuses: ['failed', 'ambiguous'] })).toBe(
      '/api/message/jobs?statuses=failed%2Cambiguous',
    )
    expect(messageJobsPath({ statuses: ['pending'], before: '2026-12-09T10:00:00Z' })).toBe(
      '/api/message/jobs?statuses=pending&before=2026-12-09T10%3A00%3A00Z',
    )
    expect(messageJobsPath({ limit: 50 })).toBe('/api/message/jobs?limit=50')
    expect(messageJobsPath({ refType: 'sale', refId: 'sale-1' })).toBe(
      '/api/message/jobs?sale_id=sale-1',
    )
    expect(messageJobsPath({ refType: 'payment_out', refId: 'po-1', limit: 10 })).toBe(
      '/api/message/jobs?limit=10&payment_out_id=po-1',
    )
    expect(
      messageJobsPath({
        statuses: ['succeeded'],
        before: '2026-12-09T10:00:00Z',
        limit: 50,
        refType: 'purchase',
        refId: 'pur-1',
      }),
    ).toBe('/api/message/jobs?statuses=succeeded&before=2026-12-09T10%3A00%3A00Z&limit=50&purchase_id=pur-1')
    // An empty status set is omitted exactly like an absent one.
    expect(messageJobsPath({ statuses: [] })).toBe('/api/message/jobs')
  })

  it('builds every manual-send (durable job creation) path', () => {
    expect(messageSaleInvoiceSendPath('sale-1')).toBe('/api/message/send/sale/sale-1')
    expect(messagePurchaseInvoiceSendPath('pur-1')).toBe('/api/message/send/purchase/pur-1')
    expect(messageProformaInvoiceSendPath('pro-1')).toBe('/api/message/send/proforma/pro-1')
    expect(messagePaymentInReceiptSendPath('pi-1')).toBe('/api/message/send/payment-in/pi-1/receipt')
    expect(messagePaymentOutReceiptSendPath('po-1')).toBe('/api/message/send/payment-out/po-1/receipt')
    expect(messageSaleStatementSendPath('sale-1')).toBe('/api/message/send/sale/sale-1/statement')
    expect(messagePurchaseStatementSendPath('pur-1')).toBe('/api/message/send/purchase/pur-1/statement')
  })

  it('builds the reminder configuration + send-now paths', () => {
    expect(reminderConfigPath('sale-1')).toBe('/api/message/reminder/sale-1')
    expect(reminderSendNowPath('sale-1')).toBe('/api/message/reminder/sale-1/send-now')
  })
})

describe('messaging contracts — the terminal-state vocabulary', () => {
  it('classifies exactly the four terminal statuses', () => {
    for (const status of ['succeeded', 'failed', 'cancelled', 'ambiguous'] as const) {
      expect(isTerminalJobStatus(status)).toBe(true)
    }
    for (const status of ['pending', 'processing', 'awaiting_delivery'] as const) {
      expect(isTerminalJobStatus(status)).toBe(false)
    }
  })
})

describe('messaging contracts — the product-level outcome vocabulary', () => {
  it('maps every known product code to its safe fallback text', () => {
    expect(friendlyWhatsAppMessage('WHATSAPP_TEMPLATE_UNAVAILABLE')).toBe(
      'WhatsApp sending is currently unavailable for this message.',
    )
    expect(friendlyWhatsAppMessage('WHATSAPP_UNDELIVERABLE')).toBe(
      "This message couldn't be delivered to the recipient.",
    )
    expect(friendlyWhatsAppMessage('WHATSAPP_DELIVERY_UNCLEAR')).toContain("couldn't confirm")
    expect(friendlyWhatsAppMessage('WHATSAPP_SEND_FAILED')).toBe(
      "Couldn't send this message on WhatsApp. Please try again.",
    )
    expect(friendlyWhatsAppMessage('PARTY_PHONE_MISSING')).toBe(
      'This party has no valid WhatsApp number.',
    )
    expect(friendlyWhatsAppMessage('REMINDER_NOT_ELIGIBLE')).toBe(
      'A reminder is not appropriate for this invoice right now.',
    )
  })

  it('falls back to the generic friendly text for unknown or absent codes', () => {
    expect(friendlyWhatsAppMessage('SOMETHING_ELSE')).toBe(friendlyWhatsAppMessage('WHATSAPP_SEND_FAILED'))
    expect(friendlyWhatsAppMessage(null)).toBe("Couldn't send this message on WhatsApp. Please try again.")
    expect(friendlyWhatsAppMessage(undefined)).toBe("Couldn't send this message on WhatsApp. Please try again.")
  })
})

describe('messaging contracts — wire types', () => {
  it('accepts the durable job record with its embedded delivery attempts', () => {
    const delivery: MessageDelivery = {
      id: 'd1',
      job_id: 'job-1',
      attempt_number: 1,
      local_correlation_id: 'corr-1',
      recipient: '919876543210',
      logical_template_key: 'invoice_send_en',
      meta_template_name: 'invoice_send_en',
      document_filename: 'SAL-1.pdf',
      wamid: 'wamid-1',
      status: 'delivered',
      meta_error_code: null,
      meta_error_message: null,
      submitted_at: '2026-12-09T10:00:00Z',
      sent_at: '2026-12-09T10:00:01Z',
      delivered_at: '2026-12-09T10:00:05Z',
      read_at: null,
      failed_at: null,
      created_at: '2026-12-09T10:00:00Z',
    }
    const job: MessageJob = {
      id: 'job-1',
      job_type: 'invoice_send',
      trigger_source: 'manual',
      sale_id: 'sale-1',
      purchase_id: null,
      proforma_id: null,
      payment_in_id: null,
      payment_out_id: null,
      recipient_wa_id: null,
      status: 'succeeded',
      run_at: '2026-12-09T10:00:00Z',
      attempts: 1,
      max_attempts: 3,
      last_error_category: null,
      last_error_code: null,
      last_error_message: null,
      product_error: null,
      created_at: '2026-12-09T10:00:00Z',
      started_at: '2026-12-09T10:00:00Z',
      submitted_at: '2026-12-09T10:00:01Z',
      completed_at: '2026-12-09T10:00:05Z',
      deliveries: [delivery],
    }
    expect(job.job_type).toBe('invoice_send')
    expect(job.deliveries[0].status).toBe('delivered')

    // The list-row derivation boundary: MessageJobRow is the SAME record
    // shape with the delivery attempts omitted (the list reads carry no
    // deliveries; the per-job detail read attaches them).
    const { deliveries, ...row } = job
    const listRow: MessageJobRow = row
    expect(listRow.id).toBe('job-1')
    expect(deliveries).toHaveLength(1)
  })

  it('accepts the list-endpoint query with the business-object filter vocabulary', () => {
    const query: MessageJobsQuery = {
      statuses: ['failed'],
      before: '2026-12-09T10:00:00Z',
      limit: 50,
      refType: 'proforma',
      refId: 'pro-1',
    }
    expect(query.refType).toBe('proforma')
    expect(messageJobsPath(query)).toContain('proforma_id=pro-1')
  })

  it('accepts the overview read model (integration + job health)', () => {
    const overview: MessagingOverview = {
      meta: {
        configured: true,
        missingConfiguration: [],
        capabilities: { send: true, webhook: true },
        wabaId: 'waba-1',
        phoneNumberId: 'phone-1',
        displayPhone: '+91 98765 43210',
        isOnBizApp: true,
        platformType: 'CLOUD_API',
        accountStatus: 'CONNECTED',
        lastWebhookAt: '2026-12-09T09:00:00Z',
        lastSuccessfulSendAt: '2026-12-09T10:00:05Z',
        lastHealthCheckAt: null,
      },
      jobs: {
        pending: 0,
        processing: 0,
        awaitingDelivery: 0,
        succeeded: 4,
        failed: 1,
        ambiguous: 0,
        oldestPendingAgeSeconds: 0,
        sentToday: 2,
      },
    }
    expect(overview.meta.capabilities.send).toBe(true)
    expect(overview.jobs.sentToday).toBe(2)
  })
})
