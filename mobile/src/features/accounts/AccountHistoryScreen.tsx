// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * AccountHistoryScreen — the per-account transaction ledger of the mobile
 * application (the pushed route /accounts/[id], reached from an account
 * card's History action; the behavioral reference is the web target's
 * AccountsPage transaction-history modal): the bounded, server-paginated
 * ledger over the core accountHistoryPath contract (cursor pagination, page
 * size 25, the FY scope resolved by the backend), the "Load more" tail (the
 * shared scroll-to-load contract) and pull-to-refresh.
 *
 * Every row is backend-authoritative: the credit/debit amounts render
 * verbatim in their direction column, the label derives through the one
 * transaction-label vocabulary (the same reference_type map the web
 * renders), and notes show when present. The backend's resolved-FY echo
 * labels the screen. The endpoint's contract carries no type filter (the
 * same surface the web modal renders); keyset pagination is honest — no
 * client-side filtering can fabricate completeness.
 */
import { useMemo, useState } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native'
import { Landmark } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'

import type { TransactionRow } from '@fusion-one/core'
import { ACCOUNT_HISTORY_KEY, formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { EmptyState } from '@/ui/EmptyState'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { Skeleton } from '@/ui/Skeleton'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { getTransactionLabel } from '@/features/accounts/api'
import { useAccountHistory } from '@/features/payments/api'

/** One ledger row — the type label + notes on the left; the signed amount
 *  in its direction column on the right (the web history table's credit /
 *  debit columns, composed as the register row's right block). */
function TransactionListRow({ tx }: { tx: TransactionRow }) {
  const isCredit = tx.type === 'credit'
  const label = getTransactionLabel(tx.reference_type, tx.type)

  return (
    <View style={styles.rowCard}>
      <View style={styles.rowMain}>
        <View style={styles.typeBadgeRow}>
          <View
            style={[
              styles.typeBadge,
              { backgroundColor: isCredit ? SUCCESS : DANGER },
            ]}
          >
            <Text style={styles.typeBadgeText}>{isCredit ? 'CR' : 'DR'}</Text>
          </View>
          <Text numberOfLines={1} style={styles.typeLabel}>
            {label}
          </Text>
        </View>
        <Text numberOfLines={1} style={styles.notesLine}>
          {tx.notes ?? '—'}
        </Text>
        <Text numberOfLines={1} style={styles.dateLine}>
          {tx.date}
        </Text>
      </View>
      <View style={styles.rowRight}>
        {isCredit ? (
          <Text style={styles.amountCredit}>+₹{formatMoney(Number(tx.amount))}</Text>
        ) : (
          <Text style={styles.amountDebit}>−₹{formatMoney(Number(tx.amount))}</Text>
        )}
        <Text style={styles.directionCaption}>{isCredit ? 'Credit' : 'Debit'}</Text>
      </View>
    </View>
  )
}

/** The canonical pending row — the SAME row card as a loaded record with
 * placeholder slots for the unresolved fields (§8.2: no second,
 * independently styled loading-only record layout). */
function TransactionRowPending() {
  return (
    <View style={styles.rowCard} accessible={false}>
      <View style={styles.rowMain}>
        <Skeleton width={130} height={14} />
        <Skeleton width={160} height={12} />
        <Skeleton width={64} height={12} />
      </View>
      <View style={styles.rowRight}>
        <Skeleton width={72} height={14} />
        <Skeleton width={48} height={12} />
      </View>
    </View>
  )
}

/** The first load: six pending records through the canonical row. */
function RegisterSkeleton() {
  return (
    <View style={styles.skeletonBlock}>
      {Array.from({ length: 6 }, (_, i) => (
        <TransactionRowPending key={i} />
      ))}
    </View>
  )
}

export function AccountHistoryScreen() {
  const params = useLocalSearchParams<{ id: string; name: string }>()
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()
  const accountId = typeof params.id === 'string' ? params.id : ''
  const accountName = typeof params.name === 'string' ? params.name : ''

  // The bounded, server-paginated ledger. `fy` follows the explicit
  // historical context: null in normal operation (the backend resolves the
  // open year itself), a closed-fy id while the user browses history.
  const { fy } = useHistoricalFY()
  const historyQuery = useAccountHistory(accountId, fy, { enabled: accountId !== '' })
  const rows = useMemo(
    () => historyQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [historyQuery.data],
  )
  // The backend echoes the resolved FY in every page response — the first
  // page's echo labels the screen.
  const fyEcho = historyQuery.data?.pages[0]?.fy
  const fyLabel = fyEcho?.label

  const pagination = useInfiniteListPagination(historyQuery)

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: [...ACCOUNT_HISTORY_KEY, { bankAccountId: accountId, fy }] })
    } finally {
      setRefreshing(false)
    }
  }

  const listEmpty = () => {
    if (pagination.isLoadingFirst) return <RegisterSkeleton />
    if (pagination.initialFailed) {
      return (
        <ListFirstLoadError
          message="Couldn't load the transactions."
          onRetry={pagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        icon={Landmark}
        title="No transactions found."
        description="No transactions were recorded for this account in the selected financial year."
      />
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title={accountName !== '' ? `Transactions — ${accountName}` : 'Transactions'}
        fallbackHref="/accounts"
      />
      <FlatList
        style={styles.list}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <TransactionListRow tx={item} />}
        onEndReached={pagination.loadMore}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={
          <View style={styles.header}>
            <HistoricalFYBanner />
            {fyLabel != null ? <Text style={styles.subtitle}>{fyLabel}</Text> : null}
          </View>
        }
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={rows.length > 0} />}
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
    minHeight: 64,
  },
  rowMain: {
    flex: 1,
    gap: 2,
  },
  typeBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  typeBadge: {
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.xs,
    paddingVertical: 1,
  },
  typeBadgeText: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: SURFACE_CARD,
  },
  typeLabel: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  notesLine: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  dateLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  amountCredit: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: SUCCESS,
    fontVariant: ['tabular-nums'],
  },
  amountDebit: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: DANGER,
    fontVariant: ['tabular-nums'],
  },
  directionCaption: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
})
