// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AlertsScreen — the grouped, server-prepared operational alert surface of
 * the mobile application (the pushed route /alerts, reached from the
 * header's Alerts control; the behavioral reference is the web target's
 * AlertsMenu panel): the grouped overview (overdue receivables/payables,
 * aging stock, unconverted quotations, failed/unclear messages, FY state,
 * security and integration incidents — all computed and persisted by the
 * backend; the screen only renders the result), and each group's
 * cursor-paginated items with the web's exact notification actions (mark
 * read, mark group read, acknowledge, dismiss — with the 403 critical
 * incident rule surfaced).
 *
 * Freshness: the same 30s staleTime + ['alerts'] invalidation contract the
 * web keeps; opening the surface lazily enables the groups read, cached
 * groups stay in place during a background refresh, and pull-to-refresh
 * re-resolves the family.
 */
import { useCallback, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Info,
} from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { Skeleton } from '@/ui/Skeleton'
import { withAlpha } from '@/ui/color'
import { alertDialog } from '@/platform/confirm'
import { DANGER, INDIGO, BORDER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import type { Alert, AlertGroup, AlertSeverity } from './alert-model'
import { alertActionHref, groupTitleFallback } from './alert-model'
import {
  ALERT_ITEMS_PAGE_SIZE,
  useAcknowledgeAlert,
  useAlertGroupItems,
  useAlertsGroups,
  useDismissAlert,
  useMarkGroupRead,
} from './use-alerts'

/** The severity presentation vocabulary (the web SEVERITY_STYLES). */
const SEVERITY_META: Record<AlertSeverity, { icon: typeof AlertCircle; color: string; title: string }> = {
  critical: { icon: AlertCircle, color: DANGER, title: DANGER },
  warning: { icon: AlertTriangle, color: WARNING, title: WARNING },
  info: { icon: Info, color: INDIGO, title: INDIGO },
}

function severityMeta(severity: AlertSeverity) {
  return SEVERITY_META[severity] ?? SEVERITY_META.warning
}

// ── The overview (group summaries) ───────────────────────────────────────────

function AlertsOverview({ onOpenGroup }: { onOpenGroup: (key: string) => void }) {
  const groups = useAlertsGroups(true)
  const queryClient = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: ['alerts', 'groups'] })
    } finally {
      setRefreshing(false)
    }
  }

  const renderGroup = ({ item }: { item: AlertGroup }) => {
    const meta = severityMeta(item.highestSeverity)
    const Icon = meta.icon
    const single = item.count === 1
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${item.title}: ${item.count} ${single ? 'alert' : 'items'} needing attention`}
        onPress={() => onOpenGroup(item.key)}
        style={({ pressed }) => [styles.groupRow, pressed && styles.rowPressed]}
      >
        <Icon size={ICON_SIZE.sm} color={meta.color} />
        <View style={styles.groupTextBlock}>
          <View style={styles.groupTitleRow}>
            <Text style={[styles.groupTitle, { color: meta.title }]} numberOfLines={1}>
              {item.title}
            </Text>
            {item.unreadCount > 0 ? <View style={styles.unreadDot} /> : null}
          </View>
          <Text style={styles.groupCaption} numberOfLines={1}>
            {item.totalAmount != null && item.totalAmount.length > 0
              ? `${item.count} ${single ? 'item' : 'items'} · ${item.totalAmount}`
              : `${item.count} ${single ? 'alert' : 'items'} needing attention`}
          </Text>
        </View>
        <ChevronRight size={ICON_SIZE.sm} color={TEXT_DISABLED} />
      </Pressable>
    )
  }

  return (
    <FlatList
      data={groups.groups}
      keyExtractor={(item) => item.key}
      renderItem={renderGroup}
      style={styles.list}
      contentContainerStyle={[styles.content, { paddingBottom: SPACE.xl }]}
      ListHeaderComponent={
        groups.isLoading || groups.groups.length === 0
          ? undefined
          : (
            <Text style={styles.countLine}>
              {groups.groups.reduce((sum, g) => sum + g.count, 0)} active alerts
            </Text>
          )
      }
      ListEmptyComponent={
        groups.isLoading ? (
          <View style={styles.skeletonBlock} accessibilityLabel="Loading alerts">
            {[0, 1, 2, 3].map((i) => (
              <View key={i} style={styles.groupRow}>
                <Skeleton width={ICON_SIZE.sm} height={ICON_SIZE.sm} style={styles.skeletonIcon} />
                <View style={styles.skeletonText}>
                  <Skeleton width="70%" height={12} />
                  <Skeleton width="45%" height={10} />
                </View>
              </View>
            ))}
          </View>
        ) : groups.isError ? (
          <EmptyState
            icon={AlertTriangle}
            title="Couldn't load alerts."
            description="Something went wrong. Please try again."
          />
        ) : (
          <EmptyState icon={Bell} title="All clear" description="Nothing needs your attention." />
        )
      }
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
      }
    />
  )
}

// ── The group detail (paginated items) ───────────────────────────────────────

function AlertItemRow({
  alert,
  onAcknowledge,
  onDismiss,
  busy,
  onNavigate,
}: {
  alert: Alert
  onAcknowledge: () => void
  onDismiss: () => void
  busy: boolean
  onNavigate: (href: Href) => void
}) {
  const meta = severityMeta(alert.severity)
  const Icon = meta.icon
  const href = alert.action != null ? alertActionHref(alert.action) : null

  return (
    <View style={styles.itemRow}>
      <View style={styles.itemHead}>
        <Icon size={ICON_SIZE.sm} color={meta.color} />
        <View style={styles.itemTextBlock}>
          <View style={styles.groupTitleRow}>
            <Text style={[styles.itemTitle, { color: meta.title }]} numberOfLines={2}>
              {alert.title}
            </Text>
            {!alert.read ? <View style={styles.unreadDot} /> : null}
          </View>
          <Text style={styles.itemMessage}>{alert.message}</Text>
          {href != null && alert.action != null ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={alert.action.label}
              onPress={() => onNavigate(href)}
              style={styles.itemAction}
            >
              <Text style={styles.itemActionLabel}>{alert.action.label} →</Text>
            </Pressable>
          ) : null}
          <View style={styles.itemActionsRow}>
            {alert.acknowledged ? (
              <View style={styles.acknowledgedRow}>
                <Check size={ICON_SIZE.xs} color={SUCCESS} />
                <Text style={styles.acknowledgedLabel}>Acknowledged</Text>
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Acknowledge"
                disabled={busy}
                onPress={onAcknowledge}
                style={styles.itemActionButton}
              >
                <Text style={styles.itemActionText}>Acknowledge</Text>
              </Pressable>
            )}
            {!alert.dismissed ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss for me"
                accessibilityHint="Hide this for me (the condition itself stays active)"
                disabled={busy}
                onPress={onDismiss}
                style={styles.itemActionButton}
              >
                <View style={styles.dismissRow}>
                  <EyeOff size={ICON_SIZE.xs} color={TEXT_DISABLED} />
                  <Text style={styles.dismissLabel}>Dismiss</Text>
                </View>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </View>
  )
}

function AlertGroupDetail({
  groupKey,
  onBack,
  onNavigate,
}: {
  groupKey: string
  onBack: () => void
  onNavigate: (href: Href) => void
}) {
  const feed = useAlertGroupItems(groupKey)
  const markGroupRead = useMarkGroupRead()
  const acknowledge = useAcknowledgeAlert()
  const dismiss = useDismissAlert()
  const [busy, setBusy] = useState(false)

  const title =
    feed.items[0] != null
      ? feed.items[0].title.replace(/ \(90\+ days\)| \(60\+ days\)/, '')
      : groupTitleFallback(groupKey)

  const runAction = useCallback(
    async (
      run: () => Promise<unknown>,
      failureTitle: string,
      failureMessage: string,
      failureOverride?: (message: string) => string,
    ) => {
      setBusy(true)
      try {
        await run()
      } catch (cause) {
        const message =
          cause instanceof Error && cause.message.length > 0 ? cause.message : failureMessage
        alertDialog({
          title: failureTitle,
          message: failureOverride != null ? failureOverride(message) : message,
        })
      } finally {
        setBusy(false)
      }
    },
    [],
  )

  const renderRow = ({ item }: { item: Alert }) => (
    <AlertItemRow
      alert={item}
      busy={busy || acknowledge.isPending || dismiss.isPending}
      onAcknowledge={() =>
        void runAction(() => acknowledge.mutateAsync(item.id), 'Could not acknowledge', 'The alert could not be acknowledged.')
      }
      onDismiss={() =>
        void runAction(
          () => dismiss.mutateAsync(item.id),
          'Could not dismiss',
          'The alert could not be dismissed.',
          // 403: critical security/integration incidents cannot be dismissed
          // while unresolved — surface the rule (the web's exact copy).
          (message) =>
            message.includes('cannot be dismissed')
              ? 'Critical incidents cannot be dismissed while unresolved'
              : message,
        )
      }
      onNavigate={onNavigate}
    />
  )

  return (
    <View style={styles.detailFrame}>
      <View style={styles.detailHead}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to alerts"
          onPress={onBack}
          style={styles.backRow}
        >
          <ChevronLeft size={ICON_SIZE.md} color={TEXT_PRIMARY} />
          <Text style={styles.backLabel}>Back</Text>
        </Pressable>
        <Text numberOfLines={1} style={styles.detailTitle}>
          {title}
        </Text>
        {feed.items.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Mark all as read"
            disabled={markGroupRead.isPending}
            onPress={() =>
              void runAction(
                () => markGroupRead.mutateAsync(groupKey),
                'Could not mark as read',
                'The group could not be marked as read.',
              )
            }
            style={styles.markAllButton}
          >
            {markGroupRead.isPending ? (
              <Text style={styles.markAllSaving}>…</Text>
            ) : (
              <CheckCheck size={ICON_SIZE.md} color={TEXT_SECONDARY} />
            )}
          </Pressable>
        ) : (
          <View style={styles.markAllButton} />
        )}
      </View>

      <FlatList
        data={feed.items}
        keyExtractor={(item) => item.id}
        renderItem={renderRow}
        style={styles.list}
        contentContainerStyle={[styles.content, { paddingBottom: SPACE.xl }]}
        onEndReached={() => feed.fetchNextPage()}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          feed.isLoading ? (
            <View style={styles.skeletonBlock} accessibilityLabel="Loading alerts">
              {[0, 1, 2].map((i) => (
                <View key={i} style={styles.itemRow}>
                  <View style={styles.itemHead}>
                    <Skeleton width={ICON_SIZE.sm} height={ICON_SIZE.sm} style={styles.skeletonIcon} />
                    <View style={styles.skeletonText}>
                      <Skeleton width="60%" height={12} />
                      <Skeleton width="90%" height={10} />
                    </View>
                  </View>
                </View>
              ))}
            </View>
          ) : feed.isError ? (
            <EmptyState
              icon={AlertTriangle}
              title="Couldn't load these alerts."
              description="Something went wrong. Please try again."
            />
          ) : (
            <EmptyState icon={Bell} title="Nothing needs attention here." />
          )
        }
        ListFooterComponent={
          <View>
            {feed.isFetchingNextPage ? (
              <Text style={styles.loadingMore}>Loading more…</Text>
            ) : null}
            {!feed.hasNextPage && feed.items.length > ALERT_ITEMS_PAGE_SIZE ? (
              <Text style={styles.endOfList}>End of list</Text>
            ) : null}
          </View>
        }
      />
    </View>
  )
}

// ── The screen (overview ↔ group detail) ────────────────────────────────────

export function AlertsScreen() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const [openGroup, setOpenGroup] = useState<string | null>(null)

  const navigateTo = (href: Href) => {
    router.push(href)
  }

  return (
    <View style={styles.screen}>
      {openGroup == null ? (
        <>
          <ScreenHeader title="Alerts" fallbackHref="/home" />
          <AlertsOverview onOpenGroup={setOpenGroup} />
        </>
      ) : (
        <View style={[styles.detailHeaderFrame, { paddingTop: insets.top }]}>
          <AlertGroupDetail
            groupKey={openGroup}
            onBack={() => setOpenGroup(null)}
            onNavigate={navigateTo}
          />
        </View>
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
  countLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    marginBottom: SPACE.xs,
  },
  groupRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  rowPressed: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  groupTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  groupTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  groupTitle: {
    flexShrink: 1,
    fontSize: FONT.body,
    fontWeight: '600',
  },
  groupCaption: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  unreadDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: INDIGO,
    flexShrink: 0,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
  skeletonIcon: {
    borderRadius: 999,
  },
  skeletonText: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  detailFrame: {
    flex: 1,
  },
  detailHeaderFrame: {
    flex: 1,
  },
  detailHead: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    paddingHorizontal: SPACE.sm,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    backgroundColor: SURFACE_BACKGROUND,
  },
  backRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
  },
  backLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  detailTitle: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_DISABLED,
    textTransform: 'uppercase',
    textAlign: 'center',
  },
  markAllButton: {
    width: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markAllSaving: {
    fontSize: FONT.body,
    color: TEXT_DISABLED,
  },
  itemRow: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
  },
  itemHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.md,
  },
  itemTextBlock: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  itemTitle: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '600',
    lineHeight: 16,
  },
  itemMessage: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  itemAction: {
    alignSelf: 'flex-start',
    paddingVertical: SPACE.xs,
  },
  itemActionLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: INDIGO,
  },
  itemActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    marginTop: SPACE.xs,
  },
  itemActionButton: {
    minHeight: 32,
    justifyContent: 'center',
  },
  itemActionText: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  dismissRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
  },
  dismissLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
  acknowledgedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
  },
  acknowledgedLabel: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: SUCCESS,
  },
  loadingMore: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    paddingVertical: SPACE.md,
    textAlign: 'center',
  },
  endOfList: {
    fontSize: 10,
    color: withAlpha(TEXT_DISABLED, 0.6),
    paddingVertical: SPACE.sm,
    textAlign: 'center',
  },
})
