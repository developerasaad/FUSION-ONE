// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PurchasesRegisterScreen — the supplier-bill register of the mobile
 * application (the pushed route /purchases, reached from More → Purchases;
 * the behavioral reference is the web target's PurchasesPage register UX):
 * the bounded, server-paginated register over the core purchases contract
 * (purchasesListPath — cursor pagination, page size 25), the debounced
 * server-side search (one paginated request per pause, not per keystroke),
 * the "Load more" tail (the shared scroll-to-load contract) and
 * pull-to-refresh (the whole register refetches honestly).
 *
 * Every figure is backend-authoritative: total renders verbatim
 * (MoneyText + the core money format), the status badge derives through the
 * one display-status vocabulary (cancelled/partial/unpaid/paid/active), and
 * a cancelled row dims with the derived Cancelled badge. The Due line
 * renders ONLY a meaningful positive outstanding balance (§8.1 — a zero
 * due adds nothing the status badge does not already state). Row press
 * opens the purchase detail. The register header carries the New Purchase
 * action (the Create sheet's Create Purchase action opens the same editor).
 *
 * The first load renders pending records through the SAME canonical row
 * card with placeholder slots (§8.2 — no independently styled loading-only
 * record layout), and the search collapses/reveals with the scroll
 * direction (§8.3 — the shared CollapsibleSearch region).
 *
 * FULL-BLEED PUSHED SURFACE (the shell-visibility contract): this route is
 * one level deeper than the tabs — no AppHeader, no BottomNav, no FAB —
 * so it renders its own ScreenHeader and pads only the safe areas.
 *
 * FY CONTEXT (the seam): the register operates on the open year the backend
 * resolves (`fy` null — no historical browse on mobile yet); the backend's
 * resolved-FY echo labels the register and derives read-only mode (the New
 * Purchase action hides in a read-only echo, exactly like the web page's
 * action).
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native'
import { Package, Search } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'

import type { PurchaseRow } from '@fusion-one/core'
import { PURCHASES_PAGE_KEY, formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { MoneyText } from '@/ui/MoneyText'
import { StatusBadge } from '@/ui/StatusBadge'
import { EmptyState } from '@/ui/EmptyState'
import { Skeleton } from '@/ui/Skeleton'
import { Button } from '@/ui/Button'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { withAlpha } from '@/ui/color'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { CollapsibleSearchRegion, useCollapsibleSearch } from '@/features/list/CollapsibleSearch'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { INVOICE_STATUS_PRESENTATION, deriveInvoiceStatus } from '@/features/sales/invoice-status'
import { usePurchasesPage } from './api'

/** The search debounce cadence (the web register's 300ms). */
const SEARCH_DEBOUNCE_MS = 300

/** One register row — bill number, supplier, date on the left; the
 *  authoritative total, the due line and the derived status badge on the
 *  right. A cancelled row dims through and through. */
function PurchaseListRow({ purchase }: { purchase: PurchaseRow }) {
  const router = useRouter()
  const cancelled = purchase.status === 'cancelled'
  const status = INVOICE_STATUS_PRESENTATION[
    deriveInvoiceStatus(purchase.status, Number(purchase.paid), Number(purchase.due))
  ]
  const due = Number(purchase.due)
  const total = Number(purchase.total)
  // §8.1 (the redundancy correction): the due line renders only when it
  // conveys something the total + status badge do not — a PARTIALLY paid
  // record's REMAINING outstanding. A completely unpaid record's due IS its
  // total (the Unpaid badge already states it); a paid record has none.
  const showDue = due > 0 && due < total
  const supplierName = purchase.parties?.name ?? null

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Bill ${purchase.bill_number}${supplierName != null ? `, ${supplierName}` : ''}, ${formatMoney(purchase.total)} rupees${showDue ? `, ${formatMoney(due)} due` : ''}`}
      accessibilityHint="Open the bill"
      onPress={() => router.push({ pathname: '/purchases/[id]', params: { id: purchase.id } } as Href)}
      style={({ pressed }) => [styles.rowCard, pressed && styles.rowPressed]}
    >
      <View style={styles.rowMain}>
        <Text
          numberOfLines={1}
          style={[styles.billNumber, cancelled && styles.cancelledText]}
        >
          {purchase.bill_number}
        </Text>
        {supplierName != null ? (
          <Text numberOfLines={1} style={[styles.partyName, cancelled && styles.cancelledText]}>
            {supplierName}
          </Text>
        ) : null}
        <Text numberOfLines={1} style={styles.dateText}>
          {purchase.date}
        </Text>
      </View>
      <View style={styles.rowRight}>
        <MoneyText value={purchase.total} tone={cancelled ? 'muted' : 'default'} />
        {/* §8.1: the due line renders only a PARTIAL record's remaining
            outstanding — a completely unpaid record's due IS its total (the
            badge states it); a paid record has none. */}
        {showDue ? <Text style={styles.dueOwed}>Due ₹{formatMoney(due)}</Text> : null}
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </View>
    </Pressable>
  )
}

/** The canonical pending row — the SAME row card as a loaded record with
 * placeholder slots for the unresolved fields (§8.2: no second,
 * independently styled loading-only record layout). The slot skeletons
 * match the loaded fields' line boxes exactly. */
function PurchaseRowPending() {
  return (
    <View style={styles.rowCard} accessible={false}>
      <View style={styles.rowMain}>
        <Skeleton width={110} height={14} />
        <Skeleton width={140} height={12} />
        <Skeleton width={64} height={12} />
      </View>
      <View style={styles.rowRight}>
        <Skeleton width={88} height={16} />
        <Skeleton width={72} height={16} />
      </View>
    </View>
  )
}

/** The first load: six pending records through the canonical row. */
function RegisterSkeleton() {
  return (
    <View style={styles.skeletonBlock}>
      {Array.from({ length: 6 }, (_, i) => (
        <PurchaseRowPending key={i} />
      ))}
    </View>
  )
}

export function PurchasesRegisterScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()

  // §8.3: the scroll-synchronized collapse/reveal of the search field.
  const searchCollapse = useCollapsibleSearch()

  // Server-side search: the input is immediate; the query receives the
  // debounced value (one paginated request per pause, not per keystroke).
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS)

  // The bounded, server-paginated register. `fy` follows the explicit
  // historical context: null in normal operation (the backend resolves the
  // open year itself), a closed-fy id while the user browses history.
  const { fy } = useHistoricalFY()
  const purchasesQuery = usePurchasesPage(fy, debouncedSearch)
  const purchases = useMemo(
    () => purchasesQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [purchasesQuery.data],
  )
  // The backend echoes the resolved FY in every page response — the first
  // page's echo labels the register + derives read-only mode.
  const fyEcho = purchasesQuery.data?.pages[0]?.fy
  const fyLabel = fyEcho?.label
  const isReadOnly = fyEcho?.readOnly ?? false

  const pagination = useInfiniteListPagination(purchasesQuery)

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: PURCHASES_PAGE_KEY })
    } finally {
      setRefreshing(false)
    }
  }

  const listEmpty = () => {
    if (pagination.isLoadingFirst) return <RegisterSkeleton />
    if (pagination.initialFailed) {
      return (
        <ListFirstLoadError
          message="Couldn't load the purchases."
          onRetry={pagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        icon={Package}
        title="No purchases found."
        description={
          debouncedSearch.trim() !== ''
            ? 'No supplier bills match this search.'
            : 'Purchase bills you record will appear here.'
        }
      />
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Purchases" fallbackHref="/more" />
        <CollapsibleSearchRegion collapse={searchCollapse}>
          <View style={styles.headerBlock} onLayout={searchCollapse.measure}>
            <HistoricalFYBanner />
            <View style={styles.headerRow}>
              <Text style={styles.subtitle}>
                {fyLabel != null ? `${fyLabel} · supplier bills and payments made` : 'Supplier bills and payments made'}
              </Text>
              {/* The action is real from frame 1 — disabled only in read-only
                  mode (the FY echo), never while a year "resolves" (there is
                  no FY discovery gate). */}
              {!isReadOnly ? (
                <Button title="New Purchase" onPress={() => router.push('/purchases/new' as Href)} />
              ) : null}
            </View>
            {/* §8.3: the FIXED header + search region collapses while the
                user browses deeper into the records and is immediately
                reachable the moment the scroll direction reverses, at any
                depth (query and filters never reset). */}
              <View style={styles.searchBox}>
                <Search size={16} color={TEXT_SECONDARY} />
                <TextInput
                  accessibilityLabel="Search bills or suppliers"
                  value={searchInput}
                  onChangeText={setSearchInput}
                  placeholder="Search bills or suppliers…"
                  placeholderTextColor={TEXT_DISABLED}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  onFocus={() => searchCollapse.setFocused(true)}
                  onBlur={() => searchCollapse.setFocused(false)}
                  style={styles.searchInput}
                />
              </View>
          </View>
        </CollapsibleSearchRegion>
      <FlatList
        style={styles.list}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
        data={purchases}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <PurchaseListRow purchase={item} />}
        onEndReached={pagination.loadMore}
        onEndReachedThreshold={0.5}
        onScroll={searchCollapse.onScroll}
        scrollEventThrottle={searchCollapse.scrollEventThrottle}
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={purchases.length > 0} />}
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
    paddingTop: SPACE.md,
    gap: SPACE.sm,
  },
  headerBlock: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.md,
    paddingBottom: SPACE.sm,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  subtitle: {
    flexShrink: 1,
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
  rowPressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.03),
  },
  rowMain: {
    flex: 1,
    gap: 2,
  },
  billNumber: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  partyName: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  dateText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  cancelledText: {
    color: TEXT_DISABLED,
    textDecorationLine: 'line-through',
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: SPACE.xs,
  },
  dueOwed: {
    fontSize: FONT.caption,
    color: DANGER,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
})
