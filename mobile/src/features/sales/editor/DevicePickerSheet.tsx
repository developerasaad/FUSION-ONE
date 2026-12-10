// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * DevicePickerSheet — the sale editor's stock picker: a searchable sheet
 * over the ONE canonical ranked inventory search (GET /api/inventory/search,
 * the in-stock scope — the same contract every stock picker in the product
 * consumes; the browser never downloads the inventory table to filter it
 * locally). Debounced per keystroke-pause; devices already on the invoice
 * are excluded client-side so the cache stays stable while the selection
 * changes. Selecting adds the device at its listed base selling price (the
 * editable provisional price the web editor seeds too).
 */
import { useState } from 'react'
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Search, Smartphone } from 'lucide-react-native'

import { BORDER, FONT, RADIUS, SPACE, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { ModalSheet } from '@/ui/ModalSheet'
import { formatMoney } from '@fusion-one/core'
import { useDebouncedValue } from '@/features/use-debounced-value'
import { useInventorySearch, type InventorySearchRow } from '@/features/inventory/api'

export interface DevicePickerSheetProps {
  visible: boolean
  onClose: () => void
  /** Device ids already on the invoice (excluded from the results). */
  excludeIds: string[]
  onSelect: (device: InventorySearchRow) => void
}

export function DevicePickerSheet({ visible, onClose, excludeIds, onSelect }: DevicePickerSheetProps) {
  // The input is immediate; the ranked search receives the debounced value.
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebouncedValue(query, 250)

  const search = useInventorySearch(debouncedQuery, {
    status: 'in_stock',
    limit: 10,
    excludeIds,
    enabled: visible,
  })

  const pick = (device: InventorySearchRow) => {
    onSelect(device)
    onClose()
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Add device
      </Text>
      <View style={styles.searchBox}>
        <Search size={16} color={TEXT_SECONDARY} />
        <TextInput
          accessibilityLabel="Search available stock"
          value={query}
          onChangeText={setQuery}
          placeholder="Search stock by IMEI, brand or model…"
          placeholderTextColor={TEXT_DISABLED}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          autoFocus={visible}
          style={styles.searchInput}
        />
      </View>

      {/* The ranked in-stock results (typing never flickers — the cached
          previous results stay while the next fetch is in flight). */}
      {search.isSearching ? (
        <LoadingIndicator center label="Searching stock…" />
      ) : search.isError ? (
        <Text style={styles.stateText}>Couldn&apos;t search stock. Check your connection and try again.</Text>
      ) : search.rows.length === 0 ? (
        <Text style={styles.stateText}>
          {debouncedQuery.trim() !== ''
            ? 'No available stock matches this search.'
            : 'Type to search your available stock.'}
        </Text>
      ) : (
        <FlatList
          data={search.rows}
          keyExtractor={(row) => row.id}
          style={styles.list}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <DeviceRow
              title={`${item.brand} ${item.model}`}
              subtitle={[item.imei, item.ram_rom ?? null, item.color ?? null]
                .filter((v): v is string => v != null && v !== '')
                .join(' · ')}
              price={item.base_selling_price}
              onPick={() => pick(item)}
            />
          )}
        />
      )}
    </ModalSheet>
  )
}

/** One in-stock candidate row: the device identity + the listed price. */
function DeviceRow({
  title,
  subtitle,
  price,
  onPick,
}: {
  title: string
  subtitle: string
  price: number
  onPick: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Add ${title}, ${subtitle}, listed at ${formatMoney(price)} rupees`}
      onPress={onPick}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <Smartphone size={16} color={TEXT_SECONDARY} />
      <View style={styles.rowTextBlock}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {title}
        </Text>
        <Text numberOfLines={1} style={styles.rowSubtitle}>
          {subtitle}
        </Text>
      </View>
      <Text numberOfLines={1} style={styles.rowPrice}>
        ₹{formatMoney(price)}
      </Text>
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
    flex: 1,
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
    fontVariant: ['tabular-nums'],
  },
  rowPrice: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  stateText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    paddingVertical: SPACE.lg,
  },
})
