// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * JobDetailSheet — the durable message job details (the mobile counterpart
 * of the web HistorySection's details dialog): the job state + the last
 * WhatsApp delivery state side by side, the job's detail fields, the full
 * delivery-attempt history (the message TEMPLATES surface — the backend owns
 * template resolution, so the wire facts are the job type label and each
 * attempt's Meta template name + logical template key + document filename),
 * and the owner's Retry / Cancel actions (retry requires an explicit
 * confirmation; an AMBIGUOUS retry additionally warns about the
 * duplicate-send risk — the web's exact copy).
 */
import { useState } from 'react'

import { Ban, RotateCcw } from 'lucide-react-native'
import { ScrollView, StyleSheet, Text, View } from 'react-native'

import { useSession } from '@/platform/session'
import { alertDialog, confirmDialog } from '@/platform/confirm'
import { useCancelMessageJob, useMessageJob, useRetryMessageJob } from './queries'
import {
  DELIVERY_STATUS_META,
  JOB_STATUS_META,
  JOB_TYPE_LABELS,
  TRIGGER_LABELS,
  formatWhen,
  jobRefLabel,
} from './status'
import { Button, ModalSheet, Skeleton, StatusBadge } from '@/ui'
import {
  BORDER,
  DANGER,
  FONT,
  RADIUS,
  SPACE,
  SURFACE_BACKGROUND,
  TEXT_DISABLED,
  TEXT_PRIMARY,
} from '@/theme/tokens'

export interface JobDetailSheetProps {
  /** The job to open (null = closed). */
  jobId: string | null
  onClose: () => void
}

export function JobDetailSheet({ jobId, onClose }: JobDetailSheetProps) {
  const { isOwner } = useSession()
  const jobQuery = useMessageJob(jobId)
  const retryMutation = useRetryMessageJob()
  const cancelMutation = useCancelMessageJob()

  const [busy, setBusy] = useState(false)
  const job = jobQuery.data?.job ?? null

  const retryable =
    job !== null &&
    (job.status === 'failed' || job.status === 'ambiguous' || job.status === 'cancelled')
  const cancellable = job !== null && job.status === 'pending'

  const handleRetry = async () => {
    if (job == null) return
    const ambiguous = job.status === 'ambiguous'
    const confirmed = await confirmDialog({
      title: ambiguous ? 'Retry an ambiguous send?' : 'Retry this send?',
      message: ambiguous
        ? 'This message may already have been delivered. The previous attempt ended ambiguously — retrying sends it again, so the customer could receive it twice. Only continue if you have confirmed it never arrived.'
        : "The message will be recomposed from the document's current state and sent again.",
      confirmLabel: 'Retry send',
      cancelLabel: 'Cancel',
      destructive: ambiguous,
    })
    if (!confirmed) return
    setBusy(true)
    try {
      const result = await retryMutation.mutateAsync(job.id)
      onClose()
      alertDialog({
        title: 'Retry queued',
        message: `The message job is ${result.status}.`,
      })
    } catch (cause) {
      // The notice keeps the sheet open — the owner can retry or dismiss.
      alertDialog({
        title: 'Retry failed',
        message: cause instanceof Error ? cause.message : 'The job could not be retried.',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleCancel = async () => {
    if (job == null) return
    const confirmed = await confirmDialog({
      title: 'Cancel this send?',
      message: 'The pending message job will be cancelled before WhatsApp delivery.',
      confirmLabel: 'Cancel job',
      cancelLabel: 'Keep job',
    })
    if (!confirmed) return
    setBusy(true)
    try {
      await cancelMutation.mutateAsync(job.id)
      onClose()
      alertDialog({
        title: 'Cancelled',
        message: 'The pending message job was cancelled.',
      })
    } catch (cause) {
      alertDialog({
        title: 'Cancel failed',
        message: cause instanceof Error ? cause.message : 'The job could not be cancelled.',
      })
    } finally {
      setBusy(false)
    }
  }

  const lastDelivery =
    job != null && job.deliveries.length > 0 ? job.deliveries[job.deliveries.length - 1] : null

  return (
    <ModalSheet visible={jobId != null} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Message details
      </Text>
      {job != null ? <Text style={styles.subtitle}>{jobRefLabel(job)}</Text> : null}

      {jobQuery.isPending || job == null ? (
        <View style={styles.skeletonBlock} accessibilityLabel="Loading message details">
          <Skeleton height={16} />
          <Skeleton width="80%" height={16} />
          <Skeleton width="60%" height={16} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content} style={styles.scroll}>
          {/* Job + WhatsApp state — the two axes side by side. */}
          <View style={styles.statusGrid}>
            <View style={styles.statusCell}>
              <Text style={styles.cellLabel}>Job</Text>
              <StatusBadge tone={JOB_STATUS_META[job.status]?.tone ?? 'neutral'}>
                {JOB_STATUS_META[job.status]?.label ?? job.status}
              </StatusBadge>
            </View>
            <View style={styles.statusCell}>
              <Text style={styles.cellLabel}>WhatsApp</Text>
              {lastDelivery != null ? (
                <StatusBadge tone={DELIVERY_STATUS_META[lastDelivery.status]?.tone ?? 'neutral'}>
                  {DELIVERY_STATUS_META[lastDelivery.status]?.label ?? lastDelivery.status}
                </StatusBadge>
              ) : (
                <Text style={styles.missingValue}>No attempt yet</Text>
              )}
            </View>
          </View>

          <View style={styles.detailList}>
            <DetailField label="Type" value={JOB_TYPE_LABELS[job.job_type] ?? job.job_type} />
            <DetailField
              label="Trigger"
              value={TRIGGER_LABELS[job.trigger_source] ?? job.trigger_source}
            />
            <DetailField label="Created" value={formatWhen(job.created_at)} />
            {job.submitted_at != null ? (
              <DetailField label="Submitted" value={formatWhen(job.submitted_at)} />
            ) : null}
            {job.completed_at != null ? (
              <DetailField label="Completed" value={formatWhen(job.completed_at)} />
            ) : null}
            <DetailField label="Attempts" value={`${job.attempts} of ${job.max_attempts}`} />
            {(job.product_error != null || job.last_error_message != null) && (
              <DetailField
                label="Outcome"
                value={
                  job.product_error?.message ??
                  `${job.last_error_code != null ? `${job.last_error_code} — ` : ''}${job.last_error_message ?? 'message error'}`
                }
                tone="danger"
              />
            )}
            <DetailField label="Job ID" value={job.id} mono />
          </View>

          {/* Delivery attempt history — the wire's template facts surface
              here (the backend owns template resolution; no list endpoint
              exists — the Meta name + logical key + document filename are
              the durable per-attempt facts). */}
          <Text style={styles.sectionLabel}>WhatsApp delivery attempts</Text>
          {job.deliveries.length === 0 ? (
            <Text style={styles.emptyAttempts}>
              No delivery attempt has been made yet.
            </Text>
          ) : (
            <View style={styles.attemptList}>
              {job.deliveries.map((delivery) => (
                <View key={delivery.id} style={styles.attemptCard}>
                  <View style={styles.attemptHead}>
                    <Text style={styles.attemptTitle}>Attempt {delivery.attempt_number}</Text>
                    <StatusBadge tone={DELIVERY_STATUS_META[delivery.status]?.tone ?? 'neutral'}>
                      {DELIVERY_STATUS_META[delivery.status]?.label ?? delivery.status}
                    </StatusBadge>
                  </View>
                  <Text style={styles.attemptRecipient}>{delivery.recipient}</Text>
                  {delivery.wamid != null ? (
                    <Text style={styles.attemptMeta}>wamid {delivery.wamid}</Text>
                  ) : null}
                  {(delivery.meta_error_code != null || delivery.meta_error_message != null) && (
                    <Text style={styles.attemptError}>
                      {delivery.meta_error_code != null ? `${delivery.meta_error_code} — ` : ''}
                      {delivery.meta_error_message ?? 'WhatsApp error'}
                    </Text>
                  )}
                  {(delivery.meta_template_name != null ||
                    delivery.logical_template_key != null ||
                    delivery.document_filename != null) && (
                    <Text style={styles.attemptMeta}>
                      Template{' '}
                      {delivery.meta_template_name ?? delivery.logical_template_key ?? '—'}
                      {delivery.document_filename != null ? ` · ${delivery.document_filename}` : ''}
                    </Text>
                  )}
                  <Text style={styles.attemptMeta}>
                    {delivery.submitted_at != null
                      ? `Submitted ${formatWhen(delivery.submitted_at)}`
                      : 'Not submitted'}
                    {delivery.delivered_at != null
                      ? ` · Delivered ${formatWhen(delivery.delivered_at)}`
                      : ''}
                    {delivery.read_at != null ? ` · Read ${formatWhen(delivery.read_at)}` : ''}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {/* Actions — owner only. */}
          {isOwner && (retryable || cancellable) ? (
            <View style={styles.actions}>
              {cancellable ? (
                <Button
                  title="Cancel job"
                  variant="outline"
                  icon={Ban}
                  onPress={() => void handleCancel()}
                  disabled={busy}
                />
              ) : null}
              {retryable ? (
                <Button
                  title="Retry send"
                  icon={RotateCcw}
                  onPress={() => void handleRetry()}
                  disabled={busy}
                  loading={busy}
                />
              ) : null}
            </View>
          ) : null}
        </ScrollView>
      )}
    </ModalSheet>
  )
}

/** One label/value row in the details list. */
function DetailField({
  label,
  value,
  mono = false,
  tone = 'default',
}: {
  label: string
  value: string
  mono?: boolean
  tone?: 'default' | 'danger'
}) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text
        style={[
          styles.detailValue,
          mono && styles.detailMono,
          tone === 'danger' && styles.detailDanger,
        ]}
      >
        {value}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  scroll: {
    maxHeight: 480,
  },
  content: {
    gap: SPACE.md,
    paddingBottom: SPACE.lg,
  },
  skeletonBlock: {
    gap: SPACE.sm,
    paddingVertical: SPACE.md,
  },
  statusGrid: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  statusCell: {
    flex: 1,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    padding: SPACE.md,
    gap: SPACE.xs,
  },
  cellLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: TEXT_DISABLED,
    textTransform: 'uppercase',
  },
  missingValue: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  detailList: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: SURFACE_BACKGROUND,
    paddingVertical: SPACE.sm,
  },
  detailLabel: {
    flexShrink: 0,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  detailValue: {
    flexShrink: 1,
    textAlign: 'right',
    fontSize: FONT.caption,
    color: TEXT_PRIMARY,
  },
  detailMono: {
    fontFamily: 'monospace',
  },
  detailDanger: {
    color: DANGER,
  },
  sectionLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: TEXT_DISABLED,
    textTransform: 'uppercase',
  },
  emptyAttempts: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    color: TEXT_DISABLED,
    fontSize: FONT.caption,
    textAlign: 'center',
    padding: SPACE.md,
  },
  attemptList: {
    gap: SPACE.sm,
  },
  attemptCard: {
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
    gap: SPACE.xs,
  },
  attemptHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.sm,
  },
  attemptTitle: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  attemptRecipient: {
    fontSize: 10,
    fontFamily: 'monospace',
    color: TEXT_DISABLED,
  },
  attemptMeta: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  attemptError: {
    fontSize: FONT.caption,
    color: DANGER,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
})
