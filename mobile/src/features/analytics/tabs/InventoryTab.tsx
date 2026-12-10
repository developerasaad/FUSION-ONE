// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — INVENTORY (the mobile tab surface; the web Inventory page's
 * behavioral mirror).
 *
 * "What stock do I have, what is it worth, and what is becoming a problem?"
 * — the CURRENT stock position: valuation at the authoritative cost
 * semantics, trade-in vs regular composition, brand distribution, ageing
 * from the original acquisition date, the 90+ day problem stock, plus what
 * was acquired during the selected period and the inventory register (the
 * SEPARATE paginated read — REARCH-3, server-ordered age desc / brand asc).
 * All numbers come from the Go analytics inventory endpoint.
 *
 * LOADING (§47): the shell is static UI from the first frame; only
 * unresolved VALUES skeletonize (KPI slots, plot areas, the brand rows,
 * the register rows).
 */
import { useEffect, useMemo } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import {
  AlertTriangle,
  ArrowDownToLine,
  CalendarClock,
  Layers,
  Package,
  RefreshCcw,
  Smartphone,
} from 'lucide-react-native'

import { type InventoryRegisterItem } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { Skeleton, StatusBadge, withAlpha } from '@/ui'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { useAnalyticsInventory, useAnalyticsInventoryRegister } from '../api'
import {
  AnalyticsError,
  KpiCard,
  RegisterHeading,
  SectionCard,
  ShowMoreTail,
  StatTile,
} from '../components'
import { AgeingBars, DonutChart, SERIES } from '../charts'
import { count, days, money } from '../format'
import type { AnalyticsTabProps } from '../workspace'

export function InventoryTab({ request, onFyEcho }: AnalyticsTabProps) {
  const query = useAnalyticsInventory(request)
  const data = query.data

  // The register is the separate paginated read — it loads independently
  // and never blocks the summary.
  const registerQuery = useAnalyticsInventoryRegister(request)
  const register = useMemo(
    () => registerQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [registerQuery.data],
  )
  const pagination = useInfiniteListPagination(registerQuery)
  const registerPending = query.isLoading || registerQuery.isLoading

  // Push the active tab's resolved-FY echo up to the workspace.
  useEffect(() => {
    if (data?.fy) onFyEcho(data.fy)
  }, [data?.fy, onFyEcho])

  const datasetPending = query.isLoading

  if (query.isError) {
    return <AnalyticsError onRetry={() => void query.refetch()} />
  }

  const valuation = data?.valuation
  const composition = data?.composition
  const ageing = data?.ageing
  const brands = data?.brands ?? []
  const acquiredInPeriod = data?.acquiredInPeriod ?? 0
  const acquiredCost = data?.acquiredCost ?? 0

  return (
    <View style={styles.container}>
      {/* ── KPIs (current stock position) */}
      <View style={styles.kpiGrid}>
        <KpiCard label="Total Stock Items" value={valuation?.units ?? 0} loading={datasetPending} valueFormat="count" icon={Smartphone} iconTone="indigo" caption="units in stock, now" />
        <KpiCard
          label="Inventory Value"
          value={valuation?.costValue ?? 0}
          loading={datasetPending}
          icon={Package}
          iconTone="violet"
          caption="at cost, now"
          secondary={valuation?.sellingValue ?? 0}
          secondaryLabel="At listed price"
        />
        <KpiCard label="Trade-In Stock" value={composition?.tradeInValue ?? 0} loading={datasetPending} icon={RefreshCcw} iconTone="violet" caption={`${count(composition?.tradeInUnits ?? 0)} units, now`} />
        <KpiCard label="90+ Day Stock" value={ageing?.aged90Plus.value ?? 0} loading={datasetPending} icon={AlertTriangle} iconTone="danger" caption={`${count(ageing?.aged90Plus.count ?? 0)} units aging, now`} />
        <KpiCard label="Average Stock Age" value={ageing?.averageAgeDays ?? 0} loading={datasetPending} valueFormat="days" icon={CalendarClock} iconTone="warning" caption={`oldest: ${days(ageing?.oldestAgeDays ?? 0)}`} />
      </View>

      {/* ── Composition + ageing */}
      <SectionCard title="Stock Composition" icon={Layers} meta="current stock at cost">
        {datasetPending ? (
          <Skeleton width="100%" height={140} />
        ) : (
          <DonutChart
            segments={[
              { label: 'Regular (purchased)', value: composition?.regularValue ?? 0, color: SERIES.regular },
              { label: 'Trade-in received', value: composition?.tradeInValue ?? 0, color: SERIES.tradeIn },
            ]}
            centerLabel="Total stock value"
            centerValue={money(valuation?.costValue ?? 0)}
            accessibilityLabel="Stock composition between regular and trade-in inventory"
            emptyMessage="No items in stock for this financial year."
          />
        )}
      </SectionCard>
      <SectionCard title="Stock Ageing" meta="current stock by acquisition age">
        {datasetPending ? (
          <Skeleton width="100%" height={180} />
        ) : (
          <AgeingBars
            buckets={(ageing?.buckets ?? []).map((b) => ({ label: b.label, count: b.count, amount: b.amount }))}
            color={SERIES.regular}
            accessibilityLabel="Inventory ageing buckets"
            emptyMessage="No items in stock for this financial year."
          />
        )}
      </SectionCard>

      {/* ── Brand distribution + acquisitions in period */}
      <SectionCard title="Brand Distribution" meta="current stock">
        {datasetPending ? (
          <View style={styles.methodSkeleton}>
            {Array.from({ length: 3 }, (_, i) => (
              <View key={i} style={styles.brandSkeletonRow}>
                <Skeleton width={110} height={12} />
                <Skeleton width={64} height={12} />
              </View>
            ))}
          </View>
        ) : brands.length === 0 ? (
          <Text style={styles.emptyText}>No items in stock for this financial year.</Text>
        ) : (
          <View style={styles.brandList}>
            <View style={[styles.brandRow, styles.brandHead]}>
              <Text style={styles.brandHeadLabel}>Brand</Text>
              <Text style={styles.brandHeadValue}>Units</Text>
              <Text style={styles.brandHeadValue}>Cost</Text>
              <Text style={styles.brandHeadValue}>Listed</Text>
            </View>
            {brands.map((b) => (
              <View key={b.brand} style={[styles.brandRow, styles.brandBodyRow]}>
                <Text style={styles.brandLabel} numberOfLines={1}>
                  {b.brand}
                </Text>
                <Text style={styles.brandValue}>{count(b.count)}</Text>
                <Text style={styles.brandValue}>{money(b.costValue)}</Text>
                <Text style={styles.brandValue}>{money(b.sellingValue)}</Text>
              </View>
            ))}
            <View style={[styles.brandRow, styles.brandFoot]}>
              <Text style={styles.brandFootLabel}>Total</Text>
              <Text style={[styles.brandValue, styles.brandFootValue]}>{count(valuation?.units ?? 0)}</Text>
              <Text style={[styles.brandValue, styles.brandFootValue]}>{money(valuation?.costValue ?? 0)}</Text>
              <Text style={[styles.brandValue, styles.brandFootValue]}>{money(valuation?.sellingValue ?? 0)}</Text>
            </View>
          </View>
        )}
      </SectionCard>
      <SectionCard title="Acquisitions" icon={ArrowDownToLine} meta="stock added in period">
        <View style={styles.tileGrid}>
          <StatTile label="Units Acquired" value={count(acquiredInPeriod)} loading={datasetPending} caption="new stock in the selected period" />
          <StatTile label="Acquisition Cost" value={money(acquiredCost)} loading={datasetPending} caption="purchase-price total of those units" />
          <StatTile
            label="Aging Trade-In Stock"
            value={money(ageing?.tradeInAged60Plus.value ?? 0)}
            loading={datasetPending}
            caption={`${count(ageing?.tradeInAged60Plus.count ?? 0)} trade-in units 60+ days unsold`}
          />
        </View>
      </SectionCard>

      {/* ── Inventory register */}
      <View style={styles.register}>
        <RegisterHeading
          icon={Smartphone}
          title="Inventory Register"
          meta={
            datasetPending
              ? null
              : `${count(valuation?.units ?? 0)} ${(valuation?.units ?? 0) === 1 ? 'unit' : 'units'} in stock · ${money(valuation?.costValue ?? 0)}`
          }
        />
        <View style={styles.registerCard}>
          {registerPending && register.length === 0 ? (
            <RegisterRowSkeleton rows={5} />
          ) : register.length === 0 ? (
            <Text style={styles.emptyText}>
              No items in stock for this financial year. Purchases and trade-ins add stock here.
            </Text>
          ) : (
            <View>
              {register.map((row) => (
                <InventoryListRow key={row.id} row={row} />
              ))}
            </View>
          )}
        </View>
        <ShowMoreTail pagination={pagination} hasRows={register.length > 0} />
      </View>
    </View>
  )
}

// ── One inventory-register row ───────────────────────────────────────────────

function InventoryListRow({ row }: { row: InventoryRegisterItem }) {
  const ageTone = row.ageDays >= 90 ? DANGER : row.ageDays >= 60 ? WARNING : TEXT_SECONDARY
  const margin = row.selling - row.cost
  return (
    <View style={rowStyles.row}>
      <View style={rowStyles.rowMain}>
        <Text style={rowStyles.device} numberOfLines={1}>
          {row.brand} {row.model}
        </Text>
        <Text style={rowStyles.imei} numberOfLines={1}>
          {row.imei}
        </Text>
        <View style={rowStyles.metaRow}>
          <StatusBadge tone={row.source === 'trade_in' ? 'neutral' : 'ok'}>
            {row.source === 'trade_in' ? 'Trade-In' : 'Purchase'}
          </StatusBadge>
          <Text style={[rowStyles.meta, { color: ageTone }]} numberOfLines={1}>
            acquired {row.acquired} · {days(row.ageDays)} old
          </Text>
        </View>
      </View>
      <View style={rowStyles.rowRight}>
        <Text style={rowStyles.cost}>{money(row.cost)}</Text>
        <Text style={rowStyles.selling}>Listed {money(row.selling)}</Text>
        <Text style={[rowStyles.margin, margin >= 0 ? rowStyles.marginPositive : rowStyles.marginNegative]}>
          Margin {money(margin)}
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
            <Skeleton width={140} height={12} />
            <Skeleton width={110} height={10} />
            <Skeleton width={170} height={10} />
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
  methodSkeleton: {
    gap: SPACE.md,
  },
  brandSkeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  brandList: {
    gap: SPACE.md,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  brandHead: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: withAlpha(BORDER, 0.6),
    paddingBottom: SPACE.xs,
  },
  brandHeadLabel: {
    flex: 1,
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  brandHeadValue: {
    minWidth: 72,
    textAlign: 'right',
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  brandBodyRow: {
    paddingBottom: SPACE.xs,
  },
  brandLabel: {
    flex: 1,
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  brandValue: {
    minWidth: 72,
    textAlign: 'right',
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  brandFoot: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingTop: SPACE.sm,
  },
  brandFootLabel: {
    flex: 1,
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  brandFootValue: {
    fontWeight: '700',
    color: TEXT_PRIMARY,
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
  device: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  imei: {
    fontSize: 10,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexWrap: 'wrap',
    marginTop: 2,
  },
  meta: {
    fontSize: 10,
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  cost: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  selling: {
    fontSize: 10,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  margin: {
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  marginPositive: {
    color: SUCCESS,
  },
  marginNegative: {
    color: DANGER,
  },
})
