// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ExistingDeviceSheet — the existing-device picker of the purchase editor
 * (the mobile counterpart of the web editor's ExistingDevicePickerModal;
 * Inventory-to-Purchase integration, migration 0020).
 *
 * Lists devices from the WHOLE current stock (global scope, migration 0022
 * — acquisition year does not matter) whose acquisition has never been
 * recorded on a supplier bill (in stock OR already sold — the eligible set
 * comes from the ONE database-authoritative endpoint,
 * /api/inventory/purchase-eligibility). Selecting a device appends an
 * existing-device line to the purchase; the sheet stays open so several
 * devices can be added in one visit, and already-selected devices disappear
 * from the list. The search filters the loaded eligible set locally (the
 * web modal's exact behavior).
 */
import { useMemo, useState } from 'react'
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Search, Smartphone } from 'lucide-react-native'

import type { PurchaseEligibleItem } from '@fusion-one/core'
import { formatMoney } from '@fusion-one/core'
import { BORDER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { ModalSheet } from '@/ui/ModalSheet'
import { StatusBadge } from '@/ui/StatusBadge'
import { withAlpha } from '@/ui/color'
import { usePurchaseEligibleItems } from '../api'

export interface ExistingDeviceSheetProps {
  visible: boolean
  onClose: () => void
  /** Devices already on the purchase bill — hidden from the list. */
  excludeIds: string[]
  onSelect: (device: PurchaseEligibleItem) => void
}

export function ExistingDeviceSheet({ visible, onClose, excludeIds, onSelect }: ExistingDeviceSheetProps) {
  const [query, setQuery] = useState('')

  const eligibleQuery = usePurchaseEligibleItems(visible)
  const devices = eligibleQuery.data ?? []

  const excluded = useMemo(() => new Set(excludeIds), [excludeIds])
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return devices
      .filter((d) => !excluded.has(d.id))
      .filter((d) => {
        if (!q) return true
        const haystack = `${d.brand} ${d.model} ${d.imei} ${d.ram_rom ?? ''} ${d.color ?? ''}`.toLowerCase()
        return haystack.includes(q)
      })
  }, [devices, excluded, query])

  const pick = (device: PurchaseEligibleItem) => {
    // The sheet stays open for multi-add (the web modal's behavior).
    onSelect(device)
  }

  const emptyText = eligibleQuery.isLoading
    ? ''
    : eligibleQuery.isError
      ? "Couldn't load the eligible devices. Check your connection and try again."
      : devices.length === 0
        ? 'No eligible devices in the whole current stock.'
        : excludeIds.length >= devices.length
          ? 'All eligible devices are already on this bill.'
          : 'No matching devices.'

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Add Existing Device
      </Text>
      <Text style={styles.support}>
        Devices whose acquisition is not yet recorded on any supplier bill — in stock or already sold.
      </Text>
      <View style={styles.searchBox}>
        <Search size={16} color={TEXT_SECONDARY} />
        <TextInput
          accessibilityLabel="Search by brand, model or IMEI"
          value={query}
          onChangeText={setQuery}
          placeholder="Search by brand, model or IMEI…"
          placeholderTextColor={TEXT_DISABLED}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={styles.searchInput}
        />
      </View>

      {eligibleQuery.isLoading ? (
        <LoadingIndicator center label="Loading eligible devices…" />
      ) : eligibleQuery.isError ? (
        <View style={styles.stateBlock}>
          <Text style={styles.stateText}>{emptyText}</Text>
          <Button
            title="Try again"
            variant="outline"
            onPress={() => void eligibleQuery.refetch()}
          />
        </View>
      ) : rows.length === 0 ? (
        <Text style={styles.stateText}>{emptyText}</Text>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(row) => row.id}
          style={styles.list}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Add ${item.brand} ${item.model}, recorded cost ${formatMoney(item.purchase_price)} rupees`}
              onPress={() => pick(item)}
              style={({ pressed }) => [styles.deviceRow, pressed && styles.rowPressed]}
            >
              <View style={styles.deviceIconWrap}>
                <Smartphone size={16} color={TEXT_SECONDARY} />
              </View>
              <View style={styles.deviceTextBlock}>
                <Text numberOfLines={1} style={styles.deviceTitle}>
                  {item.brand} {item.model}
                </Text>
                <Text numberOfLines={1} style={styles.deviceSpec}>
                  {item.imei}
                </Text>
                <Text numberOfLines={1} style={styles.deviceSpec}>
                  {[item.ram_rom, item.color].filter(Boolean).join(' · ') || '—'}
                </Text>
              </View>
              <View style={styles.deviceRight}>
                <Text style={styles.deviceCost}>₹{formatMoney(item.purchase_price)}</Text>
                <Text style={styles.deviceCostCaption}>recorded cost</Text>
                <StatusBadge tone={item.status === 'in_stock' ? 'ok' : 'neutral'}>
                  {item.status === 'in_stock' ? 'In Stock' : 'Sold'}
                </StatusBadge>
              </View>
            </Pressable>
          )}
        />
      )}

      {/* Done — the multi-add visit closes explicitly (the web modal's
          footer action). */}
      <Button title="Done" variant="outline" onPress={onClose} fullWidth />
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  support: {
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
  list: {
    flexGrow: 0,
  },
  deviceRow: {
    minHeight: TOUCH_TARGET_MIN + 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
  },
  rowPressed: {
    backgroundColor: withAlpha(SUCCESS, 0.06),
    borderColor: withAlpha(SUCCESS, 0.3),
  },
  deviceIconWrap: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.04),
    borderRadius: RADIUS.sm,
  },
  deviceTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  deviceTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  deviceSpec: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  deviceRight: {
    alignItems: 'flex-end',
    gap: SPACE.xs,
  },
  deviceCost: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  deviceCostCaption: {
    fontSize: 10,
    color: TEXT_DISABLED,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  stateText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    paddingVertical: SPACE.lg,
  },
  stateBlock: {
    alignItems: 'center',
    gap: SPACE.sm,
    paddingVertical: SPACE.lg,
  },
})
