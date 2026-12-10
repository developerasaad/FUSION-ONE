// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — OVERVIEW (the mobile tab surface; the web Overview page's
 * behavioral mirror).
 *
 * "How is my business doing?" — a restrained executive view: period flows
 * (sales, purchases, payments) beside current positions (receivables,
 * payables, stock value), one business trend, and the top products /
 * customers. All numbers come from the Go analytics overview endpoint — the
 * same truth the server's reports print; this surface renders, it never
 * computes financial figures.
 *
 * LOADING (§47 — the permanent-interface philosophy): the cards, titles and
 * plot areas are static UI and render immediately; only unresolved VALUES
 * skeletonize (KPI slots, the trend's series, the ranked lists). Empty ≠
 * loading: a confirmed-empty period states it; an unresolved value holds
 * its quiet placeholder. A failed request renders the shared error state
 * with its ONE Retry.
 *
 * HONEST SEAM: the web page's Attention card renders the canonical alerts
 * groups (useAlertsGroups) — the mobile Alerts workspace is still its
 * documented next-batch placeholder, so this tab states that seam plainly
 * instead of offering a fabricated feed.
 */
import { useEffect } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Bell,
  History,
  Landmark,
  Package,
  RefreshCcw,
  ShoppingCart,
  TrendingUp,
  Wallet,
} from 'lucide-react-native'

import { monthLabel } from '@fusion-one/core'
import { FONT, SPACE, TEXT_DISABLED, TEXT_SECONDARY } from '@/theme/tokens'
import { Skeleton } from '@/ui'
import { useAnalyticsOverview } from '../api'
import { EmptyPeriodNote, EMPTY_PERIOD_COPY, KpiCard, SectionCard, AnalyticsError } from '../components'
import { BarList, TrendChart, SERIES } from '../charts'
import { count, moneyCompact } from '../format'
import type { AnalyticsTabProps } from '../workspace'

export function OverviewTab({ request, onFyEcho, isPeriodEmpty }: AnalyticsTabProps) {
  const query = useAnalyticsOverview(request)
  const data = query.data

  // Push the active tab's resolved-FY echo up to the workspace so it can
  // label the screen + clamp the period resolver — without a prior
  // /api/financial-years discovery fetch.
  useEffect(() => {
    if (data?.fy) onFyEcho(data.fy)
  }, [data?.fy, onFyEcho])

  // The tab's loading contract: the shell is static; only the values wait
  // (the hook is always enabled; the backend resolves the FY).
  const datasetPending = query.isLoading

  if (query.isError) {
    return <AnalyticsError onRetry={() => void query.refetch()} />
  }

  const kpis = data?.kpis
  const trend = data?.trend ?? []
  const topProducts = data?.topProducts ?? []
  const topCustomers = data?.topCustomers ?? []

  return (
    <View style={styles.container}>
      {isPeriodEmpty ? <EmptyPeriodNote note={EMPTY_PERIOD_COPY} /> : null}

      {/* ── KPI grid — real cards from the first frame; only the value
              slots skeletonize while the dataset pends. */}
      <View style={styles.kpiGrid}>
        <KpiCard label="Sales" value={kpis?.sales ?? 0} loading={datasetPending} icon={TrendingUp} iconTone="indigo" caption="in period" />
        <KpiCard label="Purchases" value={kpis?.purchases ?? 0} loading={datasetPending} icon={ShoppingCart} iconTone="violet" caption="in period" />
        <KpiCard label="Payments In" value={kpis?.paymentsIn ?? 0} loading={datasetPending} icon={ArrowDownToLine} iconTone="success" caption="in period" />
        <KpiCard label="Payments Out" value={kpis?.paymentsOut ?? 0} loading={datasetPending} icon={ArrowUpFromLine} iconTone="danger" caption="in period" />
        <KpiCard
          label="Receivables"
          value={kpis?.receivables ?? 0}
          loading={datasetPending}
          icon={Wallet}
          iconTone="warning"
          caption="outstanding now"
          secondary={kpis?.invoiceCount ?? 0}
          secondaryLabel="Invoices"
          secondaryFormat="count"
        />
        <KpiCard label="Payables" value={kpis?.payables ?? 0} loading={datasetPending} icon={Landmark} iconTone="danger" caption="outstanding now" />
        <KpiCard label="Inventory Value" value={kpis?.inventoryValue ?? 0} loading={datasetPending} icon={Package} iconTone="violet" caption="stock at cost, now" />
        <KpiCard label="Trade-In Value" value={kpis?.tradeInValue ?? 0} loading={datasetPending} icon={RefreshCcw} iconTone="violet" caption="credits given in period" />
      </View>

      {/* ── Business trend — the permanent-frame chart keeps its exact
              geometry through pending and empty; only the bars, axis
              values and timeline are dynamic. */}
      <SectionCard title="Business Trend" icon={History} meta="Sales vs purchases by month">
        <TrendChart
          points={datasetPending ? null : trend.map((t) => monthLabel(t.month))}
          series={[
            {
              key: 'sales',
              label: 'Sales',
              color: SERIES.sales,
              values: datasetPending ? null : trend.map((t) => t.sales),
            },
            {
              key: 'purchases',
              label: 'Purchases',
              color: SERIES.purchases,
              values: datasetPending ? null : trend.map((t) => t.purchases),
            },
          ]}
          labelStride={2}
          emptyMessage="No sales or purchases in this period yet."
          accessibilityLabel="Monthly sales and purchases trend"
        />
      </SectionCard>

      {/* ── Top products / customers — the ranked lists (the web's two
              ranked surfaces, stacked on the narrow canvas). */}
      <SectionCard title="Top Products" meta="by revenue, in period">
        {datasetPending ? (
          <RankedSkeleton rows={4} />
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
          <RankedSkeleton rows={4} />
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

      {/* ── Attention — the canonical alerts system's next-batch seam. */}
      <SectionCard title="Attention" icon={Bell}>
        <View style={styles.seamCard}>
          <Text style={styles.seamTitle}>Nothing to show on this device yet.</Text>
          <Text style={styles.seamBody}>
            The attention feed — the same server-prepared alert groups the header bell counts — opens with the alerts
            workspace batch.
          </Text>
        </View>
      </SectionCard>
    </View>
  )
}

/** The geometry-matched skeleton block of a ranked list (4–5 rows). */
function RankedSkeleton({ rows }: { rows: number }) {
  return (
    <View style={styles.rankedSkeleton}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={styles.rankedSkeletonRow}>
          <Skeleton width={168} height={12} />
          <Skeleton width={64} height={12} />
          <Skeleton width="100%" height={6} />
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
  rankedSkeleton: {
    gap: SPACE.md,
  },
  rankedSkeletonRow: {
    gap: SPACE.xs,
  },
  seamCard: {
    alignItems: 'center',
    gap: SPACE.xs,
    paddingVertical: SPACE.md,
  },
  seamTitle: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  seamBody: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
    maxWidth: 300,
    lineHeight: 16,
  },
})
