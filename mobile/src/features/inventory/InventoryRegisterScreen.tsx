// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * InventoryRegisterScreen — the Inventory tab's register (the mobile mirror
 * of the web target's InventoryPage register UX): the canonical
 * physical-device registry over the core inventory contract — browse mode
 * (empty search) is server-paginated via the list endpoint (page size 25,
 * cursor pagination + the "Load more" tail); a non-empty search routes
 * through the ONE canonical ranked search (the same endpoint the stock
 * pickers use, capped at 50 like the web register). The real status filter
 * (All / In Stock / Sold — a server-side parameter of the shared contract)
 * narrows both reads. Pull-to-refresh refetches the register honestly.
 *
 * Row press shows the honest next-batch sheet (device detail screens are a
 * later batch — never a fake navigation); the register's own data is real
 * (backend-authoritative prices + the live stock-state badge).
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native'
import { Package, Plus, Search } from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'

import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { EmptyState } from '@/ui/EmptyState'
import { MoneyText } from '@/ui/MoneyText'
import { SegmentedTabs } from '@/ui/SegmentedTabs'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge } from '@/ui/StatusBadge'
import { withAlpha } from '@/ui/color'
import { useShellContentInsets } from '@/components/shell'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { CollapsibleSearchRegion, useCollapsibleSearch } from '@/features/list/CollapsibleSearch'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { INVENTORY_PAGE_KEY, INVENTORY_SEARCH_KEY, type InventoryItem } from '@fusion-one/core'
import { useInventoryPage, useInventorySearch, type InventorySearchRow } from './api'
import { InventoryDetailSheet } from './InventoryDetailSheet'

/** The register's search debounce cadence (the web register's 250ms). */
const SEARCH_DEBOUNCE_MS = 250
/** The ranked-search cap (the web register's limit). */
const SEARCH_LIMIT = 50

const STATUS_TABS = [
  { value: 'all' as const, label: 'All' },
  { value: 'in_stock' as const, label: 'In Stock' },
  { value: 'sold' as const, label: 'Sold' },
]

/** One register row — the device identity + specs on the left; the
 *  authoritative cost and the live stock-state badge on the right. */
function InventoryListRow({ item, onPress }: { item: InventoryItem; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.brand} ${item.model}, ${item.imei}`}
      accessibilityHint="Opens the device details"
      onPress={onPress}
      style={({ pressed }) => [styles.rowCard, pressed && styles.rowPressed]}
    >
      <View style={styles.rowMain}>
        <Text numberOfLines={1} style={styles.deviceTitle}>
          {item.brand} {item.model}
        </Text>
        <Text numberOfLines={1} style={styles.deviceSpec}>
          {item.imei}
        </Text>
        <Text numberOfLines={1} style={styles.deviceMeta}>
          {item.ram_rom}
          {item.color !== '' ? ` · ${item.color}` : ''}
        </Text>
      </View>
      <View style={styles.rowRight}>
        <MoneyText value={item.purchase_price} size="sm" />
        <StatusBadge tone={item.status === 'in_stock' ? 'ok' : 'neutral'}>
          {item.status === 'in_stock' ? 'In Stock' : 'Sold'}
        </StatusBadge>
      </View>
    </Pressable>
  )
}

/** The canonical pending row — the SAME row card as a loaded record with
 * placeholder slots for the unresolved fields (§8.2: no second,
 * independently styled loading-only record layout). */
function InventoryRowPending() {
  return (
    <View style={styles.rowCard} accessible={false}>
      <View style={styles.rowMain}>
        <Skeleton width={140} height={14} />
        <Skeleton width={150} height={12} />
        <Skeleton width={90} height={12} />
      </View>
      <View style={styles.rowRight}>
        <Skeleton width={64} height={16} />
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
        <InventoryRowPending key={i} />
      ))}
    </View>
  )
}

export function InventoryRegisterScreen() {
  const router = useRouter()
  const contentInsets = useShellContentInsets()
  const queryClient = useQueryClient()

  // §8.3: the scroll-synchronized collapse/reveal of the search toolbar.
  const searchCollapse = useCollapsibleSearch()

  // Server-side search: the input is immediate; the ranked search receives
  // the debounced value (one request per pause, not per keystroke).
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS)
  const [statusFilter, setStatusFilter] = useState<'all' | 'in_stock' | 'sold'>('all')

  // Browse mode (empty search): the paginated register (the GLOBAL current
  // stock — one row per canonical device; acquisition year is provenance,
  // not scope).
  const browseQuery = useInventoryPage({ status: statusFilter === 'all' ? '' : statusFilter })
  const browseItems = useMemo(
    () => browseQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [browseQuery.data],
  )
  const browsePagination = useInfiniteListPagination(browseQuery)

  // Search mode: the ONE canonical ranked search — deliberately GLOBAL (it
  // searches the whole current stock regardless of acquisition year,
  // exactly like the stock pickers), capped at 50.
  const searchActive = debouncedSearch.trim() !== ''
  const inventorySearch = useInventorySearch(debouncedSearch, {
    status: statusFilter === 'all' ? null : statusFilter,
    limit: SEARCH_LIMIT,
  })
  // While the first search is in flight the list keeps showing the browse
  // rows (never a false "No items found"); landed searches display exactly
  // what the RPC returned.
  const searchRows: InventoryItem[] = useMemo(
    () =>
      inventorySearch.rows.map((r: InventorySearchRow): InventoryItem => ({
        id: r.id,
        brand: r.brand,
        model: r.model,
        imei: r.imei,
        ram_rom: r.ram_rom ?? '',
        color: r.color ?? '',
        purchase_price: r.purchase_price,
        base_selling_price: r.base_selling_price,
        status: r.status,
      })),
    [inventorySearch.rows],
  )
  const items = searchActive ? (inventorySearch.isSuccess ? searchRows : browseItems) : browseItems
  const rowsLoading = searchActive ? inventorySearch.isSearching : browsePagination.isLoadingFirst
  const atSearchLimit = searchActive && inventorySearch.isSuccess && searchRows.length === SEARCH_LIMIT

  // The next-batch detail sheet (the honest row-press surface).
  const [detailSheetItem, setDetailSheetItem] = useState<InventoryItem | null>(null)

  // The register's filter context (null = the global current stock) — the
  // FY echo derives read-only mode for the Add Item action.
  const filterEcho = browseQuery.data?.pages[0]?.filter
  const isReadOnly = filterEcho?.readOnly ?? false

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: INVENTORY_PAGE_KEY }),
        queryClient.invalidateQueries({ queryKey: INVENTORY_SEARCH_KEY }),
      ])
    } finally {
      setRefreshing(false)
    }
  }

  const listEmpty = () => {
    if (rowsLoading) return <RegisterSkeleton />
    if (browsePagination.initialFailed && !searchActive) {
      return (
        <ListFirstLoadError
          message="Couldn't load the inventory."
          onRetry={browsePagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        icon={Package}
        title="No items found."
        description={
          searchActive
            ? 'No devices match this search.'
            : 'Add a device to your inventory to see it here.'
        }
      />
    )
  }

  return (
    <>
        <CollapsibleSearchRegion collapse={searchCollapse}>
          <View
            style={[styles.headerBlock, { paddingTop: contentInsets.top }]}
            onLayout={searchCollapse.measure}
          >
            <View style={styles.headerRow}>
              <View style={styles.headerTextBlock}>
                <Text accessibilityRole="header" style={styles.title}>
                  Inventory
                </Text>
                <Text style={styles.subtitle}>All devices across financial years</Text>
              </View>
              {/* Manual adds always target the OPEN year (the only year that
                  accepts new stock; the backend resolves it). Real from
                  frame 1 — disabled only in a read-only echo. */}
              {!isReadOnly ? (
                <Button
                  title="Add Item"
                  icon={Plus}
                  onPress={() => router.push('/inventory/new' as Href)}
                />
              ) : null}
            </View>
            {/* §8.3: the FIXED search + status-filter toolbar (one
                coordinated row) collapses while the user browses deeper and
                is immediately reachable on a direction reversal; the query
                and the selected filter are never reset. */}
              <View style={styles.toolbarRow}>
                <View style={styles.searchBox}>
                  <Search size={16} color={TEXT_SECONDARY} />
                  <TextInput
                    accessibilityLabel="Search inventory by IMEI, brand or model"
                    value={searchInput}
                    onChangeText={setSearchInput}
                    placeholder="IMEI, brand or model…"
                    placeholderTextColor={TEXT_DISABLED}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="search"
                    onFocus={() => searchCollapse.setFocused(true)}
                    onBlur={() => searchCollapse.setFocused(false)}
                    style={styles.searchInput}
                  />
                </View>
                <SegmentedTabs
                  tabs={STATUS_TABS}
                  value={statusFilter}
                  onChange={setStatusFilter}
                  accessibilityLabel="Inventory status filter"
                />
              </View>
            {atSearchLimit ? (
              <Text style={styles.searchLimitNote}>
                Showing top 50 matches — refine your search to narrow results.
              </Text>
            ) : null}
          </View>
        </CollapsibleSearchRegion>
      <FlatList
        style={styles.screen}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: contentInsets.bottom + SPACE.xl },
        ]}
        data={items}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <InventoryListRow item={item} onPress={() => setDetailSheetItem(item)} />
        )}
        onEndReached={searchActive ? undefined : browsePagination.loadMore}
        onEndReachedThreshold={0.5}
        onScroll={searchCollapse.onScroll}
        scrollEventThrottle={searchCollapse.scrollEventThrottle}
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={
          searchActive ? undefined : (
            <ListStatusTail pagination={browsePagination} hasRows={items.length > 0} />
          )
        }
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
        }
        keyboardShouldPersistTaps="handled"
      />

      {/* The device detail + edit sheet (the web View/Edit modal's mobile
          counterpart — the real surface over the shared core edit path). */}
      <InventoryDetailSheet
        visible={detailSheetItem != null}
        onClose={() => setDetailSheetItem(null)}
        item={detailSheetItem}
        readOnly={isReadOnly}
      />
    </>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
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
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  headerTextBlock: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexWrap: 'wrap',
  },
  searchBox: {
    flex: 1,
    minWidth: 220,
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
  searchLimitNote: {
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
  rowPressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.03),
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
    fontVariant: ['tabular-nums'],
  },
  deviceMeta: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: SPACE.xs,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
})
