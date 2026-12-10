// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * TradeInSheet — the sale editor's trade-in entry form (the mobile
 * counterpart of the web editor's trade-in modal): the seven device/transaction
 * fields with the ONE shared core validator per field
 * (validateTradeInDeviceFields — identity required + strict IMEI + RAM/ROM
 * format + non-negative money; the optional MRP must parse when present)
 * and the duplicate-IMEI business check within the editor's list.
 *
 * The interaction model mirrors the app-wide contract: untouched fields
 * stay quiet, blurred fields validate, Save validates all — inline errors
 * render each entry next to its field.
 */
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import { validateTradeInDeviceFields, type TradeInDeviceFields, type TradeInDeviceErrors } from '@fusion-one/core'
import { FONT, SPACE, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { ImeiField } from '@/ui/ImeiField'
import { ModalSheet } from '@/ui/ModalSheet'
import { MoneyField } from '@/ui/MoneyField'
import { RamRomField } from '@/ui/RamRomField'

/** The editor's trade-in shape (the core's CreateTradeIn fields + the
 *  local row identity — the same shape the web editor's list carries). */
export interface TradeInItem extends TradeInDeviceFields {
  id: string
}

export interface TradeInSheetProps {
  visible: boolean
  onClose: () => void
  /** The editor's current trade-ins (the duplicate-IMEI check reads them). */
  existing: TradeInItem[]
  /** The row being edited, or null when adding. */
  editing: TradeInItem | null
  onSave: (item: TradeInItem) => void
}

const EMPTY_FORM: TradeInDeviceFields = {
  brand: '',
  model: '',
  imei: '',
  ram_rom: '',
  color: '',
  credit_value: '',
  mrp: '',
}

export function TradeInSheet({ visible, onClose, existing, editing, onSave }: TradeInSheetProps) {
  const [form, setForm] = useState<TradeInDeviceFields>(EMPTY_FORM)
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const [touched, setTouched] = useState<Set<keyof TradeInDeviceErrors>>(new Set())
  const [attempted, setAttempted] = useState(false)
  const [duplicateImei, setDuplicateImei] = useState(false)

  // Seed the form from the editing row (once per open — the same fresh
  // cycle the web modal resets to on every open).
  const seedKey = visible ? (editing?.id ?? 'new') : null
  if (seedKey !== loadedFor) {
    setLoadedFor(seedKey)
    setForm(editing ? { ...editing } : EMPTY_FORM)
    setTouched(new Set())
    setAttempted(false)
    setDuplicateImei(false)
  }

  const setField = (field: keyof TradeInDeviceFields) => (value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }))
    if (field === 'imei') setDuplicateImei(false)
  }
  const touch = (field: keyof TradeInDeviceErrors) => () =>
    setTouched((prev) => new Set(prev).add(field))
  // Untouched → quiet; blurred or after a Save attempt → the field's
  // validation renders inline.
  const show = (field: keyof TradeInDeviceErrors, error: string | null) =>
    touched.has(field) || attempted ? error : null

  const errors = validateTradeInDeviceFields(form)

  const handleSave = () => {
    setAttempted(true)
    setDuplicateImei(false)
    if (Object.values(errors).some(Boolean)) return

    const imei = form.imei.trim()
    // Only check duplicates against other rows of the list.
    const duplicate = existing.find((t) => t.imei === imei && t.id !== editing?.id)
    if (duplicate) {
      setDuplicateImei(true)
      return
    }
    onSave({
      ...form,
      imei,
      id: editing?.id ?? Math.random().toString(36).slice(2),
    })
    onClose()
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        {editing != null ? 'Edit Trade-In Device' : 'Add Trade-In Device'}
      </Text>

      <View style={styles.form}>
        <Field
          label="Brand"
          required
          value={form.brand}
          onChangeText={setField('brand')}
          onBlur={touch('brand')}
          error={show('brand', errors.brand)}
          placeholder="e.g. Samsung"
          autoCapitalize="words"
        />
        <Field
          label="Model"
          required
          value={form.model}
          onChangeText={setField('model')}
          onBlur={touch('model')}
          error={show('model', errors.model)}
          placeholder="e.g. Galaxy S21"
          autoCapitalize="words"
        />
        <ImeiField
          label="IMEI (15 digits)"
          required
          value={form.imei}
          onChangeText={setField('imei')}
          onBlur={touch('imei')}
          error={
            show('imei', errors.imei) ??
            ((touched.has('imei') || attempted) && duplicateImei
              ? 'This IMEI is already in the list.'
              : null)
          }
          placeholder="15 digit IMEI"
        />
        <RamRomField
          label="RAM / ROM"
          required
          hint="Example: 12/256"
          value={form.ram_rom}
          onChangeText={setField('ram_rom')}
          onBlur={touch('ram_rom')}
          error={show('ram_rom', errors.ram_rom)}
          placeholder="12/256"
        />
        <Field
          label="Color"
          required
          value={form.color}
          onChangeText={setField('color')}
          onBlur={touch('color')}
          error={show('color', errors.color)}
          placeholder="e.g. Phantom Gray"
          autoCapitalize="words"
        />
        <MoneyField
          label="Credit Value"
          required
          hint="Amount reduced from bill"
          value={form.credit_value}
          onChangeText={setField('credit_value')}
          onBlur={touch('credit_value')}
          error={show('credit_value', errors.credit_value)}
          placeholder="0.00"
        />
        <MoneyField
          label="Original MRP"
          hint="For showing exchange bonus to customer"
          value={form.mrp}
          onChangeText={setField('mrp')}
          onBlur={touch('mrp')}
          error={show('mrp', errors.mrp)}
          placeholder="0.00"
        />
      </View>

      <View style={styles.actions}>
        <Button title="Cancel" variant="outline" onPress={onClose} fullWidth />
        <Button
          title={editing != null ? 'Save Trade-In' : 'Add Trade-In'}
          onPress={handleSave}
          fullWidth
        />
      </View>
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  form: {
    gap: SPACE.xs,
  },
  actions: {
    flexDirection: 'row',
    gap: SPACE.md,
    paddingTop: SPACE.xs,
  },
  supporting: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
})
