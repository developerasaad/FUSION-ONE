// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * ProformasRegisterScreen — the commercial quotation register of the mobile
 * application (the pushed route /proformas, reached from More → Proforma;
 * the behavioral reference is the web target's ProformasPage register UX):
 * the bounded, server-paginated register over the core proformas contract
 * (proformasListPath — cursor pagination, page size 25), the debounced
 * server-side search (one paginated request per pause), the "Load more"
 * tail (the shared scroll-to-load contract) and pull-to-refresh.
 *
 * Every figure is backend-authoritative: the final total renders verbatim
 * and the status badge derives from the row's lifecycle vocabulary (active /
 * converted / void — a CONVERTED quotation is permanent history linked to
 * its sale; a VOID quotation was withdrawn with no effects). Row press
 * opens the quotation detail. The backend's resolved-FY echo labels the
 * register and derives read-only mode (the New Proforma action hides in a
 * read-only echo, exactly like the web page's action).
 *
 * HONEST SEAM: the web register's row quick actions (Save PDF / Share /
 * WhatsApp / Print) ride the invoice-artifact + messaging pipelines — later
 * mobile batches; the register states that seam plainly instead of offering
 * fake controls.
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native'
import { FileText, Search } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'

import type { ProformaRow } from '@fusion-one/core'
import { PROFORMAS_PAGE_KEY, formatMoney } from '@fusion-one/core'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { EmptyState } from '@/ui/EmptyState'
import { Button } from '@/ui/Button'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { StatusBadge, type BadgeTone } from '@/ui/StatusBadge'
import { Skeleton } from '@/ui/Skeleton'
import { withAlpha } from '@/ui/color'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { CollapsibleSearchRegion, useCollapsibleSearch } from '@/features/list/CollapsibleSearch'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { useProformasPage } from './api'

/** The search debounce cadence (the web register's 300ms). */
const SEARCH_DEBOUNCE_MS = 300

/** The quotation status badge (the web page's status vocabulary). */
function ProformaStatusBadge({ status }: { status: ProformaRow['status'] }) {
  const tone: BadgeTone = status === 'converted' ? 'ok' : status === 'void' ? 'bad' : 'neutral'
  return <StatusBadge tone={tone}>{status}</StatusBadge>
}

/** One register row — the quotation number, the customer and the date on
 *  the left; the status badge and the authoritative final total on the
 *  right. Row press opens the quotation detail. */
function ProformaListRow({ proforma }: { proforma: ProformaRow }) {
  const router = useRouter()
  const customerName = proforma.parties?.name ?? null

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Quotation ${proforma.bill_number}${customerName != null ? `, ${customerName}` : ''}, ₹${formatMoney(proforma.final_total)}, ${proforma.status}`}
      accessibilityHint="Open the quotation"
      onPress={() =>
        router.push({ pathname: '/proformas/[id]', params: { id: proforma.id } } as Href)
      }
      style={({ pressed }) => [styles.rowCard, pressed && styles.rowPressed]}
    >
      <View style={styles.rowMain}>
        <Text numberOfLines={1} style={styles.billNumber}>
          {proforma.bill_number}
        </Text>
        <Text numberOfLines={1} style={styles.customerName}>
          {customerName ?? '—'}
        </Text>
        <Text numberOfLines={1} style={styles.dateText}>
          {proforma.date}
        </Text>
      </View>
      <View style={styles.rowRight}>
        <ProformaStatusBadge status={proforma.status} />
        <Text style={styles.totalValue}>₹{formatMoney(proforma.final_total)}</Text>
      </View>
    </Pressable>
  )
}

/** The canonical pending row — the SAME row card as a loaded record with
 * placeholder slots for the unresolved fields (§8.2: no second,
 * independently styled loading-only record layout). */
function ProformaRowPending() {
  return (
    <View style={styles.rowCard} accessible={false}>
      <View style={styles.rowMain}>
        <Skeleton width={110} height={14} />
        <Skeleton width={140} height={12} />
        <Skeleton width={64} height={12} />
      </View>
      <View style={styles.rowRight}>
        <Skeleton width={72} height={16} />
        <Skeleton width={88} height={16} />
      </View>
    </View>
  )
}

/** The first load: six pending records through the canonical row. */
function RegisterSkeleton() {
  return (
    <View style={styles.skeletonBlock}>
      {Array.from({ length: 6 }, (_, i) => (
        <ProformaRowPending key={i} />
      ))}
    </View>
  )
}

export function ProformasRegisterScreen() {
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
  const proformasQuery = useProformasPage(fy, debouncedSearch)
  const proformas = useMemo(
    () => proformasQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [proformasQuery.data],
  )
  // The backend echoes the resolved FY in every page response — the first
  // page's echo labels the register + derives read-only mode.
  const fyEcho = proformasQuery.data?.pages[0]?.fy
  const fyLabel = fyEcho?.label
  const isReadOnly = fyEcho?.readOnly ?? false

  const pagination = useInfiniteListPagination(proformasQuery)

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: PROFORMAS_PAGE_KEY })
    } finally {
      setRefreshing(false)
    }
  }

  const listEmpty = () => {
    if (pagination.isLoadingFirst) return <RegisterSkeleton />
    if (pagination.initialFailed) {
      return (
        <ListFirstLoadError
          message="Couldn't load the proformas."
          onRetry={pagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        icon={FileText}
        title="No proformas found."
        description={
          debouncedSearch.trim() !== ''
            ? 'No quotations match this search.'
            : 'Quotations you record will appear here.'
        }
      />
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Proforma" fallbackHref="/more" />
        <CollapsibleSearchRegion collapse={searchCollapse}>
          <View style={styles.headerBlock} onLayout={searchCollapse.measure}>
            <HistoricalFYBanner />
            <View style={styles.headerRow}>
              <Text style={styles.subtitle}>
                {fyLabel != null ? `${fyLabel} · quotations and estimates` : 'Quotations and estimates'}
              </Text>
              {/* The action is real from frame 1 — disabled only in
                  read-only mode (the FY echo), never while a year
                  "resolves" (there is no FY discovery gate). */}
              {!isReadOnly ? (
                <Button title="New Proforma" onPress={() => router.push('/proformas/new' as Href)} />
              ) : null}
            </View>
            {/* §8.3: the FIXED header + search region collapses while the
                user browses deeper into the records and is immediately
                reachable the moment the scroll direction reverses, at any
                depth (query and filters never reset). */}
              <View style={styles.searchBox}>
                <Search size={16} color={TEXT_SECONDARY} />
                <TextInput
                  accessibilityLabel="Search proformas or customers"
                  value={searchInput}
                  onChangeText={setSearchInput}
                  placeholder="Search proformas or customers…"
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
        data={proformas}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <ProformaListRow proforma={item} />}
        onEndReached={pagination.loadMore}
        onEndReachedThreshold={0.5}
        onScroll={searchCollapse.onScroll}
        scrollEventThrottle={searchCollapse.scrollEventThrottle}
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={proformas.length > 0} />}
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
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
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
  customerName: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  dateText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: SPACE.xs,
  },
  totalValue: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
})
