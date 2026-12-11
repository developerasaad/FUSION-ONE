// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentsRegisterScreen — the money register of the mobile application
 * (the pushed route /payments, reached from More → Payments; the behavioral
 * reference is the web target's PaymentsPage register UX): the bounded,
 * server-paginated payments register over the core payments contract
 * (paymentsRegisterPath — ONE direction per request, page size 25), the
 * Incoming/Outgoing segmented tabs (the direction is part of the query key,
 * so a changed tab is a fresh first page), the debounced server-side search
 * (one paginated request per pause — the text matches the party name or the
 * referenced bill number), the "Load more" tail (the shared scroll-to-load
 * contract) and pull-to-refresh.
 *
 * Every figure is backend-authoritative: the amount renders verbatim with
 * its direction sign (received + / paid −), and the referenced bill, the
 * account and the payment mode read through the row's embeds. The backend's
 * resolved-FY echo labels the register (read-only mode applies to the
 * register's only write-adjacent action — the receipt send).
 *
 * SEND RECEIPT (milestone 5, mandate §68–§72): the per-row receipt action
 * mirrors the web PaymentsPage exactly — the backend-owned WhatsApp
 * delivery (a durable 202 intent observed to its truthful terminal
 * outcome; the receipt PDF is rendered server-side, never downloaded or
 * attached client-side). Disabled while browsing a closed financial year,
 * exactly like the web register's read-only mode.
 *
 * Recording payments happens from the invoice/bill detail surfaces (the
 * Receive Payment / Pay Party sheets) — exactly like the web, never from
 * this register.
 */
import { useMemo, useState } from 'react'
import { FlatList, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native'
import { Search, Wallet } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'

import type { PaymentRow } from '@fusion-one/core'
import { PAYMENTS_PAGE_KEY, formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { EmptyState } from '@/ui/EmptyState'
import { SegmentedTabs } from '@/ui/SegmentedTabs'
import { Skeleton } from '@/ui/Skeleton'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { withAlpha } from '@/ui/color'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { CollapsibleSearchRegion, useCollapsibleSearch } from '@/features/list/CollapsibleSearch'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { ReceiptSendButton, useReceiptSend } from '@/features/payments/receipt-send'
import { usePaymentsRegister } from './api'

/** The search debounce cadence (the web register's 300ms). */
const SEARCH_DEBOUNCE_MS = 300

/** One register row — party + referenced bill + date on the left; the
 *  direction-signed amount, the account/mode lines and the receipt send
 *  on the right. */
function PaymentListRow({
  payment,
  isIn,
  receiptBusy,
  receiptDisabled,
  onSendReceipt,
}: {
  payment: PaymentRow
  isIn: boolean
  receiptBusy: boolean
  receiptDisabled: boolean
  onSendReceipt: () => void
}) {
  const partyName = payment.parties?.name ?? null
  const billNumber = isIn ? payment.sales?.bill_number : payment.purchases?.bill_number
  const amount = Number(payment.amount)

  return (
    <View style={styles.rowCard}>
      <View style={styles.rowMain}>
        <Text numberOfLines={1} style={styles.partyName}>
          {partyName ?? '—'}
        </Text>
        {billNumber != null ? (
          <Text numberOfLines={1} style={[styles.billBadge, isIn ? styles.billIn : styles.billOut]}>
            {billNumber}
          </Text>
        ) : (
          <Text numberOfLines={1} style={styles.dateText}>
            —
          </Text>
        )}
        <Text numberOfLines={1} style={styles.dateText}>
          {payment.date}
        </Text>
      </View>
      <View style={styles.rowRight}>
        <Text
          style={[styles.amount, isIn ? styles.amountIn : styles.amountOut]}
          accessibilityLabel={`${isIn ? 'Received' : 'Paid'} ₹${formatMoney(amount)}`}
        >
          {isIn ? '+' : '−'}₹{formatMoney(amount)}
        </Text>
        <Text numberOfLines={1} style={styles.accountLine}>
          {payment.bank_accounts?.name ?? '—'}
        </Text>
        <Text numberOfLines={1} style={styles.modeLine}>
          {payment.payment_modes?.name ?? ''}
        </Text>
        {/* The per-row receipt send — the backend-owned WhatsApp delivery
            (the mobile mirror of the web register's row action). */}
        <ReceiptSendButton busy={receiptBusy} disabled={receiptDisabled} onPress={onSendReceipt} />
      </View>
    </View>
  )
}

/** The canonical pending row — the SAME row card as a loaded record with
 * placeholder slots for the unresolved fields (§8.2: no second,
 * independently styled loading-only record layout). */
function PaymentRowPending() {
  return (
    <View style={styles.rowCard} accessible={false}>
      <View style={styles.rowMain}>
        <Skeleton width={120} height={14} />
        <Skeleton width={72} height={12} />
        <Skeleton width={64} height={12} />
      </View>
      <View style={styles.rowRight}>
        <Skeleton width={88} height={16} />
        <Skeleton width={64} height={12} />
      </View>
    </View>
  )
}

/** The first load: six pending records through the canonical row. */
function RegisterSkeleton() {
  return (
    <View style={styles.skeletonBlock}>
      {Array.from({ length: 6 }, (_, i) => (
        <PaymentRowPending key={i} />
      ))}
    </View>
  )
}

export function PaymentsRegisterScreen() {
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()

  // §8.3: the scroll-synchronized collapse/reveal of the search field.
  const searchCollapse = useCollapsibleSearch()

  // Payments In / Payments Out — the application's ONE segmented tab
  // selector; the direction rides the query key (a changed tab is a fresh
  // query that starts at the first page).
  const [activeTab, setActiveTab] = useState<'in' | 'out'>('in')

  // Server-side search: the input is immediate; the query receives the
  // debounced value (one paginated request per pause, not per keystroke).
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS)

  // The bounded, server-paginated register. `fy` follows the explicit
  // historical context: null in normal operation (the backend resolves the
  // open year itself), a closed-fy id while the user browses history.
  const { fy } = useHistoricalFY()
  const paymentsQuery = usePaymentsRegister(activeTab, fy, debouncedSearch)
  const payments = useMemo(
    () => paymentsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [paymentsQuery.data],
  )
  // The backend echoes the resolved FY in every page response — the first
  // page's echo labels the register.
  const fyEcho = paymentsQuery.data?.pages[0]?.fy
  const fyLabel = fyEcho?.label
  const isIn = activeTab === 'in'

  const pagination = useInfiniteListPagination(paymentsQuery)

  // The per-row receipt sends (the backend-owned WhatsApp delivery — the
  // direction follows the active tab; one in-flight send at a time).
  const receiptSend = useReceiptSend(isIn ? 'in' : 'out')
  // The register's read-only rule (the web's): receipts cannot be sent while
  // browsing a closed financial year.
  const receiptReadOnly = fy != null

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: PAYMENTS_PAGE_KEY })
    } finally {
      setRefreshing(false)
    }
  }

  const listEmpty = () => {
    if (pagination.isLoadingFirst) return <RegisterSkeleton />
    if (pagination.initialFailed) {
      return (
        <ListFirstLoadError
          message="Couldn't load the payments."
          onRetry={pagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        icon={Wallet}
        title={`No ${isIn ? 'received' : 'made'} payments found.`}
        description={
          debouncedSearch.trim() !== ''
            ? 'No payments match this search.'
            : `Payments you ${isIn ? 'receive' : 'make'} will appear here.`
        }
      />
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Payments" fallbackHref="/more" />
        <CollapsibleSearchRegion collapse={searchCollapse}>
          <View style={styles.headerBlock} onLayout={searchCollapse.measure}>
            <HistoricalFYBanner />
            <SegmentedTabs
              accessibilityLabel="Payment direction"
              tabs={[
                { value: 'in' as const, label: 'Payments In' },
                { value: 'out' as const, label: 'Payments Out' },
              ]}
              value={activeTab}
              onChange={setActiveTab}
            />
            <Text style={styles.subtitle}>
              {fyLabel != null
                ? `${fyLabel} · ${isIn ? 'received and made payments' : 'made purchase payments'}`
                : isIn
                  ? 'Received and made payments'
                  : 'Made purchase payments'}
            </Text>
            {/* §8.3: the FIXED header + search region collapses while the
                user browses deeper into the records and is immediately
                reachable the moment the scroll direction reverses, at any
                depth (query and filters never reset). */}
              <View style={styles.searchBox}>
                <Search size={16} color={TEXT_SECONDARY} />
                <TextInput
                  accessibilityLabel="Search by party or bill number"
                  value={searchInput}
                  onChangeText={setSearchInput}
                  placeholder="Search by party or bill number"
                  placeholderTextColor={TEXT_DISABLED}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  onFocus={() => searchCollapse.setFocused(true)}
                  onBlur={() => searchCollapse.setFocused(false)}
                  style={styles.searchInput}
                />
              </View>
            {/* The read-only note while browsing a closed financial year —
                the receipt sends stay disabled, exactly like the web. */}
            {fy != null ? (
              <Text style={styles.seamNote}>
                Receipts cannot be sent while browsing a closed financial year.
              </Text>
            ) : null}
          </View>
        </CollapsibleSearchRegion>
      <FlatList
        style={styles.list}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
        data={payments}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <PaymentListRow
            payment={item}
            isIn={isIn}
            receiptBusy={receiptSend.sendingId === item.id}
            receiptDisabled={
              receiptReadOnly || (receiptSend.sendingId !== null && receiptSend.sendingId !== item.id)
            }
            onSendReceipt={() => void receiptSend.sendReceipt(item.id)}
          />
        )}
        onEndReached={pagination.loadMore}
        onEndReachedThreshold={0.5}
        onScroll={searchCollapse.onScroll}
        scrollEventThrottle={searchCollapse.scrollEventThrottle}
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={payments.length > 0} />}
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
  headerBlock: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.md,
    paddingBottom: SPACE.sm,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    minHeight: 44,
    paddingHorizontal: SPACE.md,
  },
  searchInput: {
    flex: 1,
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
    paddingVertical: SPACE.sm,
  },
  seamNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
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
    minHeight: 72,
  },
  rowMain: {
    flex: 1,
    gap: 2,
  },
  partyName: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  billBadge: {
    alignSelf: 'flex-start',
    fontSize: FONT.caption,
    fontWeight: '700',
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.sm,
    paddingVertical: 1,
    overflow: 'hidden',
    fontVariant: ['tabular-nums'],
  },
  billIn: {
    color: SUCCESS,
    backgroundColor: withAlpha(SUCCESS, 0.08),
  },
  billOut: {
    color: INDIGO,
    backgroundColor: withAlpha(INDIGO, 0.08),
  },
  dateText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  amount: {
    fontSize: FONT.body,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  amountIn: {
    color: SUCCESS,
  },
  amountOut: {
    color: DANGER,
  },
  accountLine: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_SECONDARY,
  },
  modeLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
})
