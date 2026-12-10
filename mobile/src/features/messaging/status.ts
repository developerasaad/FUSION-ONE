// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Messaging status presentation — the MOBILE mirror of the web target's
 * shared vocabulary (web/src/components/messaging/status.tsx): the job /
 * delivery status label + tone meta, the job-type and trigger labels, the
 * compact time formatting and the business-reference label derivation.
 *
 * The tones map onto the mobile UI kit's StatusBadge vocabulary (ok / warn /
 * bad / neutral) — the same color semantics the web pill classes carry
 * (green = good, amber = in-progress/attention, rose = failure, slate =
 * inactive/missing).
 */
import type { BadgeTone } from '@/ui/StatusBadge'
import type { MessageDeliveryStatus, MessageJobStatus } from '@fusion-one/core'

export const JOB_STATUS_META: Record<
  MessageJobStatus | 'superseded' | 'retrying',
  { label: string; tone: BadgeTone }
> = {
  pending: { label: 'Pending', tone: 'neutral' },
  processing: { label: 'Processing', tone: 'neutral' },
  awaiting_delivery: { label: 'Awaiting delivery', tone: 'neutral' },
  succeeded: { label: 'Succeeded', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  ambiguous: { label: 'Ambiguous', tone: 'warn' },
  superseded: { label: 'Superseded', tone: 'neutral' },
  retrying: { label: 'Retrying', tone: 'neutral' },
}

export const DELIVERY_STATUS_META: Record<
  MessageDeliveryStatus,
  { label: string; tone: BadgeTone }
> = {
  preparing: { label: 'Preparing', tone: 'neutral' },
  submitting: { label: 'Submitting', tone: 'neutral' },
  accepted: { label: 'Accepted', tone: 'neutral' },
  sent: { label: 'Sent', tone: 'ok' },
  delivered: { label: 'Delivered', tone: 'ok' },
  read: { label: 'Read', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  ambiguous: { label: 'Ambiguous', tone: 'warn' },
}

export const JOB_TYPE_LABELS: Record<string, string> = {
  invoice_send: 'Invoice',
  reminder: 'Payment Reminder',
  receipt: 'Payment Receipt',
  statement: 'Payment Statement',
  payment_details: 'Payment details',
}

export const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Manual',
  automatic: 'Automatic',
  system: 'System',
}

/** "Today, 2:42 PM" / "4 Oct, 2:42 PM" / "4 Oct 2025, 2:42 PM". */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  const time = date.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
  if (sameDay) return `Today, ${time}`
  const sameYear = date.getFullYear() === now.getFullYear()
  const day = date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
  return `${day}, ${time}`
}

/** A relative age in human terms: "2m" / "4h" / "3d". */
export function formatAge(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return `${Math.floor(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}

/** The business reference for one job: its type + which document id column. */
export function jobRefLabel(job: {
  job_type: string
  sale_id: string | null
  purchase_id: string | null
  proforma_id: string | null
  payment_in_id: string | null
  payment_out_id: string | null
  recipient_wa_id: string | null
}): string {
  const type = JOB_TYPE_LABELS[job.job_type] ?? 'Message'
  if (job.sale_id) return `${type} · sale ${job.sale_id.slice(0, 8)}`
  if (job.purchase_id) return `${type} · purchase ${job.purchase_id.slice(0, 8)}`
  if (job.proforma_id) return `${type} · proforma ${job.proforma_id.slice(0, 8)}`
  if (job.payment_in_id) return `${type} · payment ${job.payment_in_id.slice(0, 8)}`
  if (job.payment_out_id) return `${type} · payment ${job.payment_out_id.slice(0, 8)}`
  if (job.recipient_wa_id) return `${type} · ${job.recipient_wa_id}`
  return type
}
