// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentOverviewCard — the mobile dashboard's ONE settlement card (the
 * mobile mirror of the web target's PaymentOverviewCard). A refined 180°
 * semicircular settlement arc (the settled portion in the soft violet
 * gradient over a pale lavender outstanding track — the native SVG
 * SettlementArc) with the authoritative amount-based percentage inside it,
 * the concise payable-total + period context under it, the balanced
 * received/paid and outstanding figures, and the readable invoice-state
 * counts. For sales the settled label is "Collected"; for purchases
 * "Settled". Each monetary value appears exactly ONCE (§7.3 — the paid
 * amount previously appeared both in the context line and as the
 * Received figure; the context line now states only the payable total and
 * the period basis it belongs to).
 *
 * PERMANENT STRUCTURE (§47): the header, the semicircle, the
 * monetary-context line, the two-figure row, the document-count region and
 * the contextual status slot are ALL permanently mounted. Every state
 * renders inside those regions, so the card's allocated geometry never
 * changes with its data state:
 *
 *   pending (deferred / first load) → neutral semicircle, percentage
 *       placeholder, amount/count placeholders (never zeros), the kind's
 *       settled label stays;
 *   empty (backend: no invoices / no purchase bills) → neutral track, "—"
 *       center with the contextual center label, authoritative zeros (the
 *       response establishes them), never 0%;
 *   no payment required → neutral track, "—", the existing label, the
 *       actual backend amounts and classifications;
 *   populated → the actual backend percentage, amounts, counts;
 *   unavailable → neutral track, "—" center, the truthful historical
 *       unavailability notice;
 *   inconsistent → the recorded amounts + the integrity warning;
 *   error (no data) → placeholders + the local error and Retry in the
 *       status slot; the semicircle and every region stay allocated;
 *   refresh failed (cached data) → cached values stay presented, the
 *       status slot states the update failed with its own Retry.
 */
import { useState } from 'react'
import { CreditCard } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'

import type { DashboardPaymentOverview, DashboardPeriod, PaymentOverviewKind } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { MoneyText } from '@/ui/MoneyText'
import { SegmentedTabs } from '@/ui/SegmentedTabs'
import { withAlpha } from '@/ui/color'
import { useSectionInView } from './use-section-in-view'
import {
  SectionErrorInline,
  SectionRefreshing,
  SectionRefreshFailed,
  SectionStatusSlot,
  sectionStates,
} from './SectionState'
import { useDashboardPaymentOverview } from './api'
import { SettlementArc } from './charts'

const KIND_TABS = [
  { value: 'sales' as const, label: 'Sales' },
  { value: 'purchases' as const, label: 'Purchases' },
]

/** The percentage shown in the arc center: the backend's authoritative
 *  value (2-decimal), trailing zeros trimmed; "—" when none exists (a zero
 *  denominator never fabricates a percentage). */
function centerPercentage(pct: number | null): string {
  if (pct === null) return '—'
  return `${Number(pct.toFixed(2))}%`
}

/** The contextual confirmed-empty center label — naming what the period
 *  has none of, never implying an unpaid or a settled business. */
function emptyCenterLabel(kind: PaymentOverviewKind): string {
  return kind === 'sales' ? 'No invoices' : 'No purchase bills'
}

/** One balanced invoice-state count block. null = explicitly unavailable
 *  (never a fabricated zero); 0 renders as an authoritative zero. */
function CountBlock({ label, value }: { label: string; value: number | null }) {
  return (
    <View style={styles.countBlock}>
      <Text style={styles.countLabel}>{label}</Text>
      {value === null ? (
        <Text style={styles.countUnavailable}>—</Text>
      ) : (
        <Text style={styles.countValue}>{value}</Text>
      )}
    </View>
  )
}

export function PaymentOverviewCard({
  fy,
  period,
  periodLabel,
}: {
  fy: string | null
  period: DashboardPeriod
  /** The unobtrusive period basis label ("This Month" / "Financial Year"). */
  periodLabel: string
}) {
  const [kind, setKind] = useState<PaymentOverviewKind>('sales')
  const section = useSectionInView()
  const query = useDashboardPaymentOverview(fy, period, kind, { enabled: section.inView })
  const states = sectionStates(query, section.inView)
  const data: DashboardPaymentOverview | undefined = query.data

  const isSales = kind === 'sales'
  // For sales the settled label is "Collected"; for purchases "Settled".
  const settledLabel = isSales ? 'Collected' : 'Settled'
  // The left monetary figure: money received (sales) / paid out (purchases).
  const receivedLabel = isSales ? 'Received' : 'Paid'

  // The arc fraction: ONLY the backend's percentage, mapped to geometry —
  // this target never computes the financial ratio. Empty periods,
  // no-payment-required periods and unavailable periods render the neutral
  // track (implying neither 0% nor 100%).
  const fraction =
    data == null ||
    data.state === 'empty' ||
    data.state === 'no_payment_required' ||
    data.paidPercentage === null
      ? null
      : data.paidPercentage / 100

  // The center label is a dynamic element INSIDE the permanent arc region.
  const centerLabel = !data
    ? settledLabel
    : data.state === 'empty'
      ? emptyCenterLabel(kind)
      : data.state === 'no_payment_required'
        ? 'No payment required'
        : data.state === 'unavailable'
          ? 'Unavailable'
          : settledLabel

  // A request failure keeps the regions; the counts stay explicitly
  // unavailable rather than adopting the backend's zero-value shape.
  const counts = data && data.state !== 'unavailable' ? data.invoiceCounts : null

  // The contextual notice precedence (one line family in the status slot).
  const notice = !data
    ? null
    : data.state === 'unavailable'
      ? 'Historical closing data unavailable — no closing record exists for this financial year.'
      : data.state === 'inconsistent'
        ? 'The recorded amounts do not reconcile — verify the underlying documents.'
        : data.basis === 'synthesized'
          ? 'Reconstructed closing basis'
          : data.invoiceCounts.zeroPayable > 0
            ? `incl. ${data.invoiceCounts.zeroPayable} no-payment-required`
            : null
  // The integrity warning keeps its established rose presentation.
  const noticeIsWarning = data?.state === 'inconsistent'

  // The status indication — present only when there is one (the quiet
  // states contribute no node at all; see SectionState's ownership note).
  const statusContent = states.error ? (
    <SectionErrorInline onRetry={() => void query.refetch()} message="Couldn't load the payment overview." />
  ) : states.refreshFailed ? (
    <SectionRefreshFailed onRetry={() => void query.refetch()} />
  ) : notice != null ? (
    <Text style={[styles.notice, noticeIsWarning && styles.noticeWarning]} accessibilityLabel={notice}>
      {notice}
    </Text>
  ) : states.refreshing ? (
    <SectionRefreshing active={states.refreshing} />
  ) : null

  const ariaDescription = !data
    ? 'loading'
    : data.state === 'empty'
      ? 'no invoices in this period'
      : data.state === 'no_payment_required'
        ? 'no payment required'
        : data.state === 'unavailable'
          ? 'historical closing data unavailable'
          : `${centerPercentage(data.paidPercentage)} ${settledLabel.toLowerCase()}`

  return (
    <View ref={section.ref} style={styles.card}>
      {/* Header: title left, the kind tabs right. */}
      <View style={styles.header}>
        <View style={styles.headerTitle}>
          <CreditCard size={14} color={TEXT_SECONDARY} />
          <Text style={styles.headerText}>Payment Overview</Text>
        </View>
        <SegmentedTabs
          tabs={KIND_TABS}
          value={kind}
          onChange={setKind}
          accessibilityLabel="Payment overview selection"
        />
      </View>

      {/* The permanent body: every region below stays allocated in every
          state; only the values inside them are dynamic. */}
      <View style={styles.body}>
        <SettlementArc
          fraction={fraction}
          centerValue={
            !data || data.state === 'no_payment_required' || data.paidPercentage === null
              ? '—'
              : centerPercentage(data.paidPercentage)
          }
          centerLabel={centerLabel}
          accessibilityLabel={`Settlement of ${periodLabel}: ${ariaDescription}`}
        />

        {/* The concise context line: the period's PAYABLE TOTAL on the
            selected period basis (§7.3 — paidAmount is stated once, as the
            Received/Paid figure below; the context never repeats it). */}
        <View style={styles.contextRow}>
          <Text style={styles.contextLead}>Payable</Text>
          {data?.totalPayable != null ? (
            <MoneyText value={data.totalPayable} size="sm" tone={data.totalPayable === 0 ? 'muted' : 'default'} />
          ) : (
            <Text style={styles.unavailableSm}>—</Text>
          )}
          <Text style={styles.contextPeriod}>{periodLabel}</Text>
        </View>

        {/* The two primary monetary figures in a balanced row. */}
        <View style={styles.figureRow}>
          <View style={styles.figureBlock}>
            <Text style={styles.figureLabel}>{receivedLabel}</Text>
            {data?.paidAmount != null ? (
              <MoneyText value={data.paidAmount} size="sm" />
            ) : (
              <Text style={styles.unavailableSm}>—</Text>
            )}
          </View>
          <View style={[styles.figureBlock, styles.figureBlockDivided]}>
            <Text style={styles.figureLabel}>Outstanding</Text>
            {data?.outstandingAmount != null ? (
              <MoneyText
                value={data.outstandingAmount}
                size="sm"
                tone={data.outstandingAmount === 0 ? 'muted' : 'default'}
              />
            ) : (
              <Text style={styles.unavailableSm}>—</Text>
            )}
          </View>
        </View>

        {/* The invoice-state counts — readable, balanced blocks. Includes
            partially paid documents that retain a positive balance, and
            the backend's zero-payable classification when present. */}
        <View style={styles.countsRegion}>
          <View style={styles.countsHeadRow}>
            <Text style={styles.countsHeadLabel}>Documents</Text>
            {counts ? (
              <Text style={styles.countsHeadTotal}>{counts.total} total</Text>
            ) : (
              <Text style={styles.unavailable}>—</Text>
            )}
          </View>
          <View style={styles.countsRow}>
            <CountBlock label="Paid" value={counts ? counts.paid : null} />
            <CountBlock label="Partial" value={counts ? counts.partial : null} />
            <CountBlock label="Unpaid" value={counts ? counts.unpaid : null} />
          </View>
        </View>

        {/* The contextual status region — rendered ONLY while a notice, an
            error or a refresh indication exists (a quiet card contributes no
            node and no reserved band; an indication that appears expands the
            card within its existing content flow). */}
        {statusContent != null ? <SectionStatusSlot>{statusContent}</SectionStatusSlot> : null}
      </View>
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
    gap: SPACE.md,
    flexWrap: 'wrap',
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
  body: {
    alignItems: 'center',
    gap: SPACE.md,
  },
  contextRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    gap: SPACE.sm,
    flexWrap: 'wrap',
  },
  contextLead: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  contextPeriod: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  figureRow: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  figureBlock: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  figureBlockDivided: {
    borderLeftWidth: 1,
    borderLeftColor: BORDER,
  },
  figureLabel: {
    fontSize: 10,
    fontWeight: '500',
    color: TEXT_DISABLED,
  },
  unavailableSm: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
  unavailable: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
  countsRegion: {
    alignSelf: 'stretch',
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
    gap: SPACE.sm,
  },
  countsHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  countsHeadLabel: {
    fontSize: 10,
    fontWeight: '500',
    color: TEXT_DISABLED,
  },
  countsHeadTotal: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  countsRow: {
    flexDirection: 'row',
    gap: SPACE.sm,
  },
  countBlock: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.sm,
    paddingVertical: 6,
    gap: 1,
  },
  countLabel: {
    fontSize: 10,
    fontWeight: '500',
    color: TEXT_DISABLED,
  },
  countValue: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  countUnavailable: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
  notice: {
    fontSize: 10,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
  noticeWarning: {
    color: DANGER,
  },
})
