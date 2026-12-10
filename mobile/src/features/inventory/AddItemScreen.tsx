// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AddItemScreen — the inventory creation form (the mobile mirror of the web
 * target's add-item form): the seven canonical device fields (Brand, Model,
 * IMEI, RAM/ROM, Color, Purchase price, Base selling price) validated
 * through the CORE contracts — the ONE contract the database enforces
 * (filterImeiInput prevents impossible characters as the user types,
 * acceptsRamRomInput rejects malformed RAM/ROM as entered, isValidImei /
 * isValidRamRom / parseMoney validate at save) — plus the duplicate-IMEI
 * pre-check (the exact-IMEI lookup: an IN-STOCK row with the same IMEI
 * blocks the entry).
 *
 * The submit posts the core's InventoryItemInput (the open financial year
 * is implied by the server; the backend rejects the insert when no year is
 * open), then the centralized semantic invalidation refreshes the
 * registers, and the screen navigates back honestly — the register visibly
 * shows the new device. Numeric keyboards everywhere, keyboard avoidance,
 * the unsaved-change confirmation on both back paths, ApiError surfacing
 * in the reserved error line.
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import { usePreventRemove } from 'expo-router'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED } from '@/theme/tokens'
import { ScreenHeader } from '@/components/ScreenHeader'
import { useSession } from '@/platform/session'
import { ApiError } from '@/platform/api/client'
import { confirmDialog } from '@/platform/confirm'
import { useFyReadOnly } from '@/features/fy-read-only'
import { invalidateInventory } from '@/features/invalidate'
import { Button } from '@/ui/Button'
import { EmptyState } from '@/ui/EmptyState'
import { Field } from '@/ui/Field'
import { ImeiField } from '@/ui/ImeiField'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { MoneyField } from '@/ui/MoneyField'
import { RamRomField } from '@/ui/RamRomField'
import { SectionHeading } from '@/ui/SectionHeading'
import {
  createInventoryItem,
  fetchInventoryByImei,
  isInventoryFormValid,
  validateInventoryForm,
  type InventoryFormErrors,
} from './api'

const EMPTY_FORM = {
  brand: '',
  model: '',
  imei: '',
  ram_rom: '',
  color: '',
  purchase_price: '',
  base_selling_price: '',
}

const CANCEL_COPY = {
  title: 'Discard this item?',
  message: 'The device has not been saved. Leaving now discards the entered details.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
}

export function AddItemScreen() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { state } = useSession()
  const fyReadOnly = useFyReadOnly()

  // ── The gating seam: creation needs a READY session and a non-read-only
  //    FY context (the same seam the sale editor honors). ─────────────────
  if (state === 'LOADING') {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Add Item" fallbackHref="/inventory" />
        <LoadingIndicator fullscreen label="Loading…" />
      </View>
    )
  }
  if (state !== 'READY' || fyReadOnly) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Add Item" fallbackHref="/inventory" />
        <View style={styles.unavailable}>
          <EmptyState
            title={fyReadOnly ? 'Creation is disabled in a closed financial year.' : 'Creation is unavailable for this account.'}
            description="Sign in with an authorized account to add stock."
          />
        </View>
      </View>
    )
  }

  return <AddItemForm />
}

function AddItemForm() {
  const router = useRouter()
  const queryClient = useQueryClient()

  // ── Form state (the canonical device fields) ───────────────────────────
  const [form, setForm] = useState(EMPTY_FORM)
  const [isSaving, setIsSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)
  const [touched, setTouched] = useState<Set<keyof InventoryFormErrors>>(new Set())
  const [imeiDuplicate, setImeiDuplicate] = useState(false)

  const setField = (field: keyof typeof EMPTY_FORM) => (value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }))
    if (field === 'imei') setImeiDuplicate(false)
  }
  const touch = (field: keyof InventoryFormErrors) => () =>
    setTouched((prev) => new Set(prev).add(field))
  // Untouched → quiet; blurred or after a Save attempt → the field's
  // validation renders inline (the app-wide interaction model).
  const show = (field: keyof InventoryFormErrors, error: string | null) =>
    touched.has(field) || attempted ? error : null

  const errors = useMemo(() => validateInventoryForm(form), [form])

  // ── Unsaved-change protection — both back paths (hardware, browser and
  //    the header's default Back) flow through the ONE removal-prevention
  //    intercept (expo-router SDK 58's contract): the blocked removal is
  //    held until the user confirms the discard, then the confirmed leave
  //    re-runs the blocked action.
  const dirty = (Object.keys(EMPTY_FORM) as (keyof typeof EMPTY_FORM)[]).some(
    (field) => form[field].trim() !== '',
  )
  const [leaveConfirmed, setLeaveConfirmed] = useState(false)
  usePreventRemove(dirty && !leaveConfirmed, ({ repeat }) => {
    void confirmDialog({ ...CANCEL_COPY, destructive: true }).then((discard) => {
      if (discard) {
        setLeaveConfirmed(true)
        repeat()
      }
    })
  })

  const handleSave = async () => {
    // Duplicate-submission protection: the saving state locks the submit.
    if (isSaving) return
    setAttempted(true)
    setSubmitError(null)
    setImeiDuplicate(false)
    if (!isInventoryFormValid(errors)) return

    setIsSaving(true)
    try {
      // Duplicate-IMEI pre-check: every row with this IMEI (any status, all
      // years); an IN-STOCK hit blocks the entry.
      const existing = await fetchInventoryByImei(form.imei.trim())
      if (existing.some((r) => r.status === 'in_stock')) {
        setImeiDuplicate(true)
        setIsSaving(false)
        return
      }
      // The server records the entry in the OPEN year (implied). The
      // backend rejects the insert if no open year exists.
      await createInventoryItem({
        brand: form.brand.trim(),
        model: form.model.trim(),
        imei: form.imei.trim(),
        ram_rom: form.ram_rom.trim(),
        color: form.color.trim(),
        purchase_price: Number(form.purchase_price),
        base_selling_price: Number(form.base_selling_price),
      })
      // Centralized semantic invalidation — the registers, the dashboard
      // sections and the alert counts converge.
      await invalidateInventory(queryClient)
      // Honest success navigation: back to the register, which now shows
      // the new device (its invalidation refetch is the visible outcome).
      if (router.canGoBack()) router.back()
      else router.navigate('/inventory')
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to add the item.')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <KeyboardAvoid style={styles.screen}>
      <ScreenHeader title="Add Item" fallbackHref="/inventory" />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card}>
          <SectionHeading
            title="Device"
            description="One row per physical device — the identity and economics of the acquisition."
          />
          <Field
            label="Brand"
            required
            value={form.brand}
            onChangeText={setField('brand')}
            onBlur={touch('brand')}
            error={show('brand', errors.brand)}
            placeholder="e.g. Apple"
            autoCapitalize="words"
          />
          <Field
            label="Model"
            required
            value={form.model}
            onChangeText={setField('model')}
            onBlur={touch('model')}
            error={show('model', errors.model)}
            placeholder="e.g. iPhone 15"
            autoCapitalize="words"
          />
          <ImeiField
            label="IMEI"
            required
            value={form.imei}
            onChangeText={setField('imei')}
            onBlur={touch('imei')}
            error={
              show('imei', errors.imei) ??
              ((touched.has('imei') || attempted) && imeiDuplicate
                ? 'This IMEI is already in stock.'
                : null)
            }
            placeholder="15-digit IMEI"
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
            placeholder="Black"
            autoCapitalize="words"
          />
          <MoneyField
            label="Purchase Price"
            required
            value={form.purchase_price}
            onChangeText={setField('purchase_price')}
            onBlur={touch('purchase_price')}
            error={show('purchase_price', errors.purchase_price)}
            placeholder="0.00"
          />
          <MoneyField
            label="Selling Price / MRP"
            required
            value={form.base_selling_price}
            onChangeText={setField('base_selling_price')}
            onBlur={touch('base_selling_price')}
            error={show('base_selling_price', errors.base_selling_price)}
            placeholder="0.00"
          />
        </View>

        {/* The reserved submit-error line — ApiError surfaces here (never
            a layout shift). */}
        <View style={styles.submitErrorRow}>
          {submitError != null ? (
            <Text accessibilityRole="alert" style={styles.submitError}>
              {submitError}
            </Text>
          ) : null}
        </View>

        <Button
          title="Save Item"
          onPress={() => void handleSave()}
          loading={isSaving}
          fullWidth
          accessibilityHint="Adds the device to your inventory"
        />
      </ScrollView>
    </KeyboardAvoid>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  unavailable: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: SPACE.lg,
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  card: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.xs,
  },
  submitErrorRow: {
    minHeight: FONT.caption + SPACE.sm,
    justifyContent: 'center',
  },
  submitError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  note: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
})
