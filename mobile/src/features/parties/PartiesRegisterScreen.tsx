// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartiesRegisterScreen — the GLOBAL party directory of the mobile
 * application (the pushed route /parties, reached from More → Parties; the
 * behavioral reference is the web target's PartiesPage register UX): the
 * bounded, server-paginated directory over the core parties contract
 * (partiesListPath — cursor pagination, page size 25; a party is a global
 * entity — the request carries NO `fy`), the debounced server-side search
 * (one paginated request per pause, not per keystroke), the "Load more"
 * tail (the shared scroll-to-load contract) and pull-to-refresh.
 *
 * The Add Party action opens the shared PartyFormSheet (create); a saved
 * party refreshes the register through the centralized semantic
 * invalidation. Row press opens the party detail (the web row's explicit
 * VIEW adapted to the native list pattern; the edit flow lives on the
 * detail surface).
 *
 * FULL-BLEED PUSHED SURFACE (the shell-visibility contract): this route is
 * one level deeper than the tabs — no AppHeader, no BottomNav, no FAB —
 * so it renders its own ScreenHeader and pads only the safe areas.
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native'
import { Search, Users } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQueryClient } from '@tanstack/react-query'

import type { PartyApiRow } from '@fusion-one/core'
import { PARTIES_KEY, formatPhoneDisplay } from '@fusion-one/core'
import { BORDER, FONT, INDIGO, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { withAlpha } from '@/ui/color'
import { EmptyState } from '@/ui/EmptyState'
import { Skeleton } from '@/ui/Skeleton'
import { Button } from '@/ui/Button'
import { ScreenHeader } from '@/components/ScreenHeader'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { ListFirstLoadError, ListStatusTail } from '@/features/list/ListStatusTail'
import { CollapsibleSearchRegion, useCollapsibleSearch } from '@/features/list/CollapsibleSearch'
import { useInfiniteListPagination } from '@/features/list/use-list-pagination'
import { usePartiesPage } from './api'
import { PartyFormSheet } from './PartyFormSheet'

/** The search debounce cadence (the web register's 300ms). */
const SEARCH_DEBOUNCE_MS = 300

/** One directory row — the avatar initial, the name, the phone and the
 *  address (the web row's cell composition in the native list pattern). */
function PartyListRow({ party }: { party: PartyApiRow }) {
  const router = useRouter()

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${party.name}${party.number != null ? `, ${formatPhoneDisplay(party.number)}` : ''}`}
      accessibilityHint="Open the party profile"
      onPress={() => router.push({ pathname: '/parties/[id]', params: { id: party.id } } as Href)}
      style={({ pressed }) => [styles.rowCard, pressed && styles.rowPressed]}
    >
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>{party.name.charAt(0).toUpperCase()}</Text>
      </View>
      <View style={styles.rowMain}>
        <Text numberOfLines={1} style={styles.nameText}>
          {party.name}
        </Text>
        <Text numberOfLines={1} style={styles.subText}>
          {party.number != null ? formatPhoneDisplay(party.number) : '—'}
        </Text>
        {party.address != null && party.address !== '' ? (
          <Text numberOfLines={1} style={styles.addressText}>
            {party.address}
          </Text>
        ) : null}
      </View>
    </Pressable>
  )
}

/** The canonical pending row — the SAME row card as a loaded record with
 * placeholder slots for the unresolved fields (§8.2: no second,
 * independently styled loading-only record layout): the avatar circle and
 * the name/phone lines in the loaded row's exact geometry. */
function PartyRowPending() {
  return (
    <View style={styles.rowCard} accessible={false}>
      <Skeleton width={36} height={36} style={styles.skeletonAvatar} />
      <View style={styles.rowMain}>
        <Skeleton width={160} height={14} />
        <Skeleton width={110} height={12} />
      </View>
    </View>
  )
}

/** The first load: six pending records through the canonical row. */
function RegisterSkeleton() {
  return (
    <View style={styles.skeletonBlock}>
      {Array.from({ length: 6 }, (_, i) => (
        <PartyRowPending key={i} />
      ))}
    </View>
  )
}

export function PartiesRegisterScreen() {
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()

  // §8.3: the scroll-synchronized collapse/reveal of the search field.
  const searchCollapse = useCollapsibleSearch()

  // Server-side search: the input is immediate; the query receives the
  // debounced value (one paginated request per pause, not per keystroke).
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS)

  // The bounded, server-paginated GLOBAL directory — no FY param (a party
  // is a global entity; the response carries no `fy` echo).
  const partiesQuery = usePartiesPage(debouncedSearch)
  const parties = useMemo(
    () => partiesQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [partiesQuery.data],
  )

  const pagination = useInfiniteListPagination(partiesQuery)

  const [formOpen, setFormOpen] = useState(false)

  const [refreshing, setRefreshing] = useState(false)
  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await queryClient.invalidateQueries({ queryKey: PARTIES_KEY })
    } finally {
      setRefreshing(false)
    }
  }

  const listEmpty = () => {
    if (pagination.isLoadingFirst) return <RegisterSkeleton />
    if (pagination.initialFailed) {
      return (
        <ListFirstLoadError
          message="Couldn't load the parties."
          onRetry={pagination.retryInitial}
        />
      )
    }
    return (
      <EmptyState
        icon={Users}
        title="No parties found."
        description={
          debouncedSearch.trim() !== ''
            ? 'No customers or suppliers match this search.'
            : 'Customers and suppliers you add will appear here.'
        }
      />
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Parties" fallbackHref="/more" />
      <FlatList
        style={styles.list}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
        data={parties}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <PartyListRow party={item} />}
        onEndReached={pagination.loadMore}
        onEndReachedThreshold={0.5}
        onScroll={searchCollapse.onScroll}
        scrollEventThrottle={searchCollapse.scrollEventThrottle}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.headerRow}>
              <Text style={styles.subtitle}>
                Customers and suppliers — single shared directory
              </Text>
              {/* The action is real from frame 1 — never a skeleton bar, never
                  disabled on an FY gate (the directory is global; the backend
                  resolves any FY context the ledger needs itself). */}
              <Button title="Add Party" onPress={() => setFormOpen(true)} />
            </View>
            {/* §8.3: the search collapses as the records scroll up and
                reveals the moment the scroll reverses — the shared
                scroll-synchronized region (the query is never reset). */}
            <CollapsibleSearchRegion collapse={searchCollapse}>
              <View style={styles.searchBox} onLayout={searchCollapse.measure}>
                <Search size={16} color={TEXT_SECONDARY} />
                <TextInput
                  accessibilityLabel="Search by name or number"
                  value={searchInput}
                  onChangeText={setSearchInput}
                  placeholder="Search by name or number…"
                  placeholderTextColor={TEXT_DISABLED}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  onFocus={() => searchCollapse.setFocused(true)}
                  onBlur={() => searchCollapse.setFocused(false)}
                  style={styles.searchInput}
                />
              </View>
            </CollapsibleSearchRegion>
          </View>
        }
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={<ListStatusTail pagination={pagination} hasRows={parties.length > 0} />}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
        }
        keyboardShouldPersistTaps="handled"
      />

      {/* Add Party — the shared create sheet (the register's create flow).
          A saved party refreshes through the sheet's centralized semantic
          invalidation; nothing further is needed here. */}
      <PartyFormSheet
        visible={formOpen}
        onClose={() => setFormOpen(false)}
        onSuccess={() => setFormOpen(false)}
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
  header: {
    gap: SPACE.md,
    marginBottom: SPACE.sm,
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
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: withAlpha(INDIGO, 0.08),
  },
  avatarText: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: INDIGO,
  },
  rowMain: {
    flex: 1,
    gap: 2,
  },
  nameText: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  subText: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  addressText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
  skeletonAvatar: {
    borderRadius: 18,
  },
})
