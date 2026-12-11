// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SummaryCards — the four headline metric cards of the mobile dashboard's
 * Summary section (the mobile mirror of the web target's SummaryCards):
 * Sales and Purchases (the selected period's total with today's-amount
 * row in current contexts) and the Receivables / Payables outstanding
 * positions. All figures are backend-authoritative (rendered with
 * MoneyText); captions state the position basis.
 *
 * The period's device counts are NO LONGER presented here (§7.1 — the
 * redundant phone-count rows removed: the registers and the analytics
 * workspace own device counts; the dashboard card keeps the monetary
 * activity that a glance actually needs). The "Today" row — today's
 * monetary activity on the authoritative business date — stays (current-FY
 * contexts only; historical browsing omits it entirely).
 *
 * PERMANENT STRUCTURE (§47 — static interface, dynamic data): the 2×2 card
 * grid and every card region (heading, icon, primary amount slot, caption,
 * secondary rows) stay mounted through deferred, loading, refreshing,
 * empty, historical-unavailable AND first-request-error states — a failed
 * summary request renders ONE shared error indication with a single Retry
 * beside the intact grid. Only the values inside the permanent slots are
 * dynamic; every placeholder matches the loaded slot's exact geometry
 * (the reserved amount slot is a fixed-height line, the today row is a
 * fixed-height row) — never a fabricated zero before the response.
 *
 * The outstanding positions are period-INDEPENDENT, so an activity-period
 * switch inside the same financial year keeps the last authoritative
 * position figures visible instead of flashing placeholders (the same
 * retention contract as the web card). The retention identity is the
 * ACTUAL financial-year context — the explicit historical FY id, or the
 * open year in normal operation — so one financial-year context's
 * retained positions can never leak into a different year's presentation.
 */
import { useEffect, useRef } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { ArrowDownToLine, ArrowUpFromLine, ShoppingCart, TrendingUp } from 'lucide-react-native'
import type { LucideIcon } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'

import type { DashboardPosition, DashboardSummary } from '@fusion-one/core'
import { DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_CARD, BORDER, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, VIOLET } from '@/theme/tokens'
import { MoneyText } from '@/ui/MoneyText'
import { Skeleton } from '@/ui/Skeleton'
import { Button } from '@/ui/Button'
import { withAlpha } from '@/ui/color'

/** The fixed height of the primary amount slot (the loaded MoneyText(lg)
 *  baseline box — skeleton, unavailable dash and amount share it). */
const PRIMARY_SLOT = 30

/** The position fallback while the summary is still pending (the caption
 *  stays truthful — no fabricated figures). */
function pendingPosition(): DashboardPosition {
  return { amount: null, documents: null, basis: 'current' }
}

/** The position-basis caption of the Receivables / Payables cards — the
 *  CONCISE cross-financial-year context (§9.1: the verbose repeated
 *  explanation became "All FYs"), with the explicit closing-position
 *  distinctions preserved for historical browsing. */
function positionCaption(position: DashboardPosition): string | null {
  switch (position.basis) {
    case 'current':
      return null
    case 'closing':
      return 'Closing position'
    case 'synthesized':
      return 'Reconstructed closing position'
    default:
      return 'Closing record unavailable'
  }
}

interface MetricCardProps {
  label: string
  icon: LucideIcon
  iconBg: string
  iconColor: string
  primary: number | null
  /** The concise context caption (the position cards keep one; the
   *  activity cards omit it — the global period selector already
   *  establishes their period, §9.1). */
  caption?: string | null
  /** True while no authoritative data exists yet (pending placeholders). */
  pending: boolean
  /** The secondary region renders only when the mode carries a row
   *  (historical activity cards have no today row). */
  secondary: React.ReactNode | null
}

function MetricCard({ label, icon: Icon, iconBg, iconColor, primary, caption, pending, secondary }: MetricCardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardLabel}>{label}</Text>
        <View style={[styles.iconWrap, { backgroundColor: iconBg }]}>
          <Icon size={12} color={iconColor} />
        </View>
      </View>
      {/* The primary amount slot: skeleton while pending, an explicit
          placeholder when the figure is unavailable (never a zero
          substitution), the authoritative amount once resolved. */}
      <View style={styles.primarySlot}>
        {pending ? (
          <Skeleton width={96} height={PRIMARY_SLOT - 6} />
        ) : primary === null ? (
          <Text style={styles.unavailablePrimary}>—</Text>
        ) : (
          <MoneyText value={primary} size="lg" />
        )}
      </View>
      {caption != null ? (
        <Text style={styles.caption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
      {/* The secondary region renders only when the mode carries a row
          (historical activity cards have no today row — the region is
          omitted, never an empty bordered box). */}
      {secondary != null ? <View style={styles.secondary}>{secondary}</View> : null}
    </View>
  )
}

/**
 * The activity cards' secondary row: today's monetary activity on the
 * authoritative business date (§7.1: the period's device-count rows were
 * removed as redundant presentation; the registers and analytics own
 * device counts). Today's activity renders ONLY in current-FY contexts —
 * it does not apply while browsing a historical year, so the whole row
 * (and its region) is omitted there. The row structure stays allocated in
 * every other state: pending renders the slot skeleton, a failed request
 * renders the explicit unavailable placeholder, loaded renders the value.
 */
function ActivitySecondary({
  today,
  pending,
  failed,
  showToday,
}: {
  today: number | null
  pending: boolean
  /** First request failed: the row stays allocated with the unavailable
   *  placeholder (never a fabricated zero). */
  failed: boolean
  /** False in a historical-FY context — today's activity does not
   *  apply there, so the row is omitted entirely (§9.1). */
  showToday: boolean
}) {
  if (!showToday) return null
  const unresolved = pending || failed
  return (
    <View style={styles.secondaryRows}>
      <View style={styles.secondaryRow}>
        <Text style={[styles.secondaryLabel, unresolved && styles.secondaryLabelMuted]}>Today</Text>
        {pending ? (
          <Skeleton width={64} height={16} />
        ) : today === null ? (
          <Text style={styles.unavailable}>—</Text>
        ) : (
          <MoneyText value={today} size="sm" tone="muted" />
        )}
      </View>
    </View>
  )
}

/** The outstanding-document count row of the position cards. The count
 *  includes partially paid documents that retain a positive outstanding
 *  balance — the explanation lives in the row's ACCESSIBLE CONTEXTUAL HELP
 * (§9.1: moved out of the visual noise), not a printed footnote. */
function PositionDocuments({
  label,
  position,
  pending,
}: {
  label: string
  position: DashboardPosition
  pending: boolean
}) {
  return (
    <View style={styles.secondaryRows}>
      <View
        style={styles.secondaryRow}
        accessibilityLabel={`${label}: ${position.documents ?? 'unavailable'}${
          position.basis === 'missing' ? ' — closing record unavailable' : ''
        }`}
        accessibilityHint="Counts documents with a remaining outstanding balance, including partially paid ones"
      >
        <Text style={styles.secondaryLabel}>{label}</Text>
        {pending ? (
          <Skeleton width={32} height={16} />
        ) : (
          <Text style={styles.secondaryValue}>
            {position.documents ?? '—'}
            {position.basis === 'missing' ? ' — unavailable' : ''}
          </Text>
        )}
      </View>
    </View>
  )
}

/** The last authoritative positions of one financial-year context — the
 *  positions are period-independent, so they stay visible while the
 *  ACTIVITY figures reload for a newly selected period. */
interface RetainedPositions {
  receivables: DashboardPosition
  payables: DashboardPosition
}

export function SummaryCards({
  query,
  historical = false,
  fyId = null,
}: {
  query: UseQueryResult<DashboardSummary>
  /** True while the user deliberately browses a historical financial
   *  year — today's activity does not apply there (§9.1). */
  historical?: boolean
  /** The ACTUAL financial-year context identity — the explicit historical
   *  FY id, or null for the open year. The position-retention key derives
   *  from it, so retained positions are always scoped to the same FY
   *  context (an open-year presentation never inherits a closed year's
   *  positions, and one closed year never inherits another's). */
  fyId?: string | null
}) {
  const summary = query.data
  const pending = !summary && !query.isError
  const failed = query.isError && !summary

  // The retention identity: the ACTUAL FY context (the explicit
  // historical id while browsing history; the open year otherwise). A
  // different FY context never inherits another year's positions.
  const retentionKey = fyId ?? 'open'
  const positionsRef = useRef<Map<string, RetainedPositions>>(new Map())
  useEffect(() => {
    if (summary) {
      positionsRef.current.set(retentionKey, {
        receivables: summary.receivables,
        payables: summary.payables,
      })
    }
  }, [summary, retentionKey])
  const retained = summary ? null : positionsRef.current.get(retentionKey) ?? null

  const receivables = summary?.receivables ?? retained?.receivables ?? pendingPosition()
  const payables = summary?.payables ?? retained?.payables ?? pendingPosition()
  // The activity cards (Sales / Purchases) are period-SCOPED: their values
  // are never retained across a period switch.
  const activityPending = pending
  // The position cards only pend when no authoritative figure exists for
  // this FY context at all.
  const positionPending = pending && !retained

  return (
    <View style={styles.container}>
      {/* The ONE shared summary error indication: the four cards share one
          request, so ONE Retry — the grid itself stays fully mounted. */}
      {failed ? (
        <View style={styles.errorBand} accessibilityRole="alert">
          <Text style={styles.errorText}>
            Couldn&apos;t load the summary. Check your connection and try again.
          </Text>
          <Button title="Retry" variant="outline" onPress={() => void query.refetch()} />
        </View>
      ) : null}
      <View style={styles.rowPair}>
        <MetricCard
          label="Sales"
          icon={TrendingUp}
          iconBg={withAlpha(INDIGO, 0.1)}
          iconColor={INDIGO}
          primary={summary?.sales.total ?? null}
          pending={activityPending}
          secondary={
            <ActivitySecondary
              today={summary?.sales.today ?? null}
              pending={activityPending}
              failed={failed}
              showToday={!historical}
            />
          }
        />
        <MetricCard
          label="Purchases"
          icon={ShoppingCart}
          iconBg={withAlpha(VIOLET, 0.1)}
          iconColor={VIOLET}
          primary={summary?.purchases.total ?? null}
          pending={activityPending}
          secondary={
            <ActivitySecondary
              today={summary?.purchases.today ?? null}
              pending={activityPending}
              failed={failed}
              showToday={!historical}
            />
          }
        />
      </View>
      <View style={styles.rowPair}>
        <MetricCard
          label="Receivables"
          icon={ArrowDownToLine}
          iconBg={withAlpha(SUCCESS, 0.1)}
          iconColor={SUCCESS}
          primary={receivables.amount}
          caption={positionCaption(receivables)}
          pending={positionPending}
          secondary={<PositionDocuments label="Invoices" position={receivables} pending={positionPending} />}
        />
        <MetricCard
          label="Payables"
          icon={ArrowUpFromLine}
          iconBg={withAlpha(DANGER, 0.1)}
          iconColor={DANGER}
          primary={payables.amount}
          caption={positionCaption(payables)}
          pending={positionPending}
          secondary={<PositionDocuments label="Bills" position={payables} pending={positionPending} />}
        />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    gap: SPACE.md,
  },
  errorBand: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.md,
    flexWrap: 'wrap',
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: withAlpha(DANGER, 0.2),
    backgroundColor: withAlpha(DANGER, 0.05),
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  errorText: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  rowPair: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  card: {
    flex: 1,
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.sm,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  iconWrap: {
    width: 24,
    height: 24,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primarySlot: {
    minHeight: PRIMARY_SLOT,
    justifyContent: 'center',
  },
  unavailablePrimary: {
    fontSize: FONT.heading + 2,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
  caption: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  secondary: {
    borderTopWidth: 1,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingTop: SPACE.sm,
  },
  secondaryRows: {
    gap: SPACE.sm,
  },
  secondaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 16,
  },
  secondaryLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  secondaryLabelMuted: {
    color: TEXT_DISABLED,
  },
  secondaryValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  unavailable: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
})
