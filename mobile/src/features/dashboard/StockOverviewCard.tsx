// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * StockOverviewCard — the mobile-retail stock position (the mobile mirror
 * of the web target's StockOverviewCard): total phones in stock, the
 * regular/trade-in composition (units + one proportional bar), cost value,
 * and — where evidence exists — the listed selling value and the potential
 * margin between them ("if sold at listed prices").
 *
 * PERMANENT STRUCTURE (§47): the header, all four valuation tiles (each
 * with a fixed-height value slot), the composition labels + bar region and
 * the contextual status slot stay mounted through deferred, loading, empty
 * and error states. Only the values inside the permanent slots are
 * dynamic: pending renders slot-matched placeholders, a failed request
 * renders the local Retry in the status slot with unavailable
 * placeholders, null figures render truthful em-dash values — never zeros
 * for unrecorded evidence, and never a replaced card body.
 *
 * WEB-DEVIATION (documented): the web card's "Manage inventory →" link is
 * unnecessary on mobile — the Inventory tab is the shell's own tab; the
 * card keeps the position data only.
 */
import { Smartphone } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'

import type { DashboardStockOverview } from '@fusion-one/core'
import { BORDER, CHART, DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Skeleton } from '@/ui/Skeleton'
import { useSectionInView } from './use-section-in-view'
import {
  SectionErrorInline,
  SectionRefreshing,
  SectionRefreshFailed,
  SectionStatusSlot,
  sectionStates,
} from './SectionState'
import { useDashboardStock } from './api'

/** One valuation tile. The value slot has ONE fixed height shared by the
 *  pending skeleton, the explicit unavailable text and the loaded
 *  figure — the tile's geometry never changes with its state. */
function ValueTile({
  label,
  value,
  caption,
  valueTone,
  pending,
}: {
  label: string
  value: string | null
  caption: string
  valueTone: string
  pending: boolean
}) {
  return (
    <View style={styles.tile}>
      <Text style={styles.tileLabel}>{label}</Text>
      <View style={styles.tileValueSlot}>
        {pending ? (
          <Skeleton width={80} height={20} />
        ) : value === null ? (
          <Text style={styles.tileUnavailable}>—</Text>
        ) : (
          <Text style={[styles.tileValue, { color: valueTone }]} numberOfLines={1}>
            {value} <Text style={styles.tileUnit}>Rs.</Text>
          </Text>
        )}
      </View>
      <Text style={styles.tileCaption} numberOfLines={2}>
        {caption}
      </Text>
    </View>
  )
}

/** Whole-number money for the stock tiles (the web's fmtMoney). */
function fmtMoney(value: number): string {
  return value.toLocaleString('en-IN', { maximumFractionDigits: 0 })
}

export function StockOverviewCard({ fy }: { fy: string | null }) {
  const section = useSectionInView()
  const query = useDashboardStock(fy, { enabled: section.inView })
  const states = sectionStates(query, section.inView)
  const data: DashboardStockOverview | undefined = query.data
  const pending = !data && !states.error

  const regularShare = data?.regularShare ?? null
  const tradeInShare = data?.tradeInShare ?? null
  const compositionKnown =
    regularShare !== null && tradeInShare !== null && (data?.totalUnits ?? 0) > 0

  const marginTone =
    (data?.potentialMargin ?? 0) > 0
      ? SUCCESS
      : (data?.potentialMargin ?? 0) < 0
        ? DANGER
        : TEXT_DISABLED

  // The status indication — present only when there is one (the quiet
  // states contribute no node at all; see SectionState's ownership note).
  const statusContent = states.error ? (
    <SectionErrorInline onRetry={() => void query.refetch()} message="Couldn't load the stock overview." />
  ) : states.refreshFailed ? (
    <SectionRefreshFailed onRetry={() => void query.refetch()} />
  ) : data?.basis === 'missing' ? (
    <Text style={styles.notice}>
      No closing record exists for this financial year — its stock position cannot be shown.
    </Text>
  ) : states.refreshing ? (
    <SectionRefreshing active={states.refreshing} />
  ) : null

  return (
    <View ref={section.ref} style={styles.card}>
      <View style={styles.header}>
        <View style={styles.headerTitle}>
          <Smartphone size={14} color={TEXT_SECONDARY} />
          <Text style={styles.headerText}>Stock Overview</Text>
        </View>
      </View>

      {/* The permanent valuation grid — identical structure in every
          state; only the value slots' contents are dynamic. */}
      <View style={styles.grid}>
        <View style={styles.tile}>
          <Text style={styles.tileLabel}>In Stock</Text>
          <View style={styles.tileValueSlot}>
            {pending ? (
              <Skeleton width={64} height={20} />
            ) : data?.totalUnits == null ? (
              <Text style={styles.tileUnavailable}>—</Text>
            ) : (
              <Text style={styles.tileValue}>
                {data.totalUnits.toLocaleString('en-IN')}
              </Text>
            )}
          </View>
          <Text style={styles.tileCaption}>phones</Text>
        </View>
        <ValueTile
          label="Cost Value"
          value={data?.costValue != null ? fmtMoney(data.costValue) : null}
          caption={data ? (data.basis === 'current' ? 'at purchase price' : 'recorded closing value') : 'at purchase price'}
          valueTone={TEXT_PRIMARY}
          pending={pending}
        />
        <ValueTile
          label="Selling Value"
          value={data?.sellingValue != null ? fmtMoney(data.sellingValue) : null}
          caption="at listed prices"
          valueTone={TEXT_PRIMARY}
          pending={pending}
        />
        <ValueTile
          label="Potential Margin"
          value={data?.potentialMargin != null ? fmtMoney(data.potentialMargin) : null}
          caption="if sold at listed prices"
          valueTone={marginTone}
          pending={pending}
        />
      </View>

      {/* The one stock-composition bar — regular vs trade-in units. The
          labels and the track stay allocated in every state; unrecorded
          source figures render unavailable placeholders (never zeros), and
          a zero stock renders the authoritative zeros without inventing a
          composition ratio for a zero denominator. */}
      <View style={styles.composition}>
        <View style={styles.compositionLabels}>
          <Text style={styles.compositionLabel}>
            Regular {pending || data?.regularUnits == null ? '—' : String(data.regularUnits)}
            {compositionKnown ? ` · ${regularShare?.toFixed(0)}%` : ''}
          </Text>
          <Text style={styles.compositionLabel}>
            Trade-in {pending || data?.tradeInUnits == null ? '—' : String(data.tradeInUnits)}
            {compositionKnown ? ` · ${tradeInShare?.toFixed(0)}%` : ''}
          </Text>
        </View>
        <View style={styles.compositionTrack}>
          {compositionKnown ? (
            <>
              <View style={[styles.compositionFill, { width: `${regularShare}%`, backgroundColor: INDIGO }]} />
              <View style={[styles.compositionFill, { width: `${tradeInShare}%`, backgroundColor: CHART.tradeIn }]} />
            </>
          ) : null}
        </View>
      </View>

      {/* The contextual status region — rendered ONLY while an error, a
          failed refresh, a closing-data disclosure or a refresh indication
          exists (a quiet card contributes no node and no reserved band). */}
      {statusContent != null ? <SectionStatusSlot>{statusContent}</SectionStatusSlot> : null}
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
    gap: SPACE.md,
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
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.sm,
  },
  tile: {
    width: '48.5%',
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm + 2,
    flexGrow: 1,
  },
  tileLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: TEXT_DISABLED,
    textTransform: 'uppercase',
    marginBottom: SPACE.xs,
  },
  tileValueSlot: {
    minHeight: 24,
    justifyContent: 'center',
  },
  tileValue: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  tileUnit: {
    fontSize: FONT.caption,
    fontWeight: '400',
    color: TEXT_SECONDARY,
  },
  tileUnavailable: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
  tileCaption: {
    fontSize: 10,
    color: TEXT_DISABLED,
    marginTop: 2,
  },
  composition: {
    gap: SPACE.xs,
  },
  compositionLabels: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  compositionLabel: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  compositionTrack: {
    flexDirection: 'row',
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
    backgroundColor: SURFACE_BACKGROUND,
  },
  compositionFill: {
    height: '100%',
  },
  notice: {
    fontSize: 10,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
})
