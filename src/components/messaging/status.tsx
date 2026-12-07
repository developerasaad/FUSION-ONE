// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Messaging status presentation — the ONE shared vocabulary for job and
 * delivery statuses (badges + labels + time formatting).
 *
 * The badge classes follow the app's existing status-pill language
 * (invoiceStatus.tsx): green = good, amber = in-progress/attention,
 * rose = failure, slate = inactive/missing.
 */
import { cn } from '@/components/ui/utils';
import type { MessageDeliveryStatus, MessageJobStatus } from '@/platform/messaging/types';

/** The app's status-pill classes (one source of truth for the Messaging area). */
const BADGE_CLASSES = {
  ok: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  busy: 'bg-amber-50 text-amber-700 border-amber-200',
  bad: 'bg-rose-50 text-rose-700 border-rose-200',
  cool: 'bg-slate-200/60 text-slate-700 border-slate-300',
  off: 'bg-slate-100 text-slate-500 border-slate-200',
} as const;

type BadgeTone = keyof typeof BADGE_CLASSES;

/** The generic status pill every messaging surface uses. */
export function StatusBadge({
  label,
  tone,
  className,
}: {
  label: string;
  tone: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-semibold whitespace-nowrap',
        BADGE_CLASSES[tone],
        className,
      )}
    >
      {label}
    </span>
  );
}

// ─── Job statuses ────────────────────────────────────────────────────────────

export const JOB_STATUS_META: Record<
  MessageJobStatus | 'superseded' | 'retrying',
  { label: string; tone: BadgeTone }
> = {
  pending: { label: 'Pending', tone: 'off' },
  processing: { label: 'Processing', tone: 'cool' },
  awaiting_delivery: { label: 'Awaiting delivery', tone: 'cool' },
  succeeded: { label: 'Succeeded', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'off' },
  ambiguous: { label: 'Ambiguous', tone: 'busy' },
  superseded: { label: 'Superseded', tone: 'off' },
  retrying: { label: 'Retrying', tone: 'cool' },
};

export function JobStatusBadge({
  status,
  className,
}: {
  status: MessageJobStatus;
  className?: string;
}) {
  const meta = JOB_STATUS_META[status] ?? { label: status, tone: 'off' as BadgeTone };
  return <StatusBadge label={meta.label} tone={meta.tone} className={className} />;
}

// ─── Delivery statuses (WhatsApp's own state machine) ────────────────────────

export const DELIVERY_STATUS_META: Record<MessageDeliveryStatus, { label: string; tone: BadgeTone }> = {
  preparing: { label: 'Preparing', tone: 'cool' },
  submitting: { label: 'Submitting', tone: 'cool' },
  accepted: { label: 'Accepted', tone: 'cool' },
  sent: { label: 'Sent', tone: 'ok' },
  delivered: { label: 'Delivered', tone: 'ok' },
  read: { label: 'Read', tone: 'ok' },
  failed: { label: 'Failed', tone: 'bad' },
  ambiguous: { label: 'Ambiguous', tone: 'busy' },
};

export function DeliveryStatusBadge({
  status,
  className,
}: {
  status: MessageDeliveryStatus;
  className?: string;
}) {
  const meta = DELIVERY_STATUS_META[status] ?? { label: status, tone: 'off' as BadgeTone };
  return <StatusBadge label={meta.label} tone={meta.tone} className={className} />;
}

// ─── Shared vocabulary ───────────────────────────────────────────────────────

export const JOB_TYPE_LABELS: Record<string, string> = {
  invoice_send: 'Invoice',
  reminder: 'Payment Reminder',
  receipt: 'Payment Receipt',
  statement: 'Payment Statement',
  payment_details: 'Payment details',
};

export const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Manual',
  automatic: 'Automatic',
  system: 'System',
};

// ─── Time formatting (compact, en-IN — the app's locale) ────────────────────

/** "Today, 2:42 PM" / "4 Oct, 2:42 PM" / "4 Oct 2025, 2:42 PM". */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  if (sameDay) return `Today, ${time}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  return `${day}, ${time}`;
}

/** A relative age in human terms: "2m" / "4h" / "3d". */
export function formatAge(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** The business reference for one job: its type + which document id column. */
export function jobRefLabel(job: {
  job_type: string;
  sale_id: string | null;
  purchase_id: string | null;
  proforma_id: string | null;
  payment_in_id: string | null;
  payment_out_id: string | null;
  recipient_wa_id: string | null;
}): string {
  const type = JOB_TYPE_LABELS[job.job_type] ?? 'Message';
  if (job.sale_id) return `${type} · sale ${job.sale_id.slice(0, 8)}`;
  if (job.purchase_id) return `${type} · purchase ${job.purchase_id.slice(0, 8)}`;
  if (job.proforma_id) return `${type} · proforma ${job.proforma_id.slice(0, 8)}`;
  if (job.payment_in_id) return `${type} · payment ${job.payment_in_id.slice(0, 8)}`;
  if (job.payment_out_id) return `${type} · payment ${job.payment_out_id.slice(0, 8)}`;
  if (job.recipient_wa_id) return `${type} · ${job.recipient_wa_id}`;
  return type;
}
