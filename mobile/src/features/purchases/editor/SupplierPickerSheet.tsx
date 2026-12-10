// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SupplierPickerSheet — the purchase editor's supplier picker (the mobile
 * counterpart of the web editor's PartyCombobox in its supplier role): a
 * searchable sheet over the ranked canonical party search (GET
 * /api/parties/search — the shared core contract). The empty query is
 * BROWSE MODE (a name-ordered directory page); typing narrows per
 * keystroke-pause (one request per pause, never per keystroke). Selecting
 * sets the editor's supplier and closes.
 *
 * The "+ New Party" workflow of the web combobox is wired the same way: the
 * pinned action row opens the shared PartyFormSheet (create), and a
 * successful save selects the fresh party immediately.
 */
import { useState } from 'react'
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Plus, Search, UserRound } from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { PartyOptionRow } from '@fusion-one/core'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { ModalSheet } from '@/ui/ModalSheet'
import { formatPhoneDisplay } from '@fusion-one/core'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { invalidateParties } from '@/features/invalidate'
import { PartyFormSheet } from '@/features/parties/PartyFormSheet'
import { usePartySearch } from '@/features/parties/api'

export interface SupplierPickerSheetProps {
  visible: boolean
  onClose: () => void
  onSelect: (party: PartyOptionRow) => void
}

export function SupplierPickerSheet({ visible, onClose, onSelect }: SupplierPickerSheetProps) {
  const queryClient = useQueryClient()

  // The input is immediate; the query receives the debounced value.
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebouncedValue(query, 300)

  const searchQuery = usePartySearch(debouncedQuery, visible)
  const rows = searchQuery.data ?? []

  // The "+ New Party" workflow (the web combobox's pinned action row).
  const [partyFormOpen, setPartyFormOpen] = useState(false)

  const pick = (party: PartyOptionRow) => {
    onSelect(party)
    onClose()
  }

  const handleCreated = (party: { id: string; name: string; number?: string }) => {
    void invalidateParties(queryClient)
    setPartyFormOpen(false)
    // Select the fresh party immediately (the web combobox's onSuccess
    // sets the value from the created row).
    pick({ id: party.id, name: party.name, number: party.number ?? null })
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Supplier
      </Text>
      <View style={styles.searchBox}>
        <Search size={16} color={TEXT_SECONDARY} />
        <TextInput
          accessibilityLabel="Search suppliers"
          value={query}
          onChangeText={setQuery}
          placeholder="Search supplier…"
          placeholderTextColor={TEXT_DISABLED}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          autoFocus={visible}
          style={styles.searchInput}
        />
      </View>

      {/* The ranked results (browse mode while the query is empty). */}
      {searchQuery.isLoading ? (
        <LoadingIndicator center label="Loading suppliers…" />
      ) : searchQuery.isError ? (
        <Text style={styles.stateText}>Couldn&apos;t load suppliers. Check your connection and try again.</Text>
      ) : rows.length === 0 ? (
        <Text style={styles.stateText}>
          {debouncedQuery.trim() !== '' ? 'No suppliers match this search.' : 'No suppliers yet — create the first one below.'}
        </Text>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(row) => row.id}
          style={styles.list}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <PartyRow
              key={item.id}
              title={item.name}
              subtitle={item.number != null ? formatPhoneDisplay(item.number) : null}
              onPick={() => pick(item)}
            />
          )}
        />
      )}

      {/* The pinned "+ New Party" action row (the combobox's workflow). */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="New party"
        accessibilityHint="Opens the create-party sheet"
        onPress={() => setPartyFormOpen(true)}
        style={({ pressed }) => [styles.newRow, pressed && styles.rowPressed]}
      >
        <Plus size={16} color={TEXT_PRIMARY} />
        <Text style={styles.newRowLabel}>New Party</Text>
      </Pressable>

      <PartyFormSheet
        visible={partyFormOpen}
        onClose={() => setPartyFormOpen(false)}
        onSuccess={handleCreated}
      />
    </ModalSheet>
  )
}

/** One candidate row. */
function PartyRow({
  title,
  subtitle,
  onPick,
}: {
  title: string
  subtitle: string | null
  onPick: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Select ${title}`}
      onPress={onPick}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <UserRound size={16} color={TEXT_SECONDARY} />
      <View style={styles.rowTextBlock}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {title}
        </Text>
        {subtitle != null ? (
          <Text numberOfLines={1} style={styles.rowSubtitle}>
            {subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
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
  list: {
    flexGrow: 0,
  },
  row: {
    minHeight: TOUCH_TARGET_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    paddingHorizontal: SPACE.sm,
  },
  rowPressed: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.sm,
  },
  rowTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  rowSubtitle: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  newRow: {
    minHeight: TOUCH_TARGET_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingHorizontal: SPACE.sm,
  },
  newRowLabel: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  stateText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    paddingVertical: SPACE.lg,
  },
})
