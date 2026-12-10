// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * InventoryDetailSheet — the mobile device detail + edit surface (the web
 * target's View/Edit modal, mirrored): VIEW presents the device identity
 * with its status, specs, source and recorded prices; EDIT mirrors the web
 * contract exactly —
 *
 *  - a SOLD device's IDENTITY fields (brand, model, IMEI, RAM/ROM, color)
 *    are LOCKED as historical record; only the two prices can still be
 *    adjusted, with the web's explanatory note (changes never affect the
 *    linked sale record);
 *  - an IN-STOCK device edits every field, with the duplicate-IMEI
 *    pre-check (the exact-IMEI lookup, excluding this row itself, run
 *    only when the IMEI changed);
 *  - a historical (read-only) browse context hides Edit entirely — the
 *    register's FY filter echo carries readOnly, the same authority the
 *    web's useHistoricalFY provides;
 *  - validation composes the ONE core inventory form validator (the same
 *    contracts the database enforces).
 *
 * The submit PUTs the core InventoryItemInput through the SAME
 * inventoryItemPath the web binding uses, then the centralized semantic
 * invalidation refreshes the registers.
 */
import { useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { ImeiField } from '@/ui/ImeiField'
import { MoneyField } from '@/ui/MoneyField'
import { ModalSheet } from '@/ui/ModalSheet'
import { MoneyText } from '@/ui/MoneyText'
import { RamRomField } from '@/ui/RamRomField'
import { SectionHeading } from '@/ui/SectionHeading'
import { StatusBadge } from '@/ui/StatusBadge'
import { ApiError } from '@/platform/api/client'
import { invalidateInventory } from '@/features/invalidate'
import {
  fetchInventoryByImei,
  isInventoryFormValid,
  updateInventoryItem,
  validateInventoryForm,
  type InventoryFormErrors,
} from './api'
import type { InventoryItem } from '@fusion-one/core'

export interface InventoryDetailSheetProps {
  visible: boolean
  onClose: () => void
  /** The pressed register row. */
  item: InventoryItem | null
  /** The register's FY filter echo: a read-only (historical/closed)
   *  context hides Edit — the web's isHistorical guard, mirrored. */
  readOnly: boolean
}

const SOLD_LOCK_NOTE =
  'This item has been sold — its identity (brand, model, IMEI, specs, color) is locked as historical record. Only the prices can still be adjusted; changes never affect the linked sale record.'

export function InventoryDetailSheet({ visible, onClose, item, readOnly }: InventoryDetailSheetProps) {
  const queryClient = useQueryClient()
  const [editMode, setEditMode] = useState(false)
  const [form, setForm] = useState({ ...EMPTY })
  const [saving, setSaving] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [touched, setTouched] = useState<Set<keyof InventoryFormErrors>>(new Set())
  const [imeiDuplicate, setImeiDuplicate] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [savedNote, setSavedNote] = useState(false)

  const locked = item?.status === 'sold'
  const errors = useMemo(() => validateInventoryForm(form), [form])

  const openEdit = () => {
    if (!item) return
    setForm({
      brand: item.brand,
      model: item.model,
      imei: item.imei,
      ram_rom: item.ram_rom,
      color: item.color,
      purchase_price: String(item.purchase_price),
      base_selling_price: String(item.base_selling_price),
    })
    setAttempted(false)
    setTouched(new Set())
    setImeiDuplicate(false)
    setSubmitError(null)
    setEditMode(true)
  }

  const cancelEdit = () => {
    setEditMode(false)
    setSubmitError(null)
    setImeiDuplicate(false)
    setTouched(new Set())
    setAttempted(false)
  }

  const closeSheet = () => {
    if (saving) return
    setEditMode(false)
    setSavedNote(false)
    onClose()
  }

  const setField = (field: keyof typeof EMPTY) => (value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }))
    if (field === 'imei') setImeiDuplicate(false)
  }
  const touch = (field: keyof InventoryFormErrors) => () =>
    setTouched((prev) => new Set(prev).add(field))
  const show = (field: keyof InventoryFormErrors, error: string | null) =>
    touched.has(field) || attempted ? error : null

  const handleSave = async () => {
    if (!item || saving) return
    setAttempted(true)
    setSubmitError(null)
    setImeiDuplicate(false)
    if (!isInventoryFormValid(errors)) return

    setSaving(true)
    try {
      // The duplicate-IMEI pre-check — ONLY when the IMEI changed, and
      // excluding this row itself (the web edit handler's exact rule).
      const imei = form.imei.trim()
      if (imei !== item.imei) {
        const existing = await fetchInventoryByImei(imei)
        const dup = existing.find((r) => r.status === 'in_stock' && r.id !== item.id)
        if (dup) {
          setImeiDuplicate(true)
          touch('imei')()
          return
        }
      }
      await updateInventoryItem(item.id, {
        brand: form.brand.trim(),
        model: form.model.trim(),
        imei,
        ram_rom: form.ram_rom.trim(),
        color: form.color.trim(),
        purchase_price: Number(form.purchase_price),
        base_selling_price: Number(form.base_selling_price),
      })
      // Centralized semantic invalidation — the registers converge.
      await invalidateInventory(queryClient)
      setEditMode(false)
      setSavedNote(true)
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to save the item.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={closeSheet}>
      {item != null ? (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {!editMode ? (
            <View style={styles.viewWrap}>
              <View style={styles.identityCard}>
                <View style={styles.identityTextBlock}>
                  <Text style={styles.identityTitle}>
                    {item.brand} {item.model}
                  </Text>
                  <Text style={styles.identityImei}>{item.imei}</Text>
                  <Text style={styles.identitySpec}>
                    {[item.ram_rom, item.color].filter((v) => v !== '').join(' · ')}
                  </Text>
                </View>
                <StatusBadge tone={item.status === 'in_stock' ? 'ok' : 'neutral'}>
                  {item.status === 'in_stock' ? 'In Stock' : 'Sold'}
                </StatusBadge>
              </View>

              {savedNote ? <Text style={styles.savedNote}>Item updated.</Text> : null}

              <View style={styles.factCard}>
                <View style={styles.factBlock}>
                  <Text style={styles.factLabel}>Source</Text>
                  <Text style={styles.factValue}>
                    {item.source ? item.source.replace('_', ' ') : '—'}
                  </Text>
                </View>
                <View style={styles.factBlock}>
                  <Text style={styles.factLabel}>Status</Text>
                  <Text style={styles.factValue}>
                    {item.status === 'in_stock' ? 'Available in stock' : 'Sold'}
                  </Text>
                </View>
              </View>
              <View style={styles.factCard}>
                <View style={styles.factBlock}>
                  <Text style={styles.factLabel}>Purchase price</Text>
                  <MoneyText value={item.purchase_price} size="sm" tone="muted" />
                </View>
                <View style={styles.factBlock}>
                  <Text style={styles.factLabel}>Selling price</Text>
                  <MoneyText value={item.base_selling_price} size="sm" tone="muted" />
                </View>
              </View>

              <View style={styles.actionRow}>
                <View style={styles.actionStart}>
                  {!readOnly ? (
                    <Button title="Edit" variant="outline" onPress={openEdit} />
                  ) : null}
                </View>
                <Button title="Close" variant="outline" onPress={closeSheet} />
              </View>
            </View>
          ) : (
            <View style={styles.editWrap}>
              <SectionHeading
                title="Edit device"
                description={locked
                  ? 'Only the prices can be adjusted on a sold device.'
                  : 'The recorded identity and prices of this device.'}
              />
              {locked ? <Text style={styles.lockNote}>{SOLD_LOCK_NOTE}</Text> : null}
              <Field
                label="Brand"
                required={!locked}
                value={form.brand}
                onChangeText={setField('brand')}
                onBlur={touch('brand')}
                error={show('brand', errors.brand)}
                editable={!locked}
                placeholder="e.g. Apple"
                autoCapitalize="words"
              />
              <Field
                label="Model"
                required={!locked}
                value={form.model}
                onChangeText={setField('model')}
                onBlur={touch('model')}
                error={show('model', errors.model)}
                editable={!locked}
                placeholder="e.g. iPhone 15"
                autoCapitalize="words"
              />
              <ImeiField
                label="IMEI"
                required={!locked}
                value={form.imei}
                onChangeText={setField('imei')}
                onBlur={touch('imei')}
                error={
                  show('imei', errors.imei) ??
                  ((touched.has('imei') || attempted) && imeiDuplicate
                    ? 'This IMEI is already in stock.'
                    : null)
                }
                editable={!locked}
                placeholder="15-digit IMEI"
              />
              <RamRomField
                label="RAM / ROM"
                required={!locked}
                hint="Example: 12/256"
                value={form.ram_rom}
                onChangeText={setField('ram_rom')}
                onBlur={touch('ram_rom')}
                error={show('ram_rom', errors.ram_rom)}
                editable={!locked}
                placeholder="12/256"
              />
              <Field
                label="Color"
                required={!locked}
                value={form.color}
                onChangeText={setField('color')}
                onBlur={touch('color')}
                error={show('color', errors.color)}
                editable={!locked}
                placeholder="Black"
                autoCapitalize="words"
              />
              <MoneyField
                label="Purchase price"
                required
                value={form.purchase_price}
                onChangeText={setField('purchase_price')}
                onBlur={touch('purchase_price')}
                error={show('purchase_price', errors.purchase_price)}
                placeholder="0.00"
              />
              <MoneyField
                label="Selling price"
                required
                value={form.base_selling_price}
                onChangeText={setField('base_selling_price')}
                onBlur={touch('base_selling_price')}
                error={show('base_selling_price', errors.base_selling_price)}
                placeholder="0.00"
              />
              {submitError != null ? <Text style={styles.submitError}>{submitError}</Text> : null}
              <View style={styles.actionRow}>
                <View style={styles.actionStart}>
                  <Button
                    title="Cancel"
                    variant="outline"
                    onPress={cancelEdit}
                    disabled={saving}
                  />
                </View>
                <Button title="Save Changes" onPress={() => void handleSave()} loading={saving} />
              </View>
            </View>
          )}
        </ScrollView>
      ) : null}
    </ModalSheet>
  )
}

const EMPTY = {
  brand: '',
  model: '',
  imei: '',
  ram_rom: '',
  color: '',
  purchase_price: '',
  base_selling_price: '',
}

const styles = StyleSheet.create({
  scroll: {
    maxHeight: '80%',
  },
  content: {
    gap: SPACE.md,
    paddingBottom: SPACE.xl,
  },
  viewWrap: {
    gap: SPACE.md,
  },
  editWrap: {
    gap: SPACE.sm,
  },
  identityCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
  },
  identityTextBlock: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  identityTitle: {
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  identityImei: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontFamily: 'monospace',
  },
  identitySpec: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  factCard: {
    flexDirection: 'row',
    gap: SPACE.md,
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
  },
  factBlock: {
    flex: 1,
    gap: SPACE.xs,
  },
  factLabel: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_SECONDARY,
    textTransform: 'uppercase',
  },
  factValue: {
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
    textTransform: 'capitalize',
  },
  lockNote: {
    fontSize: FONT.caption,
    color: WARNING,
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    padding: SPACE.md,
  },
  savedNote: {
    fontSize: FONT.caption,
    color: TEXT_PRIMARY,
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.sm,
  },
  submitError: {
    fontSize: FONT.caption,
    color: DANGER,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    marginTop: SPACE.sm,
  },
  actionStart: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
})
