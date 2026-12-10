// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * RecentActivityCard — the bounded preview of the selected financial
 * year's latest business events (the mobile mirror of the web target's
 * RecentActivityCard). Backend-ordered and limited to five records with
 * stable record identities; cancelled documents are explicitly
 * distinguished, and every sale/purchase/payment record links to its
 * transaction surface.
 *
 * PERMANENT STRUCTURE (§47): the card reserves its five-record
 * presentation from the first frame. Every record row — loading skeleton
 * and real record alike — occupies the SAME fixed row slot, so any mix of
 * records, fewer records, an empty result, a failed request or a
 * background refresh keeps the card's allocated height exactly:
 *
 *   pending  → five slot-matched skeleton rows;
 *   loaded   → the actual records + neutral unused trailing slots;
 *   empty    → the same allocated region with the concise message;
 *   error    → the same allocated region with the local Retry;
 *   long party names / bill numbers truncate and never increase height.
 *
 * A cancelled document folds its "Cancelled" indication into the record's
 * second line (alongside the party when one exists) — every row keeps the
 * two-line geometry. No transactions are ever invented.
 *
 * WEB-DEVIATION (documented navigation targets): a sale record opens the
 * REAL mobile sale detail; purchase and payment records route to the
 * honest More-workspace placeholders of this batch (their registers are
 * later batches' work — the navigation states plainly where each surface
 * stands).
 */
import { History } from 'lucide-react-native'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import type { DashboardActivityRecord } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, VIOLET } from '@/theme/tokens'
import { MoneyText } from '@/ui/MoneyText'
import { Skeleton } from '@/ui/Skeleton'
import { Button } from '@/ui/Button'
import { withAlpha } from '@/ui/color'
import { useSectionInView } from './use-section-in-view'
import { SectionRefreshing, sectionStates } from './SectionState'
import { useDashboardRecentActivity } from './api'

/** The reserved record-row count — the card's presentation maximum. */
const MAX_ROWS = 5
/** The ONE fixed row-slot height shared by real records, skeletons and
 *  empty trailing space (the approved two-line row). */
const ROW_SLOT = 56
/** The permanent list-region height: the five fixed slots. */
const LIST_REGION_HEIGHT = MAX_ROWS * ROW_SLOT

/** The row-accent register — the kind's primary-identifier tint, derived
 *  from the design tokens (the web pair's sky/indigo reads as the mobile
 *  tokens' violet/indigo so no hex enters outside tokens.ts). */
const ACTIVITY_TYPES: Record<
  DashboardActivityRecord['kind'],
  { label: string; primary: string; to: (recordId: string) => Href }
> = {
  sale: {
    label: 'Sale',
    primary: SUCCESS,
    to: (id) => ({ pathname: '/sales/[id]', params: { id } }) as Href,
  },
  purchase: {
    label: 'Purchase',
    primary: INDIGO,
    to: () => '/more/purchases' as Href,
  },
  payment_in: {
    label: 'Payment In',
    primary: VIOLET,
    to: () => '/more/payments' as Href,
  },
  payment_out: {
    label: 'Payment Out',
    primary: DANGER,
    to: () => '/more/payments' as Href,
  },
}

function ActivityRowSkeleton() {
  return (
    <View style={[styles.rowSlot, styles.skeletonRow]}>
      <View style={styles.chipPlaceholder} />
      <View style={styles.skeletonTextBlock}>
        <Skeleton width={144} height={12} />
      </View>
      <View style={styles.rowRight}>
        <Skeleton width={64} height={14} />
      </View>
    </View>
  )
}

/** One real record row — the fixed two-line geometry: the primary
 *  identifier, one contextual second line (party name, or the cancelled
 *  indication with the party), the amount and the date/device line. */
function ActivityRow({ record }: { record: DashboardActivityRecord }) {
  const router = useRouter()
  const type = ACTIVITY_TYPES[record.kind]
  const cancelled = record.status === 'cancelled'
  const primary = record.billNumber ?? record.partyName ?? '—'
  // The one second line: the party name (when the primary is a bill
  // number), or the cancelled indication with the party folded in.
  const secondary = cancelled
    ? record.billNumber && record.partyName
      ? `Cancelled · ${record.partyName}`
      : 'Cancelled document'
    : record.billNumber
      ? (record.partyName ?? '—')
      : null

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${type.label} ${primary}${record.partyName != null ? `, ${record.partyName}` : ''}, ${record.amount} rupees`}
      onPress={() => router.push(type.to(record.recordId))}
      style={({ pressed }) => [styles.rowSlot, styles.row, pressed && styles.rowPressed]}
    >
      <View style={[styles.chip, cancelled && styles.chipCancelled]}>
        <Text style={[styles.chipText, cancelled && styles.chipTextCancelled]}>{type.label}</Text>
      </View>
      <View style={styles.rowTextBlock}>
        <Text
          numberOfLines={1}
          style={[styles.rowPrimary, { color: cancelled ? TEXT_DISABLED : type.primary }]}
        >
          {primary}
        </Text>
        {secondary != null ? (
          <Text numberOfLines={1} style={styles.rowSecondary}>
            {secondary}
          </Text>
        ) : null}
      </View>
      <View style={styles.rowRight}>
        <MoneyText value={record.amount} size="sm" tone={cancelled ? 'muted' : 'default'} />
        <Text numberOfLines={1} style={styles.rowMeta}>
          {record.devices != null ? `${record.devices} · ` : ''}
          {record.date}
        </Text>
      </View>
    </Pressable>
  )
}

export function RecentActivityCard({ fy }: { fy: string | null }) {
  const section = useSectionInView()
  const query = useDashboardRecentActivity(fy, { enabled: section.inView })
  const states = sectionStates(query, section.inView)
  const data = query.data

  const records = data?.records ?? []

  return (
    <View ref={section.ref} style={styles.card}>
      <View style={styles.header}>
        <View style={styles.headerTitle}>
          <History size={14} color={TEXT_SECONDARY} />
          <Text style={styles.headerText}>Recent Activity</Text>
        </View>
        <View style={styles.headerRight}>
          {states.refreshFailed ? (
            <Text
              accessibilityRole="button"
              accessibilityLabel="Update failed. Retry"
              onPress={() => void query.refetch()}
              style={styles.retry}
            >
              Update failed · Retry
            </Text>
          ) : null}
          <SectionRefreshing active={states.refreshing} />
          <Text style={styles.scopeLabel}>This FY</Text>
        </View>
      </View>

      {/* The permanent five-record region: loading placeholders, real
          records, fewer-record trailing space, the empty message and the
          error + Retry all render inside the SAME allocated region. */}
      {states.error ? (
        <View style={[styles.listRegion, styles.centered]}>
          <Text style={styles.errorText}>Couldn&apos;t load the recent activity.</Text>
          <Button title="Retry" variant="outline" onPress={() => void query.refetch()} />
        </View>
      ) : !data ? (
        <View style={styles.listRegion}>
          {Array.from({ length: MAX_ROWS }, (_, i) => (
            <ActivityRowSkeleton key={i} />
          ))}
        </View>
      ) : records.length === 0 ? (
        <View style={[styles.listRegion, styles.centered]}>
          <Text style={styles.emptyText}>No activity in this financial year yet.</Text>
        </View>
      ) : (
        <View style={styles.listRegion}>
          {records.slice(0, MAX_ROWS).map((record) => (
            <ActivityRow key={record.recordId} record={record} />
          ))}
          {/* Neutral unused space when fewer than five records exist — the
              card keeps its five-record allocation. */}
          {Array.from({ length: Math.max(0, MAX_ROWS - records.length) }, (_, i) => (
            <View key={`pad-${i}`} style={styles.rowSlot} />
          ))}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
  },
  headerText: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  scopeLabel: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  retry: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: DANGER,
  },
  listRegion: {
    minHeight: LIST_REGION_HEIGHT,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    marginTop: SPACE.xs,
  },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
  },
  rowSlot: {
    height: ROW_SLOT,
    borderTopWidth: 1,
    borderTopColor: withAlpha(BORDER, 0.5),
    alignItems: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  rowPressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.03),
  },
  skeletonRow: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  chipPlaceholder: {
    width: 44,
  },
  skeletonTextBlock: {
    flex: 1,
  },
  chip: {
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 4,
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.06),
  },
  chipCancelled: {
    backgroundColor: withAlpha(TEXT_DISABLED, 0.12),
  },
  chipText: {
    fontSize: 9,
    fontWeight: '700',
    textTransform: 'uppercase',
    color: TEXT_SECONDARY,
  },
  chipTextCancelled: {
    color: TEXT_DISABLED,
    textDecorationLine: 'line-through',
  },
  rowTextBlock: {
    flex: 1,
    gap: 2,
  },
  rowPrimary: {
    fontSize: FONT.caption,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  rowSecondary: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: 2,
  },
  rowMeta: {
    fontSize: 10,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  errorText: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  emptyText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
})
