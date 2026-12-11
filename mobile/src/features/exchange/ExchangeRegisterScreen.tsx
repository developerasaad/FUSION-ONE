// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * ExchangeRegisterScreen — the trade-in register of the mobile application
 * (the pushed route /exchange, reached from More → Exchange; the behavioral
 * reference is the web target's ExchangePage register UX): the bounded,
 * server-paginated register over the core exchange contract
 * (tradeInsListPath — cursor pagination, page size 25, NO search parameter),
 * the "Load more" tail (the shared scroll-to-load contract) and
 * pull-to-refresh.
 *
 * Every figure is backend-authoritative: the credit value and the quoted
 * MRP render verbatim; the derived discount (MRP − credit when positive)
 * is the register's one presentational derivation — the same arithmetic the
 * web page renders. The device identity (brand, model, IMEI, RAM/ROM,
 * color) and the lifecycle status read through the row's inventory embed
 * (Inventory is the single source of truth); the linked sale row navigates
 * to the sale detail.
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native'
import { RefreshCcw } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'

import type { TradeInRegisterRow } from '@fusion-one/core'
import { EXCHANGE_PAGE_KEY, formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { EmptyState } from '@/ui/EmptyState'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { StatusBadge } from '@/ui/StatusBadge'
import { Skeleton } from '@/ui/Skeleton'
import { withAlpha } from '@/ui/color'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { useTradeInsPage } from './api'

/** The inventory-embed status badge (the web page's statusBadge). */
function TradeInStatusBadge({ status }: { status: string | null | undefined }) {
  if (status === 'in_stock') return <StatusBadge tone="ok">In Stock</StatusBadge>
  if (status === 'sold') return <StatusBadge tone="warn">Sold</StatusBadge>
  return (
    <Text style={styles.missingValue}>—</Text>
  )
}

/** One register row — the device identity on the left; the credit, the
 *  quoted MRP, the derived discount and the linked sale on the right. */
function TradeInListRow({ tradeIn }: { tradeIn: TradeInRegisterRow }) {
  const router = useRouter()
  const device = tradeIn.inventory_items
  const credit = Number(tradeIn.credit_value)
  const mrp = tradeIn.mrp != null ? Number(tradeIn.mrp) : null
  const discount = mrp != null && mrp > credit ? mrp - credit : 0

  return (
    <View style={styles.rowCard}>
      <View style={styles.rowMain}>
        <Text numberOfLines={1} style={styles.deviceTitle}>
          {device != null ? `${device.brand ?? '—'} ${device.model ?? ''}`.trim() : '—'}
        </Text>
        <Text numberOfLines={1} style={styles.deviceSpec}>
          {[device?.ram_rom ?? null, device?.color ?? null].filter((v): v is string => v != null && v !== '').join(' · ') || '—'}
        </Text>
        <Text numberOfLines={1} style={styles.imeiLine}>
          {device?.imei ?? '—'}
        </Text>
        <TradeInStatusBadge status={device?.status} />
      </View>
      <View style={styles.rowRight}>
        <Text style={styles.creditValue}>₹{formatMoney(credit)}</Text>
        <Text style={styles.creditCaption}>Credit</Text>
        <Text style={styles.mrpLine}>{mrp != null ? `MRP ₹${formatMoney(mrp)}` : '—'}</Text>
        {discount > 0 ? (
          <Text style={styles.discountValue}>−₹{formatMoney(discount)}</Text>
        ) : null}
        {tradeIn.sales?.bill_number != null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Linked sale ${tradeIn.sales.bill_number}`}
            accessibilityHint="Opens the sale"
            onPress={() =>
              router.push({
                pathname: '/sales/[id]',
                params: { id: tradeIn.sales!.id },
              } as Href)
            }
            style={({ pressed }) => [styles.saleLink, pressed && styles.saleLinkPressed]}
          >
            <Text numberOfLines={1} style={styles.saleLinkText}>
              {tradeIn.sales.bill_number}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}

/** The canonical pending row — the SAME row card as a loaded record with
 * placeholder slots for the unresolved fields (§8.2: no second,
 * independently styled loading-only record layout). */
function TradeInRowPending() {
  return (
    <View style={styles.rowCard} accessible={false}>
      <View style={styles.rowMain}>
        <Skeleton width={130} height={14} />
        <Skeleton width={110} height={12} />
        <Skeleton width={150} height={12} />
        <Skeleton width={72} height={16} />
      </View>
      <View style={styles.rowRight}>
        <Skeleton width={64} height={14} />
        <Skeleton width={80} height={12} />
      </View>
    </View>
  )
}

/** The first load: five pending records through the canonical row. */
function RegisterSkeleton() {
  return (
    <View style={styles.skeletonBlock}>
      {Array.from({ length: 5 }, (_, i) => (
        <TradeInRowPending key={i} />
      ))}
    </View>
  )
}

export function ExchangeRegisterScreen() {
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()

  // The bounded, server-paginated register. `fy` follows the explicit
  // historical context: null in normal operation (the backend resolves the
  // open year itself), a closed-fy id while the user browses history.
  const { fy } = useHistoricalFY()
  const tradeInsQuery = useTradeInsPage(fy)
  const tradeIns = useMemo(
    () => tradeInsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [tradeInsQuery.data],
  )
  // The backend echoes the resolved FY in every page response — the first
  // page's echo labels the register.
  const fyEcho = tradeInsQuery.data?.pages[0]?.fy
  const fyLabel = fyEcho?.label

  const pagination = useInfiniteListPagination(tradeInsQuery)

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: EXCHANGE_PAGE_KEY })
    } finally {
      setRefreshing(false)
    }
  }

  const listEmpty = () => {
    if (pagination.isLoadingFirst) return <RegisterSkeleton />
    if (pagination.initialFailed) {
      return (
        <ListFirstLoadError
          message="Couldn't load the trade-ins."
          onRetry={pagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        icon={RefreshCcw}
        title="No trade-in transactions found."
        description="Trade-in devices received on sales will appear here."
      />
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Exchange" fallbackHref="/more" />
      <FlatList
        style={styles.list}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
        data={tradeIns}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <TradeInListRow tradeIn={item} />}
        onEndReached={pagination.loadMore}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={
          <View style={styles.header}>
            <HistoricalFYBanner />
            <Text style={styles.subtitle}>
              {fyLabel != null ? `${fyLabel} · all trade-in transactions` : 'All trade-in transactions'}
            </Text>
          </View>
        }
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={tradeIns.length > 0} />}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
        }
        keyboardShouldPersistTaps="handled"
      />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  list: {
    flex: 1,
  },
  content: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.sm,
  },
  header: {
    marginBottom: SPACE.sm,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  rowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
    minHeight: 88,
  },
  rowMain: {
    flex: 1,
    gap: 2,
  },
  deviceTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  deviceSpec: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  imeiLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  missingValue: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  creditValue: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: SUCCESS,
    fontVariant: ['tabular-nums'],
  },
  creditCaption: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  mrpLine: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  discountValue: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: DANGER,
    fontVariant: ['tabular-nums'],
  },
  saleLink: {
    marginTop: SPACE.xs,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.sm,
    paddingVertical: 2,
    backgroundColor: withAlpha(INDIGO, 0.08),
  },
  saleLinkPressed: {
    backgroundColor: withAlpha(INDIGO, 0.16),
  },
  saleLinkText: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: INDIGO,
    fontVariant: ['tabular-nums'],
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
})
