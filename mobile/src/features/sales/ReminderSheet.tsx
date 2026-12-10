// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ReminderSheet — the mobile mirror of the web target's per-invoice
 * ReminderDialog (components/invoice/ReminderDialog.tsx): the persistent
 * WhatsApp payment-reminder configuration for one sale invoice. The sheet
 * ONLY changes persistent configuration and triggers backend-owned message
 * actions — it never schedules anything with client-side timers:
 *
 *   - Save → PUT /api/message/reminder/:saleId (the backend creates or
 *     cancels the durable next job atomically with the configuration).
 *   - Send Reminder Now → POST /api/message/reminder/:saleId/send-now (a
 *     durable intent through the SAME manual-send behavior layer the
 *     messaging workspace uses — queue creation is never success; the
 *     truthful terminal outcome arrives via the job observation).
 *
 * The sheet makes the current state explicit — fully paid / cancelled
 * invoices, disabled reminders, reached limits, the next scheduled
 * reminder, the retrying/failed job notes — all read from the reminder
 * configuration + the sale's message-job rows (the same summarize fold as
 * the web dialog).
 */
import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { MessageJob, ReminderConfig } from '@fusion-one/core'

import {
  BORDER,
  DANGER,
  FONT,
  INDIGO,
  RADIUS,
  SPACE,
  SUCCESS,
  SURFACE_BACKGROUND,
  SURFACE_CARD,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '@/theme/tokens'
import { ApiError } from '@/platform/api/client'
import { alertDialog } from '@/platform/confirm'
import {
  fetchReminderConfig,
  putReminderConfig,
  sendReminderNow,
} from '@/features/messaging/api'
import { messageKeys, messagingKeys } from '@/features/messaging/keys'
import { useMessageJobsForRef } from '@/features/messaging/queries'
import { formatWhen } from '@/features/messaging/status'
import { useManualMessageSend } from '@/features/messaging/use-manual-send'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { ModalSheet } from '@/ui/ModalSheet'
import { SectionHeading } from '@/ui/SectionHeading'

/** The sale facts the summary derives from (the web dialog's prop shape). */
export interface ReminderSheetSale {
  status?: string | null
  due?: string | number | null
}

/** The user-facing summary of an invoice's reminder state (the web fold). */
interface ReminderSummary {
  configured: boolean
  enabled: boolean
  fullyPaid: boolean
  cancelled: boolean
  limitReached: boolean
  nextRunAt: string | null
  pendingJob: MessageJob | null
  failedJob: MessageJob | null
}

function summarizeReminderState(
  config: ReminderConfig | null,
  jobs: MessageJob[],
  sale: ReminderSheetSale | null,
): ReminderSummary {
  const reminderJobs = jobs.filter((j) => j.job_type === 'reminder')
  const pendingJob =
    reminderJobs.find(
      (j) => j.status === 'pending' || j.status === 'processing' || j.status === 'awaiting_delivery',
    ) ?? null
  const failedJob =
    reminderJobs.find((j) => j.status === 'failed' || j.status === 'ambiguous') ?? null
  const fullyPaid = Number(sale?.due ?? 0) <= 0
  const cancelled = sale?.status === 'cancelled'
  return {
    configured: config !== null,
    enabled: config?.enabled === true,
    fullyPaid,
    cancelled,
    limitReached: config ? config.reminders_sent >= config.max_reminders : false,
    nextRunAt: pendingJob?.run_at ?? null,
    pendingJob,
    failedJob,
  }
}

const FREQ_ERROR = 'Frequency must be a whole number of days between 1 and 365.'
const MAX_ERROR = 'Maximum reminders must be between 1 and 50.'

export function ReminderSheet({
  visible,
  onClose,
  saleId,
  billNumber,
  sale,
}: {
  visible: boolean
  onClose: () => void
  saleId: string
  billNumber?: string | null
  sale: ReminderSheetSale | null
}) {
  const queryClient = useQueryClient()
  const reminderSend = useManualMessageSend('Payment reminder')

  // The configuration read (the web dialog's useReminderConfig mirror): a
  // query keyed by the reminder family, enabled while the sheet is open —
  // so the post-save invalidation refreshes the summary in place.
  const configQuery = useQuery({
    queryKey: messagingKeys.reminder(saleId),
    enabled: visible,
    queryFn: ({ signal }) => fetchReminderConfig(saleId, signal),
  })
  const config = configQuery.data?.config ?? null
  const configLoaded = !configQuery.isLoading && configQuery.isSuccess

  const [enabled, setEnabled] = useState(true)
  const [frequencyDays, setFrequencyDays] = useState('7')
  const [maxReminders, setMaxReminders] = useState('3')
  const [appliedFor, setAppliedFor] = useState<string | null>(null)
  const [freqError, setFreqError] = useState<string | null>(null)
  const [maxError, setMaxError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const [jobs, setJobs] = useState<MessageJob[]>([])

  // The sale's durable job rows (the summary's pending/failed notes).
  const jobsQuery = useMessageJobsForRef('sale', saleId)
  useEffect(() => {
    setJobs(jobsQuery.data ?? [])
  }, [jobsQuery.data])

  // Draft form state — initialized once from the persisted configuration
  // each time the sheet opens (or the config first loads while open).
  useEffect(() => {
    if (!visible || !configLoaded) return
    const key = `${saleId}:${config ? 'loaded' : 'none'}`
    if (appliedFor === key) return
    setAppliedFor(key)
    setFreqError(null)
    setMaxError(null)
    if (config) {
      setEnabled(config.enabled)
      setFrequencyDays(String(config.frequency_days))
      setMaxReminders(String(config.max_reminders))
    }
  }, [visible, saleId, config, configLoaded, appliedFor])

  const summary = summarizeReminderState(config, jobs, sale)
  const ineligible = summary.fullyPaid || summary.cancelled

  const validate = (): boolean => {
    const freq = Number(frequencyDays)
    const max = Number(maxReminders)
    const freqBad = !Number.isInteger(freq) || freq < 1 || freq > 365
    const maxBad = !Number.isInteger(max) || max < 1 || max > 50
    setFreqError(freqBad ? FREQ_ERROR : null)
    setMaxError(maxBad ? MAX_ERROR : null)
    return !freqBad && !maxBad
  }

  const handleSave = async () => {
    if (saving) return
    if (!validate()) return
    setSaving(true)
    try {
      await putReminderConfig(saleId, {
        enabled,
        frequencyDays: Number(frequencyDays),
        maxReminders: Number(maxReminders),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: messagingKeys.reminder(saleId) }),
        queryClient.invalidateQueries({ queryKey: messageKeys.jobsForRef('sale', saleId) }),
      ])
      const freq = Number(frequencyDays)
      const max = Number(maxReminders)
      alertDialog({
        title: 'Reminders saved',
        message:
          enabled && !ineligible
            ? `Up to ${max} reminder${max > 1 ? 's' : ''}, every ${freq} day${freq > 1 ? 's' : ''}.`
            : 'Reminder configuration saved.',
      })
    } catch (cause) {
      alertDialog({
        title: 'Save failed',
        message:
          cause instanceof ApiError || cause instanceof Error
            ? cause.message
            : 'Unable to save the reminder configuration.',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleSendNow = async () => {
    if (sending || ineligible) return
    setSending(true)
    try {
      // 202 + jobId → neutral feedback now, the truthful terminal outcome
      // through the job observation (the reminder configuration refreshes
      // at the terminal state — a completed send advances reminders_sent).
      await reminderSend.send(() => sendReminderNow(saleId), {
        target: { refType: 'sale', refId: saleId },
        extraTerminalKeys: [messagingKeys.reminder(saleId)],
      })
    } catch (cause) {
      alertDialog({
        title: 'Reminder failed',
        message: cause instanceof Error ? cause.message : 'Unable to send the reminder.',
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <View style={styles.frame}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>
            Payment Reminders
          </Text>
          <Text style={styles.subtitle}>
            {billNumber
              ? `WhatsApp reminders for ${billNumber}`
              : 'WhatsApp payment reminders for this invoice'}
          </Text>
        </View>

        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          {/* ── Current state (the same explicit summary as the web) ── */}
          <View style={styles.stateCard}>
            {summary.cancelled ? (
              <Text style={styles.stateDanger}>This invoice is cancelled — reminders are stopped.</Text>
            ) : summary.fullyPaid ? (
              <Text style={styles.stateSuccess}>
                This invoice is fully paid — no reminders will be sent.
              </Text>
            ) : !summary.configured ? (
              <Text style={styles.stateMuted}>
                No reminder configuration yet. Configure and enable below.
              </Text>
            ) : (
              <View style={styles.stateRows}>
                <View style={styles.stateRow}>
                  <Text style={styles.stateLabel}>Delivered reminders</Text>
                  <Text style={styles.stateValue}>
                    {config?.reminders_sent ?? 0} of {config?.max_reminders ?? '—'}
                    {summary.limitReached ? ' (limit reached)' : ''}
                  </Text>
                </View>
                {summary.enabled && summary.nextRunAt && !ineligible && !summary.limitReached ? (
                  <View style={styles.stateRow}>
                    <Text style={styles.stateLabel}>Next reminder</Text>
                    <Text style={styles.stateValue}>{formatWhen(summary.nextRunAt)}</Text>
                  </View>
                ) : null}
                {config?.last_reminder_at ? (
                  <View style={styles.stateRow}>
                    <Text style={styles.stateLabel}>Last reminder</Text>
                    <Text style={styles.stateValue}>{formatWhen(config.last_reminder_at)}</Text>
                  </View>
                ) : null}
                {!summary.enabled ? (
                  <Text style={styles.stateMuted}>Reminders are currently disabled.</Text>
                ) : null}
                {summary.pendingJob?.status === 'processing' ? (
                  <Text style={styles.stateMuted}>A reminder is being delivered right now…</Text>
                ) : null}
                {summary.pendingJob?.status === 'pending' && summary.pendingJob.attempts > 1 ? (
                  <Text style={styles.stateWarning}>
                    The last reminder didn&apos;t go through — it will retry automatically.
                  </Text>
                ) : null}
                {summary.failedJob && !summary.pendingJob ? (
                  <Text style={styles.stateDanger}>
                    The last reminder didn&apos;t go through. It couldn&apos;t be sent on WhatsApp.
                  </Text>
                ) : null}
              </View>
            )}
          </View>

          {/* ── Configuration ── */}
          <SectionHeading
            title="Configuration"
            description="When enabled and the invoice still has a balance, the first reminder is scheduled one interval from now. Each successful reminder uses the invoice's current balance and stops automatically once it is fully paid or cancelled."
          />
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Enable reminders</Text>
            <Switch
              value={enabled}
              onValueChange={(v) => {
                setEnabled(v)
                setFreqError(null)
                setMaxError(null)
              }}
              accessibilityLabel="Enable reminders"
            />
          </View>
          {enabled ? (
            <View style={styles.fieldGrid}>
              <Field
                label="Every (days)"
                value={frequencyDays}
                onChangeText={(text) => {
                  setFrequencyDays(text)
                  if (freqError != null) setFreqError(null)
                }}
                error={freqError}
                keyboardType="number-pad"
              />
              <Field
                label="Max reminders"
                value={maxReminders}
                onChangeText={(text) => {
                  setMaxReminders(text)
                  if (maxError != null) setMaxError(null)
                }}
                error={maxError}
                keyboardType="number-pad"
              />
            </View>
          ) : (
            <View style={styles.stateRow}>
              <Text style={styles.stateLabel}>Interval</Text>
              <Text style={styles.stateValue}>
                Every {frequencyDays} days · up to {maxReminders}
              </Text>
            </View>
          )}
        </ScrollView>

        <View style={styles.footer}>
          <Button
            title="Send Reminder Now"
            variant="outline"
            onPress={() => void handleSendNow()}
            loading={sending}
            disabled={ineligible || sending}
            accessibilityHint="Sends one WhatsApp payment reminder immediately"
          />
          <Button
            title="Save Configuration"
            onPress={() => void handleSave()}
            loading={saving}
            disabled={saving}
            accessibilityHint="Saves the reminder configuration"
          />
        </View>
      </View>
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  frame: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.lg,
    maxHeight: '85%',
    overflow: 'hidden',
  },
  header: {
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.lg,
    paddingBottom: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    gap: 2,
  },
  title: {
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  body: {
    flexGrow: 0,
  },
  bodyContent: {
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  stateCard: {
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
  stateRows: {
    gap: SPACE.xs,
  },
  stateRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  stateLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  stateValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    textAlign: 'right',
  },
  stateMuted: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  stateSuccess: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: SUCCESS,
  },
  stateWarning: {
    fontSize: FONT.caption,
    color: INDIGO,
  },
  stateDanger: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: DANGER,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  switchLabel: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  fieldGrid: {
    gap: SPACE.md,
  },
  footer: {
    padding: SPACE.lg,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    gap: SPACE.md,
  },
})
