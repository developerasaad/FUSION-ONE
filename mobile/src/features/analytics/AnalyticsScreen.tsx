// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AnalyticsScreen — the Analytics workspace of the mobile application (the
 * pushed route /analytics, reached from More → Analytics; the behavioral
 * reference is the web target's AnalyticsLayout + the five tab pages):
 * the five-tab workspace — Overview, Sales, Money, Inventory, Purchase —
 * over the core path builders with the SAME REQUEST IDENTITY the web
 * keeps (analyticsKeys/tab + the canonical AnalyticsRequest: backend-
 * resolved presets carry no client bounds; ONLY the custom preset's
 * user-selected from/to enter the identity).
 *
 * The workspace owns the ONE shared filter model (the period presets + the
 * custom range via the core period model) and the active tab's resolved-FY
 * echo (each tab pushes its own response echo up — the backend's
 * authoritative context, never a prior FY discovery fetch). The explicit
 * historical FY context (the Financial Year screen's Browse history)
 * rides the SAME request identity: `fy` is null in normal operation, a
 * closed-fy id while browsing history.
 *
 * FRESHNESS: the pull-to-refresh control invalidates the shared
 * ['analytics'] family (every tab surface refreshes together with the
 * centralized business-mutation family). No polling.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Download } from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import {
  ANALYTICS_KEY,
  PERIOD_PRESETS,
  analyticsRequest,
  isEmptyPeriod,
  periodLabel,
  reportInfo,
  resolvePeriod,
  todayStr,
  type AnalyticsPeriod,
  type AnalyticsRequest,
  type AnalyticsTab,
  type FYContext,
  type PeriodPreset,
} from '@fusion-one/core'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button, DateField, SegmentedTabs, isIsoDateShape } from '@/ui'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { SECTION_META, SECTION_REPORTS, type AnalyticsSection } from './workspace'
import { ExportSheet } from './ExportSheet'
import { OverviewTab } from './tabs/OverviewTab'
import { SalesTab } from './tabs/SalesTab'
import { MoneyTab } from './tabs/MoneyTab'
import { InventoryTab } from './tabs/InventoryTab'
import { PurchaseTab } from './tabs/PurchaseTab'

const SECTION_TABS: ReadonlyArray<{ value: AnalyticsTab; label: string }> = [
  { value: 'overview', label: 'Overview' },
  { value: 'sales', label: 'Sales' },
  { value: 'money', label: 'Money' },
  { value: 'inventory', label: 'Inventory' },
  { value: 'purchase', label: 'Purchase' },
]

export function AnalyticsScreen() {
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()

  // The explicit historical FY context — null in normal operation, a
  // closed-fy id while the user deliberately browses history (the same
  // request-identity fragment the web workspace carries in its URL).
  const { fy } = useHistoricalFY()

  // ── The workspace's shared filter state ────────────────────────────────
  const [tab, setTab] = useState<AnalyticsTab>('overview')
  const [preset, setPreset] = useState<PeriodPreset>('fy')
  // The custom pair: the DRAFT the date inputs edit, and the COMMITTED pair
  // the request identity carries (both sides complete + auto-ordered — the
  // web's rule; an inverted range is never useful).
  const [customDraft, setCustomDraft] = useState<{ from: string; to: string }>({ from: '', to: '' })
  const [customCommitted, setCustomCommitted] = useState<{ from: string; to: string }>({ from: '', to: '' })

  // The active tab's resolved-FY echo — pushed up by each tab from its own
  // response (the backend's authoritative context: the FY label + the
  // period resolver's FY bounds, without a prior FY discovery fetch).
  const [fyEcho, setFyEcho] = useState<FYContext | null>(null)
  const onFyEcho = useCallback((next: FYContext | null) => {
    setFyEcho(next)
  }, [])

  // A CHANGED FY context discards the previous tab's echo: the stale
  // year's label/bounds can never caption another year's figures (the
  // fresh response re-echoes its own FY). The reset fires only on an
  // actual fy transition — never on mount — and never triggers a request
  // by itself (the request identity is echo-independent).
  const prevFy = useRef<string | null>(fy)
  useEffect(() => {
    if (prevFy.current === fy) return
    prevFy.current = fy
    setFyEcho(null)
  }, [fy])

  // The resolved, FY-clamped period (presentation metadata — the backend
  // re-clamps authoritatively on every request).
  const period: AnalyticsPeriod = useMemo(
    () => resolvePeriod(preset, fyEcho, customCommitted, todayStr()),
    [preset, fyEcho, customCommitted],
  )

  // The CANONICAL request descriptor: built from the user's selection
  // intent, never from the FY-echo-dependent resolved bounds. Backend-
  // resolved presets (fy / month / quarter) carry no client dates at all;
  // custom carries the COMMITTED user-selected bounds. One descriptor feeds
  // every query key and request URL, so the echo's arrival cannot mint a
  // second cache identity for the same request.
  const request: AnalyticsRequest = useMemo(
    () =>
      analyticsRequest(fy, preset === 'custom' ? { preset, from: customCommitted.from, to: customCommitted.to } : { preset }),
    [fy, preset, customCommitted],
  )

  const isPeriodEmpty = isEmptyPeriod(period)

  // ── The period selection handlers ──────────────────────────────────────
  const choosePreset = useCallback(
    (next: PeriodPreset) => {
      if (next === 'custom') {
        // Switching to custom seeds the range with the CURRENTLY resolved
        // bounds (the web's {...period, preset: 'custom'} — the custom
        // selection never silently opens a different range).
        setCustomDraft({ from: period.from, to: period.to })
        setCustomCommitted({ from: period.from, to: period.to })
      }
      setPreset(next)
    },
    [period],
  )

  const editCustomDraft = useCallback(
    (side: 'from' | 'to', value: string) => {
      const next = { ...customDraft, [side]: value }
      setCustomDraft(next)
      // The COMMITTED pair — the request identity — updates only when both
      // sides are complete wire-shaped dates; an incomplete edit keeps the
      // previous identity (the input still shows the draft).
      if (isIsoDateShape(next.from) && isIsoDateShape(next.to)) {
        // Auto-order the pair — an inverted range is never useful.
        const [lo, hi] = next.from <= next.to ? [next.from, next.to] : [next.to, next.from]
        setCustomCommitted({ from: lo, to: hi })
      }
    },
    [customDraft],
  )

  // ── The export action + freshness ─────────────────────────────────────
  const [exportOpen, setExportOpen] = useState(false)

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: ANALYTICS_KEY })
    } finally {
      setRefreshing(false)
    }
  }

  const meta = SECTION_META[tab]
  // The FY label comes straight from the backend echo (no client-side
  // formatting) — a quiet placeholder until the first tab responds.
  const fyLabelText = fyEcho?.label ?? '—'
  // The resolved period caption (the web header's exact composition; the
  // separator drops while the period label is still empty — before the
  // first tab's echo clamps the resolver).
  const periodText = periodLabel(period)
  const contextCaption = periodText.length > 0 ? `${fyLabelText} · ${periodText}` : fyLabelText

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Analytics" fallbackHref="/more" />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
        }
      >
        <HistoricalFYBanner />

        {/* ── The active tab's identity + its Export action ──────────────── */}
        <View style={styles.headerRow}>
          <View style={styles.headerTextBlock}>
            <Text accessibilityRole="header" style={styles.tabTitle}>
              {meta.title}
            </Text>
            <Text style={styles.tabDescription}>{meta.description}</Text>
            <Text style={styles.contextCaption}>
              {fyLabelText} · {periodLabel(period)}
            </Text>
          </View>
          <View style={styles.headerAction}>
            <Button
              title="Export"
              variant="outline"
              icon={Download}
              onPress={() => setExportOpen(true)}
              accessibilityLabel={`Export ${reportInfo(SECTION_REPORTS[tab]).title}`}
            />
          </View>
        </View>

        {/* ── The five tabs (compact horizontal top navigation) ───────────── */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabsTrack}
          accessibilityLabel="Analytics sections"
        >
          <SegmentedTabs
            tabs={SECTION_TABS.map((s) => ({ value: s.value, label: s.label }))}
            value={tab}
            onChange={setTab}
            accessibilityLabel="Analytics sections"
          />
        </ScrollView>

        {/* ── The ONE shared filter bar ───────────────────────────────────── */}
        <View style={styles.filterBar}>
          <Text style={styles.filterLabel}>Period</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.presetsTrack}
          >
            <SegmentedTabs
              tabs={PERIOD_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
              value={preset}
              onChange={choosePreset}
              accessibilityLabel="Analytics period preset"
            />
          </ScrollView>
          {preset === 'custom' ? (
            <View style={styles.customRow}>
              <View style={styles.customCell}>
                <DateField
                  label="From"
                  value={customDraft.from}
                  onChangeText={(v) => editCustomDraft('from', v)}
                />
              </View>
              <View style={styles.customCell}>
                <DateField
                  label="To"
                  value={customDraft.to}
                  onChangeText={(v) => editCustomDraft('to', v)}
                />
              </View>
            </View>
          ) : null}
          <Text style={styles.resolvedRange}>
            {isPeriodEmpty
              ? 'No matching dates in this financial year'
              : period.from === period.to
                ? period.from
                : `${period.from} → ${period.to}`}
          </Text>
        </View>

        {/* ── The active tab ───────────────────────────────────────────── */}
        {tab === 'overview' ? (
          <OverviewTab request={request} onFyEcho={onFyEcho} isPeriodEmpty={isPeriodEmpty} />
        ) : tab === 'sales' ? (
          <SalesTab request={request} onFyEcho={onFyEcho} isPeriodEmpty={isPeriodEmpty} />
        ) : tab === 'money' ? (
          <MoneyTab request={request} onFyEcho={onFyEcho} isPeriodEmpty={isPeriodEmpty} />
        ) : tab === 'inventory' ? (
          <InventoryTab request={request} onFyEcho={onFyEcho} isPeriodEmpty={isPeriodEmpty} />
        ) : (
          <PurchaseTab request={request} onFyEcho={onFyEcho} isPeriodEmpty={isPeriodEmpty} />
        )}
      </ScrollView>

      {/* ── The ONE shared export sheet (the tab decides the report) ─────── */}
      <ExportSheet
        visible={exportOpen}
        onClose={() => setExportOpen(false)}
        section={tab as AnalyticsSection}
        fyEcho={fyEcho}
        fy={fy}
        period={period}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  content: {
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.md,
    gap: SPACE.lg,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
    flexWrap: 'wrap',
  },
  headerTextBlock: {
    flexShrink: 1,
    flex: 1,
    minWidth: 200,
    gap: SPACE.xs,
  },
  headerAction: {
    flexShrink: 0,
    paddingTop: SPACE.xs,
  },
  tabTitle: {
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  tabDescription: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 16,
  },
  contextCaption: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  tabsTrack: {
    alignSelf: 'flex-start',
  },
  filterBar: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
    gap: SPACE.md,
  },
  filterLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  presetsTrack: {
    alignSelf: 'flex-start',
  },
  customRow: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  customCell: {
    flex: 1,
    minWidth: 0,
  },
  resolvedRange: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
})
