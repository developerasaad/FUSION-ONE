// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * analytics/components.tsx — the Analytics workspace's shared presentation
 * pieces (the native mirror of the web target's KpiCard/SectionCard/
 * StatTile/AnalyticsCard family), composed from the design tokens only.
 *
 * LOADING CONTRACT (§47 — the permanent-interface philosophy): every card is
 * static UI (label, icon tile, frame) and always renders immediately; only
 * the VALUE waits for the dataset — the value slot renders a single quiet
 * skeleton bar in the loaded slot's exact geometry, captions stay real, and
 * secondary values show a muted em-dash until they resolve. Empty ≠ loading:
 * a resolved zero is a real figure, an unresolved figure is a placeholder,
 * and neither is ever fabricated.
 */
import type { ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'

import { formatMoney } from '@fusion-one/core'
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
  TEXT_DISABLED,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
  VIOLET,
  WARNING,
} from '@/theme/tokens'
import { Button, Skeleton, withAlpha } from '@/ui'
import { ListStatusTail } from '@/features/list/ListStatusTail'
import type { ListPagination } from '@/features/list/use-list-pagination'
import { money as formatMoneyText } from './format'

// ── KPI card — the workspace's metric tile ───────────────────────────────────

export type KpiValueFormat = 'money' | 'count' | 'days'

export interface KpiCardProps {
  label: string
  /** The value; money format renders via the shared formatter. */
  value: number
  icon: LucideIcon
  /** The icon tile's tint family (the web iconBg classes, token-derived). */
  iconTone?: 'indigo' | 'violet' | 'success' | 'danger' | 'warning'
  valueFormat?: KpiValueFormat
  caption?: string
  /** Secondary value row (money or a bare count — counts never carry ₹). */
  secondary?: number
  secondaryLabel?: string
  secondaryFormat?: 'money' | 'count'
  /** While true the value slot renders its quiet skeleton. */
  loading?: boolean
}

const ICON_TONES: Record<NonNullable<KpiCardProps['iconTone']>, { bg: string; fg: string }> = {
  indigo: { bg: withAlpha(INDIGO, 0.1), fg: INDIGO },
  violet: { bg: withAlpha(VIOLET, 0.1), fg: VIOLET },
  success: { bg: withAlpha(SUCCESS, 0.1), fg: SUCCESS },
  danger: { bg: withAlpha(DANGER, 0.1), fg: DANGER },
  warning: { bg: withAlpha(WARNING, 0.1), fg: WARNING },
}

/** The fixed height of the primary value slot (skeleton and value share it). */
const KPI_VALUE_SLOT = 30

export function KpiCard({
  label,
  value,
  icon: Icon,
  iconTone = 'indigo',
  valueFormat = 'money',
  caption,
  secondary,
  secondaryLabel,
  secondaryFormat = 'money',
  loading = false,
}: KpiCardProps) {
  const tone = ICON_TONES[iconTone]
  return (
    <View style={kpiStyles.card}>
      <View style={kpiStyles.cardHead}>
        <Text style={kpiStyles.cardLabel} numberOfLines={1}>
          {label}
        </Text>
        <View style={[kpiStyles.iconWrap, { backgroundColor: tone.bg }]}>
          <Icon size={12} color={tone.fg} />
        </View>
      </View>
      <View style={kpiStyles.valueSlot}>
        {loading ? (
          <Skeleton width={104} height={KPI_VALUE_SLOT - 8} />
        ) : valueFormat === 'money' ? (
          <Text
            style={[kpiStyles.value, value === 0 && kpiStyles.valueDim]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {formatMoneyText(value)}
          </Text>
        ) : (
          <Text style={kpiStyles.value} numberOfLines={1}>
            {valueFormat === 'days' ? `${value.toLocaleString('en-IN')}d` : value.toLocaleString('en-IN')}
          </Text>
        )}
      </View>
      {caption != null ? (
        <Text style={kpiStyles.caption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
      {(secondary !== undefined || loading) && secondaryLabel != null ? (
        <View style={kpiStyles.secondaryRow}>
          <Text style={kpiStyles.secondaryLabel} numberOfLines={1}>
            {secondaryLabel}
          </Text>
          {loading ? (
            <Text style={kpiStyles.secondaryPending} aria-label="Loading">
              —
            </Text>
          ) : secondaryFormat === 'count' ? (
            <Text style={kpiStyles.secondaryValue}>{(secondary ?? 0).toLocaleString('en-IN')}</Text>
          ) : (
            <Text style={[kpiStyles.secondaryValue, (secondary ?? 0) === 0 && kpiStyles.valueDim]}>
              {formatMoneyText(secondary ?? 0)}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  )
}

const kpiStyles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
    gap: SPACE.sm,
    minWidth: '48%',
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.sm,
  },
  cardLabel: {
    flexShrink: 1,
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_SECONDARY,
  },
  iconWrap: {
    width: 24,
    height: 24,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  valueSlot: {
    minHeight: KPI_VALUE_SLOT,
    justifyContent: 'center',
  },
  value: {
    fontSize: 20,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  valueDim: {
    opacity: 0.45,
  },
  caption: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  secondaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingTop: SPACE.sm,
  },
  secondaryLabel: {
    flexShrink: 1,
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  secondaryValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  secondaryPending: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
    opacity: 0.6,
  },
})

// ── Section card — titled card band ──────────────────────────────────────────

export interface SectionCardProps {
  title: string
  icon?: LucideIcon
  meta?: string
  children: ReactNode
}

export function SectionCard({ title, icon: Icon, meta, children }: SectionCardProps) {
  return (
    <View style={sectionStyles.card}>
      <View style={sectionStyles.head}>
        {Icon != null ? <Icon size={12} color={TEXT_DISABLED} /> : null}
        <Text style={sectionStyles.title} numberOfLines={1}>
          {title}
        </Text>
        {meta != null ? (
          <Text style={sectionStyles.meta} numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
      </View>
      <View style={sectionStyles.body}>{children}</View>
    </View>
  )
}

const sectionStyles = StyleSheet.create({
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    paddingHorizontal: SPACE.md,
    paddingTop: SPACE.md,
    paddingBottom: SPACE.sm,
    borderBottomWidth: 1,
    borderBottomColor: withAlpha(BORDER, 0.6),
  },
  title: {
    flexShrink: 1,
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_SECONDARY,
  },
  meta: {
    flexShrink: 0,
    marginLeft: 'auto',
    paddingLeft: SPACE.sm,
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  body: {
    padding: SPACE.md,
  },
})

// ── Stat tile — the compact stat line ─────────────────────────────────────────

export interface StatTileProps {
  label: string
  value: string
  caption?: string
  /** The web valueClassName tones the mobile set keeps: default / success. */
  valueTone?: 'default' | 'success'
  loading?: boolean
}

export function StatTile({ label, value, caption, valueTone = 'default', loading = false }: StatTileProps) {
  return (
    <View style={tileStyles.tile}>
      <Text style={tileStyles.label} numberOfLines={1}>
        {label}
      </Text>
      {loading ? (
        <Skeleton width={96} height={20} />
      ) : (
        <Text
          style={[tileStyles.value, valueTone === 'success' && tileStyles.valueSuccess]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {value}
        </Text>
      )}
      {caption != null ? (
        <Text style={tileStyles.caption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
    </View>
  )
}

const tileStyles = StyleSheet.create({
  tile: {
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm + 2,
    gap: SPACE.xs,
  },
  label: {
    fontSize: 10,
    fontWeight: '600',
    color: TEXT_DISABLED,
  },
  value: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  valueSuccess: {
    color: SUCCESS,
  },
  caption: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
})

// ── The shared analytics error state ─────────────────────────────────────────

export function AnalyticsError({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={errorStyles.card}>
      <View style={errorStyles.iconWrap}>
        <Text style={errorStyles.iconText}>!</Text>
      </View>
      <View style={errorStyles.textBlock}>
        <Text style={errorStyles.title}>Couldn&apos;t load analytics</Text>
        <Text style={errorStyles.body}>
          The business data for this financial year failed to load.
        </Text>
      </View>
      <Button title="Try again" variant="outline" onPress={onRetry} />
    </View>
  )
}

const errorStyles = StyleSheet.create({
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.xl,
    alignItems: 'center',
    gap: SPACE.md,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: withAlpha(DANGER, 0.08),
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconText: {
    color: DANGER,
    fontWeight: '700',
    fontSize: FONT.bodyLarge,
  },
  textBlock: {
    alignItems: 'center',
    gap: SPACE.xs,
  },
  title: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  body: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
})

// ── The empty-period note (the surfaces' shared amber explanation) ───────────

export function EmptyPeriodNote({ note }: { note: string }) {
  return (
    <View style={noteStyles.band} accessibilityRole="alert">
      <Text style={noteStyles.text}>{note}</Text>
    </View>
  )
}

export const EMPTY_PERIOD_COPY =
  'The selected period has no dates inside this financial year — switch the period or the financial year.'

const noteStyles = StyleSheet.create({
  band: {
    borderWidth: 1,
    borderColor: withAlpha(WARNING, 0.3),
    backgroundColor: withAlpha(WARNING, 0.08),
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm + 2,
  },
  text: {
    fontSize: FONT.caption,
    color: withAlpha(WARNING, 1),
    lineHeight: 16,
  },
})

// ── Register chrome — the shared register heading band ───────────────────────

export interface RegisterHeadingProps {
  icon: LucideIcon
  title: string
  /** The right-side count meta; renders the loading em-dash while pending. */
  meta?: string | null
}

export function RegisterHeading({ icon: Icon, title, meta }: RegisterHeadingProps) {
  return (
    <View style={registerStyles.band}>
      <Icon size={12} color={TEXT_DISABLED} />
      <Text style={registerStyles.title}>{title}</Text>
      {meta != null ? (
        <Text style={registerStyles.meta} numberOfLines={1}>
          {meta}
        </Text>
      ) : null}
    </View>
  )
}

const registerStyles = StyleSheet.create({
  band: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    paddingHorizontal: SPACE.xs,
  },
  title: {
    flexShrink: 1,
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_SECONDARY,
  },
  meta: {
    marginLeft: 'auto',
    paddingLeft: SPACE.md,
    fontSize: 10,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
})

// ── The registers' shared footer note + totals band ─────────────────────────

export function RegisterFootnote({ note, totals }: { note?: string; totals?: string }) {
  if (note == null && totals == null) return null
  return (
    <View style={footnoteStyles.band}>
      {note != null ? (
        <Text style={footnoteStyles.note} numberOfLines={3}>
          {note}
        </Text>
      ) : null}
      {totals != null ? (
        <Text style={footnoteStyles.totals} numberOfLines={2}>
          {totals}
        </Text>
      ) : null}
    </View>
  )
}

const footnoteStyles = StyleSheet.create({
  band: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    flexWrap: 'wrap',
    gap: SPACE.md,
    borderTopWidth: 1,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm + 2,
  },
  note: {
    flexShrink: 1,
    flex: 1,
    minWidth: 200,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  totals: {
    flexShrink: 0,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
})

/** The full-money footer formatter (the shared core formatter, ₹-prefixed). */
export const fullMoney = (n: number): string => `₹${formatMoney(n)}`

// ── The registers' Show-more tail ───────────────────────────────────────────

/**
 * The in-scroll register tail (the mobile composition of the web register's
 * "Show more" button): the analytics registers render as scroll-content
 * rows inside the workspace's ScrollView, so pagination advances through
 * the explicit button — the web's exact interaction — with the shared
 * list-status states for the in-flight page and a failed next-page fetch
 * (rows are always preserved; the cursor is never corrupted).
 */
export function ShowMoreTail({ pagination, hasRows }: { pagination: ListPagination; hasRows: boolean }) {
  if (!hasRows) return null
  if (pagination.loadFailed || pagination.isFetchingNext) {
    return <ListStatusTail pagination={pagination} hasRows />
  }
  if (pagination.exhausted) return null
  return (
    <Button
      title="Show more"
      variant="outline"
      onPress={pagination.loadMore}
      accessibilityHint="Loads the next page of the register"
    />
  )
}
