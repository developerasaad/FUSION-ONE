// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — PURCHASE (the mobile tab surface; the web Purchase page's
 * behavioral mirror).
 *
 * "Understand supplier purchases, purchase costs, and outstanding amounts."
 *
 *   - Three summary cards with the agreed financial semantics: Purchase
 *     Value (qualifying supplier bills DATED within the selected period),
 *     Paid (the current state of those included bills) and Outstanding —
 *     Purchase Value reconciles with Paid + Outstanding for the included
 *     bills.
 *
 *   - One compact purchase-value trend (monthly buckets for a full
 *     financial year, daily buckets for shorter periods) over the SAME
 *     qualifying-purchase rules — active, REAL supplier bills only.
 *
 *   - The Purchase Register: one row per qualifying bill — searchable,
 *     sortable and filterable by supplier and payment status, evaluated
 *     SERVER-SIDE (REARCH-3: the register is the separate paginated read
 *     with the interactive controls; the response carries the supplier
 *     facet list and the filtered working-set totals). Selecting a row
 *     opens the EXISTING purchase-detail workflow (/purchases/:id).
 *
 * LOADING (§47): the shell (summary cards, the trend card, the register
 * and its CONTROLS) is static UI from the first frame; only unresolved
 * VALUES skeletonize. The register controls never wait for the dataset —
 * they filter rows, and while it pends there is nothing to filter yet.
 */
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import { CheckCircle2, Clock, History, Package, Search, ShoppingCart } from 'lucide-react-native'

import { type PurchaseRegisterControls, type PurchaseRegisterItem } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { PickerField, Skeleton, StatusBadge, withAlpha } from '@/ui'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { useAnalyticsPurchase, useAnalyticsPurchaseRegister } from '../api'
import {
  AnalyticsError,
  EmptyPeriodNote,
  EMPTY_PERIOD_COPY,
  KpiCard,
  RegisterFootnote,
  RegisterHeading,
  SectionCard,
  ShowMoreTail,
} from '../components'
import { TrendChart, SERIES } from '../charts'
import { count, money } from '../format'
import type { AnalyticsTabProps } from '../workspace'

/** The search debounce cadence (the web register's 300ms). */
const SEARCH_DEBOUNCE_MS = 300

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'paid', label: 'Paid' },
  { value: 'partial', label: 'Partial' },
  { value: 'unpaid', label: 'Unpaid' },
] as const

const SORT_OPTIONS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'amount-high', label: 'Largest amount' },
  { value: 'amount-low', label: 'Smallest amount' },
  { value: 'balance-high', label: 'Largest balance' },
] as const

export function PurchaseTab({ request, onFyEcho, isPeriodEmpty }: AnalyticsTabProps) {
  const router = useRouter()
  const query = useAnalyticsPurchase(request)
  const data = query.data

  // Register controls (search / supplier / status / sort) — REAL inputs from
  // the first frame; they are static UI, never swapped for placeholders. The
  // working set is evaluated SERVER-SIDE; the response carries the supplier
  // facet list and the filtered working-set totals.
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS)
  const [supplierFilter, setSupplierFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('')
  const [sortKey, setSortKey] = useState<string>('newest')

  const controls: PurchaseRegisterControls = useMemo(
    () => ({
      search: debouncedSearch,
      supplier: supplierFilter,
      status: statusFilter === '' ? '' : (statusFilter as PurchaseRegisterControls['status']),
      sort: sortKey as PurchaseRegisterControls['sort'],
    }),
    [debouncedSearch, supplierFilter, statusFilter, sortKey],
  )

  // The separate paginated register read with the interactive controls.
  const registerQuery = useAnalyticsPurchaseRegister(request, controls)
  const register = useMemo(
    () => registerQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [registerQuery.data],
  )
  const pagination = useInfiniteListPagination(registerQuery)
  // The facets + working-set totals ride the FIRST page's response.
  const registerExtras = registerQuery.data?.pages[0]
  const suppliers = registerExtras?.facets.suppliers ?? []
  const workingTotals = registerExtras?.totals
  const filteredActive =
    debouncedSearch.trim() !== '' || supplierFilter !== '' || statusFilter !== ''

  // Push the active tab's resolved-FY echo up to the workspace.
  useEffect(() => {
    if (data?.fy) onFyEcho(data.fy)
  }, [data?.fy, onFyEcho])

  const datasetPending = query.isLoading
  const registerPending = datasetPending || registerQuery.isLoading

  if (query.isError) {
    return <AnalyticsError onRetry={() => void query.refetch()} />
  }

  const metrics = data?.metrics
  const trend = data?.trend ?? []
  const registerTotal = workingTotals?.total ?? 0
  const registerPaid = workingTotals?.paid ?? 0
  const registerBalance = workingTotals?.balance ?? 0

  return (
    <View style={styles.container}>
      {isPeriodEmpty ? <EmptyPeriodNote note={EMPTY_PERIOD_COPY} /> : null}

      {/* ── Summary cards */}
      <View style={styles.kpiGrid}>
        <KpiCard
          label="Purchase Value"
          value={metrics?.totalPurchases ?? 0}
          loading={datasetPending}
          icon={ShoppingCart}
          iconTone="violet"
          caption="supplier bills dated in period"
          secondary={metrics?.billCount ?? 0}
          secondaryLabel="bills"
          secondaryFormat="count"
        />
        <KpiCard label="Paid" value={metrics?.paidPurchases ?? 0} loading={datasetPending} icon={CheckCircle2} iconTone="success" caption="already paid on these bills" />
        <KpiCard label="Outstanding" value={metrics?.outstandingPurchases ?? 0} loading={datasetPending} icon={Clock} iconTone="warning" caption="still owed on these bills" />
      </View>

      {/* ── The ONE purchase trend (monthly for a full year, daily for less) */}
      <SectionCard
        title="Purchase Trend"
        icon={History}
        meta={trend.length > 12 ? 'by day, in period' : 'by month, in period'}
      >
        <TrendChart
          points={datasetPending ? null : trend.map((t) => t.label)}
          series={[
            {
              key: 'purchases',
              label: 'Purchases',
              color: SERIES.purchases,
              values: datasetPending ? null : trend.map((t) => t.value),
            },
          ]}
          // Display density only (never data loss): ~6 labels fit the
          // mobile plot width; the underlying buckets all remain.
          labelStride={Math.max(1, Math.ceil(trend.length / 6))}
          emptyMessage="No qualifying supplier purchases in this period."
          accessibilityLabel="Qualifying purchase value over time"
        />
      </SectionCard>

      {/* ── Purchase Register (the interactive working set) */}
      <View style={styles.register}>
        <RegisterHeading
          icon={Package}
          title="Purchase Register"
          meta={
            datasetPending
              ? null
              : `${count(workingTotals?.count ?? 0)} ${(workingTotals?.count ?? 0) === 1 ? 'bill' : 'bills'} · ${money(registerTotal)}`
          }
        />

        {/* The register's controls — real from the first frame (the
            working set evaluates server-side). */}
        <View style={styles.controlsCard}>
          <View style={styles.searchBox}>
            <Search size={16} color={TEXT_SECONDARY} />
            <TextInput
              accessibilityLabel="Search bill number, supplier or item"
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="Search bill no., supplier or item…"
              placeholderTextColor={TEXT_DISABLED}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              style={styles.searchInput}
            />
          </View>
          <View style={styles.pickerRow}>
            <View style={styles.pickerCell}>
              <PickerField
                label="Supplier"
                value={supplierFilter}
                options={[
                  { value: '', label: 'All suppliers' },
                  ...suppliers.map((s) => ({ value: s, label: s })),
                ]}
                onSelect={setSupplierFilter}
                placeholder="All suppliers"
                sheetTitle="Filter by supplier"
                loading={registerQuery.isLoading}
                emptyMessage="No suppliers in this period."
              />
            </View>
            <View style={styles.pickerCell}>
              <PickerField
                label="Status"
                value={statusFilter}
                options={STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                onSelect={(v) => setStatusFilter(v)}
                placeholder="All statuses"
                sheetTitle="Filter by payment status"
              />
            </View>
          </View>
          <PickerField
            label="Sort"
            value={sortKey}
            options={SORT_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            onSelect={(v) => setSortKey(v)}
            placeholder="Newest first"
            sheetTitle="Sort the register"
          />
          {registerQuery.isFetching && !registerQuery.isLoading ? (
            <Text style={styles.updating} role="status">
              Updating…
            </Text>
          ) : null}
        </View>

        <View style={styles.registerCard}>
          {registerPending && register.length === 0 ? (
            <RegisterRowSkeleton rows={5} />
          ) : register.length === 0 ? (
            <Text style={styles.emptyText}>
              {filteredActive
                ? 'No bills match the current search and filters.'
                : 'No qualifying supplier purchase bills in this period. Record a purchase to see it here.'}
            </Text>
          ) : (
            <View>
              {register.map((row) => (
                <PurchaseRegisterListRow
                  key={row.id}
                  row={row}
                  onPress={() => router.push(`/purchases/${row.id}` as Href)}
                />
              ))}
            </View>
          )}
        </View>
        <ShowMoreTail pagination={pagination} hasRows={register.length > 0} />
        <RegisterFootnote
          note={`Cancelled bills and internal trade-in acquisition and recovery bills are excluded (${count(metrics?.virtualBillCount ?? 0)} internal acquisition ${(metrics?.virtualBillCount ?? 0) === 1 ? 'record' : 'records'} in this period).`}
          totals={`Total ${money(registerTotal)} · Paid ${money(registerPaid)} · Balance ${money(registerBalance)}`}
        />
      </View>
    </View>
  )
}

// ── One purchase-register row ───────────────────────────────────────────────

const STATE_TONES: Record<PurchaseRegisterItem['state'], 'ok' | 'warn' | 'bad'> = {
  paid: 'ok',
  partial: 'warn',
  unpaid: 'bad',
}

const STATE_LABELS: Record<PurchaseRegisterItem['state'], string> = {
  paid: 'Paid',
  partial: 'Partial',
  unpaid: 'Unpaid',
}

function PurchaseRegisterListRow({ row, onPress }: { row: PurchaseRegisterItem; onPress: () => void }) {
  return (
    <View style={rowStyles.row}>
      <View style={rowStyles.rowMain}>
        <View style={rowStyles.identityRow}>
          <Text style={rowStyles.bill} numberOfLines={1}>
            {row.billNumber}
          </Text>
          <StatusBadge tone={STATE_TONES[row.state]}>{STATE_LABELS[row.state]}</StatusBadge>
        </View>
        <Text style={rowStyles.supplier} numberOfLines={1}>
          {row.supplier}
        </Text>
        <Text style={rowStyles.item} numberOfLines={2}>
          {row.itemName}
        </Text>
        <Text style={rowStyles.sub} numberOfLines={1}>
          {row.date}
        </Text>
      </View>
      <View style={rowStyles.rowRight}>
        <Text style={rowStyles.total}>{money(row.total)}</Text>
        <Text style={rowStyles.paid}>Paid {money(row.paid)}</Text>
        <Text style={[rowStyles.balance, row.balance > 0 ? rowStyles.balanceActive : rowStyles.balanceZero]}>
          Balance {money(row.balance)}
        </Text>
      </View>
    </View>
  )
}

/** The geometry-matched skeleton rows of the register's first load. */
function RegisterRowSkeleton({ rows }: { rows: number }) {
  return (
    <View>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={rowStyles.row}>
          <View style={rowStyles.rowMain}>
            <Skeleton width={110} height={12} />
            <Skeleton width={150} height={10} />
            <Skeleton width={180} height={10} />
          </View>
          <View style={rowStyles.rowRight}>
            <Skeleton width={64} height={12} />
            <Skeleton width={52} height={10} />
          </View>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    gap: SPACE.lg,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.md,
  },
  register: {
    gap: SPACE.sm,
  },
  controlsCard: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    minHeight: 44,
    paddingHorizontal: SPACE.md,
  },
  searchInput: {
    flex: 1,
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
    paddingVertical: SPACE.sm,
  },
  pickerRow: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  pickerCell: {
    flex: 1,
    minWidth: 0,
  },
  updating: {
    fontSize: 10,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
  registerCard: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    overflow: 'hidden',
  },
  emptyText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
    paddingVertical: SPACE.xl,
    paddingHorizontal: SPACE.md,
  },
})

const rowStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
  },
  rowMain: {
    flexShrink: 1,
    flex: 1,
    gap: 2,
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexShrink: 1,
  },
  bill: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  supplier: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_SECONDARY,
  },
  item: {
    fontSize: 10,
    color: TEXT_SECONDARY,
  },
  sub: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  total: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  paid: {
    fontSize: 10,
    color: withAlpha(TEXT_SECONDARY, 1),
    fontVariant: ['tabular-nums'],
  },
  balance: {
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  balanceActive: {
    color: DANGER,
    fontWeight: '700',
  },
  balanceZero: {
    color: TEXT_DISABLED,
  },
})
