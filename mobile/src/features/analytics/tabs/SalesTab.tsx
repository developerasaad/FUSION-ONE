// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — SALES (the mobile tab surface; the web Sales page's behavioral
 * mirror).
 *
 * "What am I selling and where is sales performance coming from?" — sales
 * KPIs, the monthly trend, the paid/partial/unpaid split, product and
 * customer leaders, the trade-in sub-section, and the business-readable
 * sales register (the SEPARATE paginated read — REARCH-3: bounded keyset
 * pages that load independently and never block the summary). Cancelled
 * invoices are excluded from every metric (annotated at the register footer
 * instead of silently vanishing). All numbers come from the Go analytics
 * sales endpoint.
 *
 * LOADING (§47): the shell (KPI cards, section cards, register chrome) is
 * static UI from the first frame; only unresolved VALUES skeletonize (KPI
 * slots, plot areas, register rows, the register header's counts).
 */
import { useEffect, useMemo } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { StyleSheet, Text, View } from 'react-native'
import {
  CheckCircle2,
  Clock,
  Crown,
  Divide,
  FileText,
  RefreshCcw,
  Smartphone,
  TrendingUp,
} from 'lucide-react-native'

import { monthLabel, type SalesRegisterItem } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Skeleton, StatusBadge, withAlpha } from '@/ui'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { useAnalyticsSales, useAnalyticsSalesRegister } from '../api'
import {
  AnalyticsError,
  EmptyPeriodNote,
  EMPTY_PERIOD_COPY,
  KpiCard,
  RegisterFootnote,
  RegisterHeading,
  SectionCard,
  ShowMoreTail,
  StatTile,
} from '../components'
import { DonutChart, TrendChart, SERIES, BarList } from '../charts'
import { count, money, moneyCompact } from '../format'
import type { AnalyticsTabProps } from '../workspace'

export function SalesTab({ request, onFyEcho, isPeriodEmpty }: AnalyticsTabProps) {
  const router = useRouter()
  const query = useAnalyticsSales(request)
  const data = query.data

  // The register is the separate paginated read: bounded keyset pages,
  // server-ordered (date desc, bill desc) — it loads independently and
  // never blocks the summary.
  const registerQuery = useAnalyticsSalesRegister(request)
  const register = useMemo(
    () => registerQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [registerQuery.data],
  )
  const pagination = useInfiniteListPagination(registerQuery)
  const registerPending = datasetLoading(query.isLoading, registerQuery.isLoading)

  // Push the active tab's resolved-FY echo up to the workspace (label +
  // period-resolver clamp, without a prior FY discovery fetch).
  useEffect(() => {
    if (data?.fy) onFyEcho(data.fy)
  }, [data?.fy, onFyEcho])

  const datasetPending = query.isLoading

  if (query.isError) {
    return <AnalyticsError onRetry={() => void query.refetch()} />
  }

  const metrics = data?.metrics
  const trend = data?.trend ?? []
  const states = data?.states ?? []
  const topProducts = data?.topProducts ?? []
  const topCustomers = data?.topCustomers ?? []
  const tradeIns = data?.tradeIns
  const composition = data?.composition
  const stateTotal = states.reduce((a, s) => a + s.value, 0)

  const registerMeta = datasetPending
    ? null
    : `${count(metrics?.invoiceCount ?? 0)} ${(metrics?.invoiceCount ?? 0) === 1 ? 'invoice' : 'invoices'} · ${money(metrics?.totalSales ?? 0)}`

  return (
    <View style={styles.container}>
      {isPeriodEmpty ? <EmptyPeriodNote note={EMPTY_PERIOD_COPY} /> : null}

      {/* ── KPIs */}
      <View style={styles.kpiGrid}>
        <KpiCard label="Total Sales" value={metrics?.totalSales ?? 0} loading={datasetPending} icon={TrendingUp} iconTone="indigo" caption="in period" />
        <KpiCard label="Invoice Count" value={metrics?.invoiceCount ?? 0} loading={datasetPending} valueFormat="count" icon={FileText} iconTone="indigo" caption="active invoices" />
        <KpiCard label="Average Invoice" value={metrics?.averageInvoiceValue ?? 0} loading={datasetPending} icon={Divide} iconTone="violet" caption="per invoice" />
        <KpiCard label="Paid Sales" value={metrics?.paidSales ?? 0} loading={datasetPending} icon={CheckCircle2} iconTone="success" caption="received on these invoices" />
        <KpiCard label="Outstanding" value={metrics?.outstandingSales ?? 0} loading={datasetPending} icon={Clock} iconTone="warning" caption="still due on these invoices" />
        <KpiCard label="Highest Sale" value={metrics?.highestSale ?? 0} loading={datasetPending} icon={Crown} iconTone="violet" caption="single invoice, in period" />
      </View>

      {/* ── Trend + payment-state split */}
      <SectionCard title="Sales Trend" icon={TrendingUp} meta="by month, in period">
        <TrendChart
          points={datasetPending ? null : trend.map((t) => monthLabel(t.month))}
          series={[
            {
              key: 'sales',
              label: 'Sales',
              color: SERIES.sales,
              values: datasetPending ? null : trend.map((t) => t.sales),
            },
          ]}
          labelStride={2}
          emptyMessage="No sales in this period yet."
          accessibilityLabel="Monthly sales trend"
        />
      </SectionCard>
      <SectionCard title="Payment State" meta="invoice value split, in period">
        {datasetPending ? (
          <Skeleton width="100%" height={140} />
        ) : (
          <DonutChart
            segments={[
              { label: 'Paid', value: states[0]?.value ?? 0, color: SERIES.paid },
              { label: 'Partially paid', value: states[1]?.value ?? 0, color: SERIES.partial },
              { label: 'Unpaid', value: states[2]?.value ?? 0, color: SERIES.unpaid },
            ]}
            centerLabel="Invoiced in period"
            centerValue={money(stateTotal)}
            accessibilityLabel="Payment state breakdown of sales in the period"
            emptyMessage="No invoices in this period."
          />
        )}
      </SectionCard>

      {/* ── Top products / customers */}
      <SectionCard title="Top Products" meta="by revenue, in period">
        {datasetPending ? (
          <Skeleton width="100%" height={200} />
        ) : (
          <BarList
            items={topProducts.map((p) => ({
              label: `${p.brand} ${p.model}`,
              sublabel: `${count(p.units)} ${p.units === 1 ? 'unit' : 'units'} sold`,
              value: p.revenue,
              valueLabel: moneyCompact(p.revenue),
            }))}
            accessibilityLabel="Top products by revenue"
            emptyMessage="No products sold in this period."
          />
        )}
      </SectionCard>
      <SectionCard title="Top Customers" meta="by revenue, in period">
        {datasetPending ? (
          <Skeleton width="100%" height={200} />
        ) : (
          <BarList
            items={topCustomers.map((c) => ({
              label: c.name,
              sublabel: `${count(c.invoiceCount)} ${c.invoiceCount === 1 ? 'invoice' : 'invoices'} · ${moneyCompact(c.due)} due`,
              value: c.revenue,
              valueLabel: moneyCompact(c.revenue),
            }))}
            accessibilityLabel="Top customers by revenue"
            emptyMessage="No customers with sales in this period."
          />
        )}
      </SectionCard>

      {/* ── Trade-in performance (the sales sub-section) */}
      <SectionCard title="Trade-In Performance" icon={RefreshCcw} meta="received via sales, in period">
        <View style={styles.tileGrid}>
          <StatTile label="Devices Received" value={count(tradeIns?.received ?? 0)} loading={datasetPending} caption="trade-ins in period" />
          <StatTile label="Trade-In Value" value={money(tradeIns?.value ?? 0)} loading={datasetPending} caption="credits given" />
          <StatTile label="Sold Since Receipt" value={count(tradeIns?.soldSinceReceipt ?? 0)} loading={datasetPending} valueTone="success" caption="of the devices received" />
          <StatTile label="Still In Stock" value={count(tradeIns?.stillInStock ?? 0)} loading={datasetPending} caption="of the devices received" />
          <StatTile label="Trade-In Stock Now" value={money(composition?.tradeInValue ?? 0)} loading={datasetPending} caption={`${count(composition?.tradeInUnits ?? 0)} units in stock (all acquisitions)`} />
        </View>
      </SectionCard>

      {/* ── Sales register */}
      <View style={styles.register}>
        <RegisterHeading
          icon={Smartphone}
          title="Sales Register"
          meta={registerMeta}
        />
        <View style={styles.registerCard}>
          {registerPending && register.length === 0 ? (
            <RegisterRowSkeleton rows={5} />
          ) : register.length === 0 ? (
            <Text style={styles.emptyText}>No invoices in this period. Record a sale to see it here.</Text>
          ) : (
            <View style={styles.rows}>
              {register.map((row) => (
                <SalesRegisterRow
                  key={row.id}
                  row={row}
                  onPress={() => router.push(`/sales/${row.id}` as Href)}
                />
              ))}
            </View>
          )}
        </View>
        <ShowMoreTail pagination={pagination} hasRows={register.length > 0} />
        <RegisterFootnote
          note={`Cancelled invoices are excluded from analytics (${count(metrics?.cancelledCount ?? 0)} in this financial year).`}
          totals={`Total ${money(metrics?.totalSales ?? 0)} · Paid ${money(metrics?.paidSales ?? 0)} · Due ${money(metrics?.outstandingSales ?? 0)}`}
        />
      </View>
    </View>
  )
}

/** The register's combined loading contract (summary OR first page). */
function datasetLoading(summaryLoading: boolean, registerLoading: boolean): boolean {
  return summaryLoading || registerLoading
}

// ── One sales-register row ──────────────────────────────────────────────────

const STATE_TONES: Record<SalesRegisterItem['state'], 'ok' | 'warn' | 'bad'> = {
  paid: 'ok',
  partial: 'warn',
  unpaid: 'bad',
}

const STATE_LABELS: Record<SalesRegisterItem['state'], string> = {
  paid: 'Paid',
  partial: 'Partial',
  unpaid: 'Unpaid',
}

function SalesRegisterRow({ row, onPress }: { row: SalesRegisterItem; onPress: () => void }) {
  return (
    <View style={rowStyles.row}>
      <View style={rowStyles.rowMain}>
        <Text style={rowStyles.bill} numberOfLines={1}>
          {row.billNumber}
        </Text>
        <Text style={rowStyles.item} numberOfLines={1}>
          {row.itemName}
        </Text>
        <Text style={rowStyles.sub} numberOfLines={1}>
          {row.customer} · {count(row.items)} {row.items === 1 ? 'item' : 'items'} · {row.date}
        </Text>
      </View>
      <View style={rowStyles.rowRight}>
        <Text style={rowStyles.total}>{money(row.total)}</Text>
        <Text style={rowStyles.paid}>Paid {money(row.paid)}</Text>
        <Text style={[rowStyles.due, row.due > 0 ? rowStyles.dueActive : rowStyles.dueZero]}>
          Due {money(row.due)}
        </Text>
        <StatusBadge tone={STATE_TONES[row.state]}>{STATE_LABELS[row.state]}</StatusBadge>
      </View>
    </View>
  )
}

/** The geometry-matched skeleton rows of the register's first load. */
function RegisterRowSkeleton({ rows }: { rows: number }) {
  return (
    <View style={styles.rows}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={rowStyles.row}>
          <View style={rowStyles.rowMain}>
            <Skeleton width={110} height={12} />
            <Skeleton width={170} height={12} />
            <Skeleton width={130} height={10} />
          </View>
          <View style={rowStyles.rowRight}>
            <Skeleton width={72} height={14} />
            <Skeleton width={56} height={10} />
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
  tileGrid: {
    gap: SPACE.sm,
  },
  register: {
    gap: SPACE.sm,
  },
  registerCard: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    overflow: 'hidden',
  },
  rows: {
    gap: 0,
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
  bill: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  item: {
    fontSize: FONT.caption,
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
    color: SUCCESS,
    fontVariant: ['tabular-nums'],
  },
  due: {
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  dueActive: {
    color: DANGER,
    fontWeight: '700',
  },
  dueZero: {
    color: TEXT_DISABLED,
  },
})
