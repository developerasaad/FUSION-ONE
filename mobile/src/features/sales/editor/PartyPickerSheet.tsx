// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartyPickerSheet — the sale editor's customer picker (the mobile
 * counterpart of the web editor's PartyCombobox): a searchable sheet over
 * the ranked canonical party search (GET /api/parties/search — the shared
 * core contract). The empty query is BROWSE MODE (a name-ordered directory
 * page); typing narrows per keystroke-pause (one request per pause, never
 * per keystroke). Selecting sets the editor's customer and closes.
 *
 * HONEST SEAM: creating a new party from the picker (the web combobox's
 * "+ New Party" workflow) is a later mobile batch — the sheet states that
 * plainly instead of offering a fake control.
 */
import { useState } from 'react'
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Search, UserRound } from 'lucide-react-native'

import type { PartyOptionRow } from '@fusion-one/core'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { ModalSheet } from '@/ui/ModalSheet'
import { formatPhoneDisplay } from '@fusion-one/core'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { usePartySearch } from '@/features/parties/api'

export interface PartyPickerSheetProps {
  visible: boolean
  onClose: () => void
  onSelect: (party: PartyOptionRow) => void
}

export function PartyPickerSheet({ visible, onClose, onSelect }: PartyPickerSheetProps) {
  // The input is immediate; the query receives the debounced value.
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebouncedValue(query, 300)

  const searchQuery = usePartySearch(debouncedQuery, visible)
  const rows = searchQuery.data ?? []

  const pick = (party: PartyOptionRow) => {
    onSelect(party)
    onClose()
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Customer
      </Text>
      <View style={styles.searchBox}>
        <Search size={16} color={TEXT_SECONDARY} />
        <TextInput
          accessibilityLabel="Search customers"
          value={query}
          onChangeText={setQuery}
          placeholder="Search customer…"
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
        <LoadingIndicator center label="Loading customers…" />
      ) : searchQuery.isError ? (
        <Text style={styles.stateText}>Couldn&apos;t load customers. Check your connection and try again.</Text>
      ) : rows.length === 0 ? (
        <Text style={styles.stateText}>
          {debouncedQuery.trim() !== '' ? 'No customers match this search.' : 'No customers yet.'}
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

      {/* The honest new-party seam — the creation workflow is a later
          batch; no fake control. */}
      <Text style={styles.seamNote}>Creating a new customer arrives in a later batch.</Text>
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
  stateText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    paddingVertical: SPACE.lg,
  },
  seamNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
    paddingBottom: SPACE.sm,
  },
})
