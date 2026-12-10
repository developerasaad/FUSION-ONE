// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ANALYTICS — MONEY (the mobile tab surface; the web Money page's behavioral
 * mirror).
 *
 * "Where is money coming from, where is it going, and what remains due?" —
 * payment flows for the period (by month and by the actual supported
 * payment modes), net movement, and the CURRENT balances: receivables with
 * ageing (measured from the endpoint's age reference date), outstanding
 * customers, payables, and the payment register (the SEPARATE paginated
 * read — REARCH-3). Flows are the period's payment activity; balances are
 * AS-AT POSITIONS — flows and balances are labelled distinctly, never
 * conflated. All numbers come from the Go analytics money endpoint.
 *
 * LOADING (§47): the shell is static UI from the first frame; only
 * unresolved VALUES skeletonize (KPI slots, plot areas, the methods rows,
 * the register rows).
 */
import { useEffect, useMemo } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { StyleSheet, Text, View } from 'react-native'
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  History,
  Landmark,
  Users,
  Wallet,
} from 'lucide-react-native'

import { formatDateLabel, monthLabel, type AnalyticsMoneyResponse, type MoneyRegisterItem } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Pressable } from 'react-native'
import { Skeleton, StatusBadge, withAlpha } from '@/ui'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { useAnalyticsMoney, useAnalyticsMoneyRegister } from '../api'
import {
  AnalyticsError,
  EmptyPeriodNote,
  EMPTY_PERIOD_COPY,
  KpiCard,
  RegisterHeading,
  SectionCard,
  ShowMoreTail,
} from '../components'
import { AgeingBars, TrendChart, SERIES } from '../charts'
import { count, money } from '../format'
import type { AnalyticsTabProps } from '../workspace'

type OutstandingCustomerRow = AnalyticsMoneyResponse['outstandingRows'][number]
type OutstandingPurchaseRow = AnalyticsMoneyResponse['outstandingPurchases'][number]

export function MoneyTab({ request, onFyEcho, isPeriodEmpty }: AnalyticsTabProps) {
  const router = useRouter()
  const query = useAnalyticsMoney(request)
  const data = query.data

  // The register is the separate paginated read (server-ordered date desc,
  // register id asc) — it loads independently and never blocks the summary.
  const registerQuery = useAnalyticsMoneyRegister(request)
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

  const flows = data?.flows
  const trend = data?.trend ?? []
  const methods = data?.methods ?? []
  const ageing = data?.ageing ?? []
  const outstandingRows = data?.outstandingRows ?? []
  // Outstanding payables render oldest-age-first (the server order — age
  // desc — is exactly that).
  const outstandingPurchases = data?.outstandingPurchases ?? []
  const receivables = data?.receivables ?? 0
  const payables = data?.payables ?? 0
  const methodTotal = methods.reduce((a, m) => a + m.moneyIn + m.moneyOut, 0)

  const paymentCount = (flows?.paymentsInCount ?? 0) + (flows?.paymentsOutCount ?? 0)

  return (
    <View style={styles.container}>
      {isPeriodEmpty ? <EmptyPeriodNote note={EMPTY_PERIOD_COPY} /> : null}

      {/* ── KPIs */}
      <View style={styles.kpiGrid}>
        <KpiCard label="Money In" value={flows?.moneyIn ?? 0} loading={datasetPending} icon={ArrowDownToLine} iconTone="success" caption={`${count(flows?.paymentsInCount ?? 0)} payments in period`} />
        <KpiCard label="Money Out" value={flows?.moneyOut ?? 0} loading={datasetPending} icon={ArrowUpFromLine} iconTone="danger" caption={`${count(flows?.paymentsOutCount ?? 0)} payments in period`} />
        <KpiCard label="Net Movement" value={flows?.netMovement ?? 0} loading={datasetPending} icon={ArrowLeftRight} iconTone="violet" caption="in − out, in period" />
        <KpiCard label="Receivables" value={receivables} loading={datasetPending} icon={Wallet} iconTone="warning" caption="outstanding now, this FY" />
        <KpiCard label="Payables" value={payables} loading={datasetPending} icon={Landmark} iconTone="danger" caption="outstanding now, this FY" />
      </View>

      {/* ── Flow trend */}
      <SectionCard title="Money Flow" icon={History} meta="in vs out by month, in period">
        <TrendChart
          points={datasetPending ? null : trend.map((t) => monthLabel(t.month))}
          series={[
            { key: 'in', label: 'Money In', color: SERIES.moneyIn, values: datasetPending ? null : trend.map((t) => t.paymentsIn) },
            { key: 'out', label: 'Money Out', color: SERIES.moneyOut, values: datasetPending ? null : trend.map((t) => t.paymentsOut) },
          ]}
          labelStride={2}
          emptyMessage="No payments recorded in this period."
          accessibilityLabel="Monthly money in and money out trend"
        />
      </SectionCard>

      {/* ── Payment methods (the supported-mode breakdown + its total) */}
      <SectionCard title="Payment Methods" meta="by supported modes, in period">
        {datasetPending ? (
          <View style={styles.methodSkeleton}>
            {Array.from({ length: 3 }, (_, i) => (
              <View key={i} style={styles.methodRow}>
                <Skeleton width={110} height={12} />
                <Skeleton width={64} height={12} />
              </View>
            ))}
          </View>
        ) : methods.length === 0 ? (
          <Text style={styles.emptyText}>No payments in this period.</Text>
        ) : (
          <View style={styles.methodList}>
            <View style={[styles.methodRow, styles.methodHead]}>
              <Text style={styles.methodHeadLabel}>Mode</Text>
              <Text style={[styles.methodHeadValue, styles.methodInAlign]}>In</Text>
              <Text style={[styles.methodHeadValue, styles.methodOutAlign]}>Out</Text>
              <Text style={styles.methodHeadValue}>Total</Text>
            </View>
            {methods.map((m) => (
              <View key={m.label} style={[styles.methodRow, styles.methodBodyRow]}>
                <Text style={styles.methodLabel} numberOfLines={1}>
                  {m.label}
                </Text>
                <Text style={[styles.methodValue, styles.methodInAlign]}>
                  {m.moneyIn > 0 ? money(m.moneyIn) : '—'}
                </Text>
                <Text style={[styles.methodValue, styles.methodOutAlign]}>
                  {m.moneyOut > 0 ? money(m.moneyOut) : '—'}
                </Text>
                <Text style={[styles.methodValue, styles.methodTotal]}>{money(m.moneyIn + m.moneyOut)}</Text>
              </View>
            ))}
            <View style={[styles.methodRow, styles.methodFoot]}>
              <Text style={styles.methodFootLabel}>Total</Text>
              <Text style={[styles.methodValue, styles.methodInAlign, styles.methodFootValue]}>{money(flows?.moneyIn ?? 0)}</Text>
              <Text style={[styles.methodValue, styles.methodOutAlign, styles.methodFootValue]}>{money(flows?.moneyOut ?? 0)}</Text>
              <Text style={[styles.methodValue, styles.methodFootValue]}>{money(methodTotal)}</Text>
            </View>
          </View>
        )}
      </SectionCard>

      {/* ── Receivables ageing */}
      <SectionCard title="Receivables Ageing" meta="outstanding invoices by age, now">
        {datasetPending ? (
          <Skeleton width="100%" height={180} />
        ) : (
          <AgeingBars
            buckets={ageing.map((b) => ({ label: b.label, count: b.count, amount: b.amount }))}
            color={SERIES.sales}
            accessibilityLabel="Receivables ageing buckets"
            emptyMessage="No outstanding receivables — every active invoice is settled."
          />
        )}
      </SectionCard>

      {/* ── Outstanding customers */}
      <View style={styles.register}>
        <RegisterHeading
          icon={Users}
          title="Outstanding Customers"
          meta={
            datasetPending
              ? null
              : `${count(outstandingRows.length)} ${outstandingRows.length === 1 ? 'customer' : 'customers'} · ${money(receivables)}`
          }
        />
        <View style={styles.registerCard}>
          {datasetPending ? (
            <ListSkeleton rows={4} />
          ) : outstandingRows.length === 0 ? (
            <Text style={styles.emptyText}>No outstanding receivables in this financial year.</Text>
          ) : (
            <View>
              {outstandingRows.map((row) => (
                <OutstandingCustomerListRow
                  key={row.partyId}
                  row={row}
                  onPress={() => router.push(`/parties/${row.partyId}` as Href)}
                />
              ))}
            </View>
          )}
        </View>
      </View>

      {/* ── Payables */}
      <View style={styles.register}>
        <RegisterHeading
          icon={Landmark}
          title="Payables"
          meta={
            datasetPending
              ? null
              : `${count(outstandingPurchases.length)} ${outstandingPurchases.length === 1 ? 'bill' : 'bills'} · ${money(payables)}`
          }
        />
        <View style={styles.registerCard}>
          {datasetPending ? (
            <ListSkeleton rows={3} />
          ) : outstandingPurchases.length === 0 ? (
            <Text style={styles.emptyText}>No outstanding payables in this financial year.</Text>
          ) : (
            <View>
              {outstandingPurchases.map((row) => (
                <OutstandingPurchaseListRow
                  key={row.key}
                  row={row}
                  onPress={() => router.push(`/purchases/${row.key}` as Href)}
                />
              ))}
            </View>
          )}
        </View>
      </View>

      {/* ── Payment register (the paginated read) */}
      <View style={styles.register}>
        <RegisterHeading
          icon={History}
          title="Payment Register"
          meta={
            datasetPending
              ? null
              : `${count(paymentCount)} ${paymentCount === 1 ? 'payment' : 'payments'} · In ${money(flows?.moneyIn ?? 0)} · Out ${money(flows?.moneyOut ?? 0)}`
          }
        />
        <View style={styles.registerCard}>
          {registerPending && register.length === 0 ? (
            <ListSkeleton rows={5} />
          ) : register.length === 0 ? (
            <Text style={styles.emptyText}>
              No payments in this period. Payments recorded from invoices appear here.
            </Text>
          ) : (
            <View>
              {register.map((row) => (
                <PaymentListRow key={row.id} row={row} />
              ))}
            </View>
          )}
        </View>
        <ShowMoreTail pagination={pagination} hasRows={register.length > 0} />
      </View>
    </View>
  )
}

// ── The list rows ─────────────────────────────────────────────────────────────

function OutstandingCustomerListRow({ row, onPress }: { row: OutstandingCustomerRow; onPress: () => void }) {
  return (
    <PressableRow
      onPress={onPress}
      label={row.name}
      sub={`${count(row.invoiceCount)} ${row.invoiceCount === 1 ? 'invoice' : 'invoices'} · oldest ${formatDateLabel(row.oldest)} · ${count(row.ageDays)} ${row.ageDays === 1 ? 'day' : 'days'} old`}
      trailing={money(row.due)}
    />
  )
}

function OutstandingPurchaseListRow({ row, onPress }: { row: OutstandingPurchaseRow; onPress: () => void }) {
  return (
    <PressableRow
      onPress={onPress}
      label={row.billNumber}
      sub={`${row.party} · ${row.date} · ${count(row.ageDays)} ${row.ageDays === 1 ? 'day' : 'days'} old`}
      trailing={money(row.due)}
    />
  )
}

function PaymentListRow({ row }: { row: MoneyRegisterItem }) {
  const isIn = row.direction === 'in'
  return (
    <View style={rowRows.static}>
      <View style={rowRows.rowMain}>
        <View style={rowRows.identityRow}>
          <StatusBadge tone={isIn ? 'ok' : 'bad'}>{isIn ? 'In' : 'Out'}</StatusBadge>
          <Text style={rowRows.label} numberOfLines={1}>
            {row.party}
          </Text>
        </View>
        <Text style={rowRows.sub} numberOfLines={1}>
          {row.document}
        </Text>
        <Text style={rowRows.sub} numberOfLines={1}>
          {row.method} · {row.account} · {row.date}
        </Text>
      </View>
      <Text style={[rowRows.amount, isIn ? rowRows.amountIn : rowRows.amountOut]}>
        {isIn ? '+' : '−'}
        {money(row.amount)}
      </Text>
    </View>
  )
}

/** The pressable row scaffold the outstanding lists share (the web rows are
 *  links into the party / purchase detail): the identity + explanatory
 *  block on the left, the authoritative amount on the right. */
function PressableRow({
  onPress,
  label,
  sub,
  trailing,
}: {
  onPress: () => void
  label: string
  sub: string
  trailing: string
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Opens the detail"
      onPress={onPress}
      style={({ pressed }) => [rowRows.static, pressed && rowRows.pressed]}
    >
      <View style={rowRows.rowMain}>
        <Text style={rowRows.label} numberOfLines={1}>
          {label}
        </Text>
        <Text style={rowRows.sub} numberOfLines={1}>
          {sub}
        </Text>
      </View>
      <Text style={rowRows.due}>{trailing}</Text>
    </Pressable>
  )
}

/** The geometry-matched skeleton rows of the fixed lists. */
function ListSkeleton({ rows }: { rows: number }) {
  return (
    <View>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={rowRows.static}>
          <View style={rowRows.rowMain}>
            <Skeleton width={140} height={12} />
            <Skeleton width={190} height={10} />
          </View>
          <Skeleton width={64} height={12} />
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
  methodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  methodList: {
    gap: SPACE.md,
  },
  methodHead: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: withAlpha(BORDER, 0.6),
    paddingBottom: SPACE.xs,
  },
  methodHeadLabel: {
    flex: 1,
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  methodHeadValue: {
    minWidth: 76,
    textAlign: 'right',
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  methodInAlign: { minWidth: 76, textAlign: 'right' },
  methodOutAlign: { minWidth: 76, textAlign: 'right' },
  methodBodyRow: {
    paddingBottom: SPACE.xs,
  },
  methodLabel: {
    flex: 1,
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  methodValue: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  methodTotal: {
    minWidth: 76,
    textAlign: 'right',
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  methodFoot: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingTop: SPACE.sm,
  },
  methodFootLabel: {
    flex: 1,
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  methodFootValue: {
    fontWeight: '700',
    color: TEXT_PRIMARY,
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

const rowRows = StyleSheet.create({
  static: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
  },
  pressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.03),
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexShrink: 1,
  },
  rowMain: {
    flexShrink: 1,
    flex: 1,
    gap: 2,
  },
  label: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  sub: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  due: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: DANGER,
    fontVariant: ['tabular-nums'],
  },
  amount: {
    fontSize: FONT.caption,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  amountIn: {
    color: SUCCESS,
  },
  amountOut: {
    color: DANGER,
  },
})
