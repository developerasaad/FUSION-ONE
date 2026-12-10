// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MessagingScreen — the ONE cohesive operational Messaging surface of the
 * mobile application (the pushed route /messages, reached from the header's
 * Messages control; the behavioral reference is the web MessagingPage): a
 * single continuous surface that reads top-to-bottom as the messaging
 * operation's monitoring view.
 *
 *   1. Overview metrics   — the compact today/pending/failed/awaiting
 *                            counts (four tiles over the ONE overview read).
 *   2. Delivery health    — the WhatsApp connection + processor health +
 *                            last delivery, with the attention state when
 *                            messages need action (the "Show failed
 *                            messages" action filters the history below)
 *                            and the owner's integration Sync action.
 *   3. Send payment       — the owner's ONE manual-send entry (the mobile
 *                            counterpart of the web SendPaymentDetails
 *                            button): durable job creation through the
 *                            shared manual-send layer.
 *   4. Message history    — the durable job register: the status filter,
 *                            the keyset-paginated rows (scroll-to-load),
 *                            the details sheet and pull-to-refresh.
 *
 * Automation and Payment Details configuration live on Settings (/settings)
 * — the same split the web product established. The job observation
 * transport is the polling adapter (observe-job.ts — the documented choice;
 * the SSE stream stays web-only).
 */
import { useEffect, useMemo, useState } from 'react'
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Send, ShieldCheck } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { useSession } from '@/platform/session'
import { alertDialog } from '@/platform/confirm'
import { Card } from '@/ui/Card'
import { Button } from '@/ui/Button'
import { SectionHeading } from '@/ui/SectionHeading'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge } from '@/ui/StatusBadge'
import { withAlpha } from '@/ui/color'
import { DANGER, BORDER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import type { MessageJob, MessageJobStatus } from '@fusion-one/core'

import { useMessagingOverview, useMessageJobs, useSyncIntegration } from './queries'
import { JOB_STATUS_META, TRIGGER_LABELS, formatWhen, jobRefLabel } from './status'
import { JobDetailSheet } from './JobDetailSheet'
import { SendPaymentDetailsSheet } from './SendPaymentDetailsSheet'

/** The filter chips — statuses + All (the web HistorySection set). */
const STATUS_FILTERS: ReadonlyArray<{ value: MessageJobStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'processing', label: 'Processing' },
  { value: 'awaiting_delivery', label: 'Awaiting delivery' },
  { value: 'succeeded', label: 'Succeeded' },
  { value: 'failed', label: 'Failed' },
  { value: 'ambiguous', label: 'Ambiguous' },
  { value: 'cancelled', label: 'Cancelled' },
]

/** One overview metric tile. */
function MetricTile({
  label,
  value,
  tone,
}: {
  label: string
  value: number | null
  tone: 'ok' | 'busy' | 'bad'
}) {
  const color = tone === 'ok' ? SUCCESS : tone === 'bad' ? DANGER : WARNING
  return (
    <View style={styles.tile}>
      {value == null ? (
        <Skeleton width={48} height={26} />
      ) : (
        <Text style={[styles.tileValue, { color }]}>{value}</Text>
      )}
      <Text style={styles.tileLabel}>{label}</Text>
    </View>
  )
}

/** The overview metrics section (the compact today/pending/failed counts). */
function OverviewMetrics() {
  const overviewQuery = useMessagingOverview()
  const jobs = overviewQuery.data?.jobs ?? null

  return (
    <View style={styles.metricsGrid}>
      <MetricTile label="Sent today" value={jobs?.sentToday ?? null} tone="ok" />
      <MetricTile label="Pending" value={jobs?.pending ?? null} tone="busy" />
      <MetricTile label="Failed today" value={jobs?.failed ?? null} tone="bad" />
      <MetricTile label="Awaiting delivery" value={jobs?.awaitingDelivery ?? null} tone="busy" />
    </View>
  )
}

export function MessagingScreen() {
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()
  const { isOwner } = useSession()
  const overviewQuery = useMessagingOverview()
  const syncMutation = useSyncIntegration()

  const [statusFilter, setStatusFilter] = useState<MessageJobStatus | 'all'>('all')
  const [openJobId, setOpenJobId] = useState<string | null>(null)
  const [sendOpen, setSendOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  // The "Show failed messages" action from the delivery-health card seeds
  // the history's status filter (the web page's one-shot pattern: the
  // requested filter is adopted exactly once; the user's own filter
  // changes afterward take precedence).
  const [requestedStatus, setRequestedStatus] = useState<MessageJobStatus | null>(null)
  useEffect(() => {
    if (requestedStatus != null) {
      setStatusFilter(requestedStatus)
      setRequestedStatus(null)
    }
  }, [requestedStatus])

  const jobsQuery = useMessageJobs({
    statuses: statusFilter === 'all' ? undefined : [statusFilter],
  })
  const rows = useMemo(
    () => (jobsQuery.data?.pages ?? []).flatMap((page) => page.jobs),
    [jobsQuery.data],
  )
  const pagination = useInfiniteListPagination(jobsQuery)

  const meta = overviewQuery.data?.meta ?? null
  const jobs = overviewQuery.data?.jobs ?? null
  const failedCount = jobs?.failed ?? 0
  const needsAttention = !overviewQuery.isLoading && failedCount > 0
  const configured = meta?.configured ?? false

  const handleSync = async () => {
    try {
      const result = await syncMutation.mutateAsync()
      if (result.notConfigured) {
        alertDialog({
          title: 'Not configured',
          message:
            'The backend WhatsApp Cloud API credentials are incomplete — set the missing variables shown on the health card in the backend environment.',
        })
      }
    } catch (cause) {
      alertDialog({
        title: 'Sync failed',
        message:
          cause instanceof Error ? cause.message : 'Unable to sync integration health.',
      })
    }
  }

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: ['messaging'] })
    } finally {
      setRefreshing(false)
    }
  }

  const listHeader = (
    <View style={styles.sectionStack}>
      <SectionHeading
        title="Overview"
        description="WhatsApp messaging — delivery activity and history."
      />
      <OverviewMetrics />
      {overviewQuery.isError ? (
        <Card style={styles.errorStrip}>
          <Text style={styles.errorText}>Unable to load the messaging overview.</Text>
        </Card>
      ) : null}

      {/* Delivery health — quiet when healthy, the attention state when
          messages need action. */}
      <View style={styles.healthGap}>
        <SectionHeading title="Delivery health" />
        <Card style={styles.healthCard}>
          <View style={styles.healthHead}>
            <View style={styles.healthHeadLeft}>
              <ShieldCheck size={ICON_SIZE.sm} color={configured ? SUCCESS : WARNING} />
              <Text style={styles.healthTitle}>Delivery health</Text>
            </View>
            <View style={styles.healthHeadRight}>
              {overviewQuery.data == null ? (
                <Skeleton width={90} height={22} />
              ) : (
                <StatusBadge tone={configured ? 'ok' : 'warn'}>
                  {configured ? 'Connected' : 'Configuration incomplete'}
                </StatusBadge>
              )}
              {isOwner ? (
                <Button
                  title="Sync"
                  variant="outline"
                  icon={RefreshCw}
                  onPress={() => void handleSync()}
                  disabled={syncMutation.isPending}
                />
              ) : null}
            </View>
          </View>

          {/* Precise configuration diagnostics — missing variable NAMES only. */}
          {meta != null && !meta.configured && meta.missingConfiguration.length > 0 ? (
            <View style={styles.configBlock}>
              <Text style={styles.configTitle}>Missing from the backend environment:</Text>
              <Text style={styles.configNames}>
                {meta.missingConfiguration.map((name) => name).join('  ')}
              </Text>
            </View>
          ) : null}

          {/* The attention state when messages need action. */}
          {needsAttention ? (
            <View style={styles.attentionBlock}>
              <View style={styles.attentionTextBlock}>
                <Text style={styles.attentionTitle}>
                  {failedCount} {failedCount === 1 ? 'message needs' : 'messages need'} attention
                </Text>
                <Text style={styles.attentionBody}>Some messages could not be delivered.</Text>
              </View>
              <Button
                title="Show failed messages"
                variant="outline"
                onPress={() => setRequestedStatus('failed')}
              />
            </View>
          ) : null}

          {/* Health fact rows. */}
          <View style={styles.healthRows}>
            <HealthRow
              label="WhatsApp"
              value={overviewQuery.data == null ? null : configured ? 'Connected' : 'Not configured'}
            />
            <HealthRow
              label="Message processing"
              value={overviewQuery.data == null ? null : 'Running'}
            />
            <HealthRow
              label="Last successful delivery"
              value={
                overviewQuery.data == null ? null : formatWhen(meta?.lastSuccessfulSendAt)
              }
            />
          </View>
        </Card>
      </View>

      {/* The owner's ONE manual-send entry (durable job creation). */}
      {isOwner ? (
        <View style={styles.sendGap}>
          <Card style={styles.sendCard}>
            <View style={styles.sendRow}>
              <View style={styles.sendTextBlock}>
                <Text style={styles.sendTitle}>Send payment details</Text>
                <Text style={styles.sendBody}>
                  One WhatsApp message with the payment QR, the UPI ID and the party&apos;s
                  outstanding invoices.
                </Text>
              </View>
              <Button title="Send" icon={Send} onPress={() => setSendOpen(true)} />
            </View>
          </Card>
        </View>
      ) : null}

      {/* Message history — the durable job register. */}
      <View style={styles.historyGap}>
        <SectionHeading
          title="Message history"
          description="Durable message jobs — newest first. Select a row for the full delivery history."
        />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
          accessibilityLabel="Filter messages by status"
        >
          {STATUS_FILTERS.map((filter) => {
            const active = statusFilter === filter.value
            return (
              <Pressable
                key={filter.value}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setStatusFilter(filter.value)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>
                  {filter.label}
                </Text>
              </Pressable>
            )
          })}
        </ScrollView>
      </View>
    </View>
  )

  const renderRow = ({ item }: { item: MessageJob }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${jobRefLabel(item)} — ${JOB_STATUS_META[item.status]?.label ?? item.status}`}
      onPress={() => setOpenJobId(item.id)}
      style={({ pressed }) => [styles.jobRow, pressed && styles.jobRowPressed]}
    >
      <View style={styles.jobMain}>
        <View style={styles.jobTitleRow}>
          <Text numberOfLines={1} style={styles.jobTitle}>
            {jobRefLabel(item)}
          </Text>
          <Text style={styles.jobTrigger}>
            {TRIGGER_LABELS[item.trigger_source] ?? item.trigger_source}
          </Text>
        </View>
        <Text numberOfLines={1} style={styles.jobMeta}>
          {formatWhen(item.created_at)}
          {item.attempts > 1 ? ` · ${item.attempts} attempts` : ''}
        </Text>
        {item.last_error_message != null ? (
          <Text numberOfLines={1} style={styles.jobError}>
            {item.product_error?.message ?? item.last_error_message}
          </Text>
        ) : null}
      </View>
      <StatusBadge tone={JOB_STATUS_META[item.status]?.tone ?? 'neutral'}>
        {JOB_STATUS_META[item.status]?.label ?? item.status}
      </StatusBadge>
    </Pressable>
  )

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Messages" fallbackHref="/home" />
      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={renderRow}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          pagination.isLoadingFirst ? (
            <View style={styles.skeletonBlock} accessibilityLabel="Loading message history">
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={styles.skeletonCard}>
                  <Skeleton width="70%" height={14} />
                  <Skeleton width="45%" height={12} />
                </View>
              ))}
            </View>
          ) : pagination.initialFailed ? (
            <ListFirstLoadError
              onRetry={pagination.retryInitial}
              message="Unable to load message history"
            />
          ) : (
            <EmptyState
              icon={Send}
              title={statusFilter === 'all' ? 'No messages yet' : 'No messages with this status'}
              description={
                statusFilter === 'all'
                  ? 'Messages sent from FUSION ONE will appear here.'
                  : 'Try a different status filter.'
              }
            />
          )
        }
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={rows.length > 0} />}
        onEndReached={() => pagination.loadMore()}
        onEndReachedThreshold={0.4}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
        }
        contentContainerStyle={[
          styles.content,
          { paddingTop: SPACE.lg, paddingBottom: insets.bottom + SPACE.xl },
        ]}
        style={styles.list}
      />

      <JobDetailSheet jobId={openJobId} onClose={() => setOpenJobId(null)} />
      <SendPaymentDetailsSheet visible={sendOpen} onClose={() => setSendOpen(false)} />
    </View>
  )
}

/** A compact summary fact row inside the delivery-health card. */
function HealthRow({ label, value }: { label: string; value: string | null }) {
  return (
    <View style={styles.healthRow}>
      <Text style={styles.healthRowLabel}>{label}</Text>
      {value == null ? (
        <Skeleton width={64} height={14} />
      ) : (
        <Text numberOfLines={1} style={styles.healthRowValue}>
          {value}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  list: {
    flex: 1,
  },
  content: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.sm,
  },
  sectionStack: {
    gap: SPACE.md,
    marginBottom: SPACE.md,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.md,
  },
  tile: {
    flexBasis: '47%',
    flexGrow: 1,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.md,
    gap: SPACE.xs,
  },
  tileValue: {
    fontSize: FONT.heading,
    fontWeight: '700',
  },
  tileLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  errorStrip: {
    padding: SPACE.md,
    flexDirection: 'row',
    alignItems: 'center',
  },
  errorText: {
    fontSize: FONT.caption,
    color: DANGER,
    flexShrink: 1,
  },
  healthGap: {
    gap: SPACE.md,
  },
  healthCard: {
    gap: SPACE.md,
  },
  healthHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  healthHeadLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexShrink: 1,
  },
  healthTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  healthHeadRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexShrink: 0,
  },
  configBlock: {
    borderWidth: 1,
    borderColor: withAlpha(WARNING, 0.35),
    backgroundColor: withAlpha(WARNING, 0.08),
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
    gap: SPACE.xs,
  },
  configTitle: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: WARNING,
  },
  configNames: {
    fontSize: FONT.caption,
    fontFamily: 'monospace',
    color: TEXT_SECONDARY,
  },
  attentionBlock: {
    borderWidth: 1,
    borderColor: withAlpha(DANGER, 0.35),
    backgroundColor: withAlpha(DANGER, 0.06),
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  attentionTextBlock: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  attentionTitle: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: DANGER,
  },
  attentionBody: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  healthRows: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
  },
  healthRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: withAlpha(TEXT_PRIMARY, 0.06),
    paddingVertical: SPACE.sm,
  },
  healthRowLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  healthRowValue: {
    flexShrink: 1,
    textAlign: 'right',
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  sendGap: {
    gap: SPACE.md,
  },
  sendCard: {
    padding: SPACE.md,
  },
  sendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  sendTextBlock: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  sendTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  sendBody: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  historyGap: {
    gap: SPACE.md,
  },
  chipsRow: {
    flexDirection: 'row',
    gap: SPACE.sm,
    paddingRight: SPACE.lg,
  },
  chip: {
    minHeight: 32,
    justifyContent: 'center',
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: SURFACE_CARD,
    paddingHorizontal: SPACE.md,
  },
  chipActive: {
    backgroundColor: TEXT_PRIMARY,
    borderColor: TEXT_PRIMARY,
  },
  chipLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  chipLabelActive: {
    color: SURFACE_CARD,
  },
  jobRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.md,
  },
  jobRowPressed: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  jobMain: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  jobTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  jobTitle: {
    flexShrink: 1,
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  jobTrigger: {
    fontSize: 10,
    fontWeight: '600',
    color: TEXT_DISABLED,
    textTransform: 'uppercase',
  },
  jobMeta: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  jobError: {
    fontSize: FONT.caption,
    color: DANGER,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
  skeletonCard: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
})
