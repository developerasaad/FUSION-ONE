// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * ProformaEditor — the mobile quotation editor (§54: the FULL-SCREEN
 * editor — the pushed routes /proformas/new and /proformas/[id]/edit; the
 * behavioral reference is the web target's shared ProformaEditor). Vertical
 * sections:
 *
 *   Transaction  — the business date + the customer (the ranked party
 *                  search sheet over the parties contracts);
 *   Quoted Items  — REAL in-stock devices quoted at their snapshot prices
 *                  (the ONE canonical ranked stock search, each line's
 *                  editable quoted price, removal; legacy free-text lines
 *                  of an edited quotation load UNMAPPED and require an
 *                  explicit device selection before saving);
 *   Trade-Ins     — the PROPOSED trade-ins: free-text commercial proposals
 *                  (description, qty, estimated credit) — no inventory
 *                  identity is fabricated before the device is actually
 *                  received at conversion;
 *   sticky bar     — the live provisional grand total + the submit.
 *
 * THE PROVISIONAL MATH mirrors the web editor exactly (the backend totals
 * are authoritative on submit — the editor's figures are UX only):
 *   subtotal       = Σ Number(rate) || 0
 *   tradeInCredit  = Σ (qty === '' ? 1 : Number(qty) || 0) × (Number(rate) || 0)
 *   finalTotal     = max(0, subtotal − (Number(discount) || 0) − tradeInCredit)
 *
 * EDITOR DISCIPLINE: numeric keyboards for every numeric field, keyboard
 * avoidance, the unsaved-change confirmation on BOTH the hardware/browser
 * back and the header's Back (the ONE removal-prevention intercept), and
 * duplicate-submission protection (the saving state locks the submit).
 *
 * GATING (the seam, wired): the editor gates on the live session (state
 * READY) and the FY read-only seam (useFyReadOnly — the explicit
 * historical FY context: while the user deliberately browses a closed
 * year, this editor disables through the same seam). A quotation never
 * moves money, inventory or accounting — the create/update RPCs stay the
 * authoritative validation.
 */
import { useMemo, useState } from 'react'
import { usePreventRemove } from 'expo-router'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Plus, RefreshCcw, Trash2, UserRound } from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'

import { parseMoney } from '@fusion-one/core'
import { formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import { ScreenHeader } from '@/components/ScreenHeader'
import { useSession } from '@/platform/session'
import { confirmDialog } from '@/platform/confirm'
import { useFyReadOnly } from '@/features/fy-read-only'
import { DateField, ISO_DATE_INVALID, isIsoDateShape } from '@/ui/DateField'
import { Button } from '@/ui/Button'
import { EmptyState } from '@/ui/EmptyState'
import { Field } from '@/ui/Field'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { MoneyField } from '@/ui/MoneyField'
import { MoneyText } from '@/ui/MoneyText'
import { SectionHeading } from '@/ui/SectionHeading'
import { withAlpha } from '@/ui/color'
import { DevicePickerSheet } from '@/features/sales/editor/DevicePickerSheet'
import { PartyPickerSheet } from '@/features/sales/editor/PartyPickerSheet'
import { INVENTORY_SEARCH_KEY } from '@fusion-one/core'

// ── The editor's draft vocabulary (the web editor's exact shapes) ────────────

/** A quoted line under construction. Legacy free-text lines (edit mode)
 *  start unmapped and require an explicit device selection. */
export interface QuotedItemDraft {
  key: string
  inventory_item_id: string | null
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  base_selling_price: string
  rate: string
  /** Legacy free-text line being re-quoted (edit mode only). */
  legacyDescription?: string
}

/** A proposed trade-in line (free-text commercial proposal). */
export interface ProposedTradeInDraft {
  key: string
  description: string
  qty: string
  rate: string
}

export interface ProformaEditorSubmit {
  partyId: string
  date: string
  discount: number
  items: Array<{ inventory_item_id: string; rate: number }>
  tradeIns: Array<{ description: string; qty: number | null; rate: number }>
}

export interface ProformaEditorInitial {
  partyId: string
  partyName: string | null
  date: string
  discount: string
  items: QuotedItemDraft[]
  tradeIns: ProposedTradeInDraft[]
}

export interface ProformaEditorProps {
  mode: 'create' | 'edit'
  /** The ScreenHeader title (the parent owns the loaded bill number). */
  headerTitle: string
  /** Where Back goes when there is no history (a deep-linked surface). */
  fallbackHref: string
  /** The edit-mode seed (a fresh remount applies it exactly once). */
  initial?: ProformaEditorInitial
  /** True while the parent's save mutation is in flight. */
  isSaving: boolean
  /** The parent's save failure (ApiError surface — rendered in the
   *  reserved submit-error line, never a layout shift). */
  submitError?: string | null
  submitLabel: string
  onSubmit: (value: ProformaEditorSubmit) => void
}

const CANCEL_COPY = {
  title: 'Discard this quotation?',
  message: 'The quotation has not been saved. Leaving now discards the entered details.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
}

const tradeInAmount = (ti: ProposedTradeInDraft) =>
  (ti.qty.trim() === '' ? 1 : Number(ti.qty) || 0) * (Number(ti.rate) || 0)

export function ProformaEditor({
  mode,
  headerTitle,
  fallbackHref,
  initial,
  isSaving,
  submitError = null,
  submitLabel,
  onSubmit,
}: ProformaEditorProps) {
  const queryClient = useQueryClient()
  const { state } = useSession()
  const fyReadOnly = useFyReadOnly()

  // ── The gating seam: saving needs a READY session (role never gates
  //    creation — the backend remains the enforcement boundary) and a
  //    non-read-only FY context. ──────────────────────────────────────
  if (state === 'LOADING') {
    return (
      <View style={styles.screen}>
        <ScreenHeader title={headerTitle} fallbackHref={fallbackHref} />
        <LoadingIndicator fullscreen label="Loading…" />
      </View>
    )
  }
  if (state !== 'READY' || fyReadOnly) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title={headerTitle} fallbackHref={fallbackHref} />
        <View style={styles.unavailable}>
          <EmptyState
            title={fyReadOnly ? 'Creation is disabled in a closed financial year.' : 'Creation is unavailable for this account.'}
            description="Sign in with an authorized account to record quotations."
          />
        </View>
      </View>
    )
  }

  // The edit-mode seed gates the editor: while the editable representation
  // pends, the surface states it honestly (never a fabricated empty form).
  if (mode === 'edit' && initial == null) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title={headerTitle} fallbackHref={fallbackHref} />
        <LoadingIndicator fullscreen label="Loading the quotation…" />
      </View>
    )
  }

  return (
    <ProformaEditorForm
      mode={mode}
      headerTitle={headerTitle}
      fallbackHref={fallbackHref}
      initial={initial}
      isSaving={isSaving}
      submitError={submitError}
      submitLabel={submitLabel}
      onSubmit={onSubmit}
      refreshStock={() => void queryClient.invalidateQueries({ queryKey: INVENTORY_SEARCH_KEY })}
    />
  )
}

// ── The form ─────────────────────────────────────────────────────────────────

interface ProformaEditorFormProps extends ProformaEditorProps {
  refreshStock: () => void
}

function ProformaEditorForm({
  mode,
  headerTitle,
  fallbackHref,
  initial,
  isSaving,
  submitError,
  submitLabel,
  onSubmit,
  refreshStock,
}: ProformaEditorFormProps) {
  // ── Form state (the web editor's exact field set, seeded at mount) ───
  const [date, setDate] = useState(initial?.date ?? '')
  const [partyId, setPartyId] = useState(initial?.partyId ?? '')
  const [partyName, setPartyName] = useState<string | null>(initial?.partyName ?? null)
  const [discount, setDiscount] = useState(initial?.discount ?? '')
  const [items, setItems] = useState<QuotedItemDraft[]>(initial?.items ?? [])
  const [tradeIns, setTradeIns] = useState<ProposedTradeInDraft[]>(initial?.tradeIns ?? [])
  const [attempted, setAttempted] = useState(false)
  const [touched, setTouched] = useState<Set<string>>(new Set())

  // The picker sheets. `mappingKey` targets a legacy line being mapped
  // (null = adding a fresh quoted line).
  const [partySheetOpen, setPartySheetOpen] = useState(false)
  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false)
  const [mappingKey, setMappingKey] = useState<string | null>(null)

  // Default the date to TODAY (no FY-range clamp — the backend validates
  // the date against the resolved open year authoritatively), applied
  // DURING RENDER so the first painted frame carries it.
  const todayISO = useMemo(() => new Date().toISOString().split('T')[0], [])
  if (!date) {
    setDate(todayISO)
  }

  // ── The provisional math (the web editor's exact derivations; the
  //    backend totals are authoritative on submit) ──────────────────────
  const subtotal = useMemo(
    () => items.reduce((acc, item) => acc + (Number(item.rate) || 0), 0),
    [items],
  )
  const totalTradeInCredit = useMemo(
    () => tradeIns.reduce((acc, ti) => acc + tradeInAmount(ti), 0),
    [tradeIns],
  )
  const finalTotal = useMemo(
    () => Math.max(0, subtotal - (Number(discount) || 0) - totalTradeInCredit),
    [subtotal, discount, totalTradeInCredit],
  )

  // ── Validation (per field, the web editor's exact copy; the create/update
  //    RPCs stay the authoritative transaction-layer checks) ────────────
  const unmappedLegacy = items.filter((i) => !i.inventory_item_id)
  const errors = useMemo(
    () => ({
      customer: partyId ? null : 'Select a customer.',
      items: items.filter((i) => i.inventory_item_id).length === 0
        ? 'Add at least one product before saving the quotation.'
        : null,
      legacy: unmappedLegacy.length > 0
        ? 'Select the device being quoted for every line before saving.'
        : null,
      date: !date ? 'Date is required.' : !isIsoDateShape(date) ? ISO_DATE_INVALID : null,
      discount: discount.trim() !== '' && parseMoney(discount) === null
        ? 'Enter a valid discount amount.'
        : null,
      tradeIns: tradeIns.map((t) => ({
        qty: t.qty.trim() !== '' && parseMoney(t.qty, { integer: true, min: 1 }) === null
          ? 'Enter a whole number of at least 1.'
          : null,
        rate: t.rate.trim() !== '' && parseMoney(t.rate) === null
          ? 'Enter a valid credit amount.'
          : null,
      })),
    }),
    [partyId, items, unmappedLegacy.length, date, discount, tradeIns],
  )
  const hasErrors =
    !!errors.customer || !!errors.items || !!errors.legacy || !!errors.date || !!errors.discount
    || errors.tradeIns.some((t) => t.qty || t.rate)

  const show = (error: string | null, field: string) =>
    touched.has(field) || attempted ? error : null
  const touch = (field: string) => setTouched((prev) => new Set(prev).add(field))

  // ── Unsaved-change protection ──────────────────────────────────────────
  const dirty =
    initial != null
      ? partyId !== initial.partyId ||
        date !== initial.date ||
        discount !== initial.discount ||
        items.length !== initial.items.length ||
        items.some((item, idx) => {
          const src = initial.items[idx]
          return (
            src == null ||
            src.inventory_item_id !== item.inventory_item_id ||
            src.rate !== item.rate
          )
        }) ||
        tradeIns.length !== initial.tradeIns.length ||
        tradeIns.some((ti, idx) => {
          const src = initial.tradeIns[idx]
          return (
            src == null ||
            src.description !== ti.description ||
            src.qty !== ti.qty ||
            src.rate !== ti.rate
          )
        })
      : partyId !== '' || items.length > 0 || tradeIns.length > 0 || discount.trim() !== ''
  const [leaveConfirmed, setLeaveConfirmed] = useState(false)

  const confirmDiscard = (): Promise<boolean> =>
    confirmDialog({ ...CANCEL_COPY, destructive: true })

  // The hardware/browser back intercept (the blocked removal is held until
  // the user confirms the discard, then the confirmed leave re-runs the
  // blocked action; the header's default Back flows through the same
  // intercept).
  usePreventRemove(dirty && !leaveConfirmed, ({ repeat }) => {
    void confirmDiscard().then((discard) => {
      if (discard) {
        setLeaveConfirmed(true)
        repeat()
      }
    })
  })

  // ── Handlers ────────────────────────────────────────────────────────────
  const mappedIds = items
    .filter((i) => i.inventory_item_id != null)
    .map((i) => i.inventory_item_id!)

  const addDevice = (device: {
    id: string
    brand: string
    model: string
    imei: string
    ram_rom: string | null
    color: string | null
    base_selling_price: number
  }) => {
    setItems((prev) => [
      ...prev,
      {
        key: Math.random().toString(36).slice(2),
        inventory_item_id: device.id,
        brand: device.brand,
        model: device.model,
        imei: device.imei,
        ram_rom: device.ram_rom ?? '',
        color: device.color ?? '',
        base_selling_price: String(device.base_selling_price),
        rate: String(device.base_selling_price),
      },
    ])
  }

  const mapLegacyDevice = (
    key: string,
    device: {
      id: string
      brand: string
      model: string
      imei: string
      ram_rom: string | null
      color: string | null
      base_selling_price: number
    },
  ) => {
    setItems((prev) =>
      prev.map((item) =>
        item.key === key
          ? {
              ...item,
              inventory_item_id: device.id,
              brand: device.brand,
              model: device.model,
              imei: device.imei,
              ram_rom: device.ram_rom ?? '',
              color: device.color ?? '',
              base_selling_price: String(device.base_selling_price),
            }
          : item,
      ),
    )
  }

  const updateItemRate = (key: string, rate: string) => {
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, rate } : i)))
  }
  const removeItem = (key: string) => {
    setItems((prev) => prev.filter((i) => i.key !== key))
  }

  const updateTradeIn = (key: string, patch: Partial<ProposedTradeInDraft>) => {
    setTradeIns((prev) => prev.map((t) => (t.key === key ? { ...t, ...patch } : t)))
  }
  const removeTradeIn = (key: string) => {
    setTradeIns((prev) => prev.filter((t) => t.key !== key))
  }
  const addTradeIn = () => {
    setTradeIns((prev) => [
      ...prev,
      { key: Math.random().toString(36).slice(2), description: '', qty: '1', rate: '' },
    ])
  }

  const handleSubmit = () => {
    // Validate the complete form: show every error inline (the app-wide
    // interaction model). Duplicate-submission protection: the parent's
    // saving state locks the submit.
    if (isSaving) return
    setAttempted(true)
    if (hasErrors) return

    const validItems = items.filter((i) => i.inventory_item_id)
    const validTradeIns = tradeIns.filter((t) => t.description.trim() !== '')
    onSubmit({
      partyId,
      date,
      discount: Number(discount) || 0,
      items: validItems.map((i) => ({
        inventory_item_id: i.inventory_item_id!,
        rate: Number(i.rate) || 0,
      })),
      tradeIns: validTradeIns.map((t) => ({
        description: t.description.trim(),
        qty: t.qty.trim() === '' ? null : Number(t.qty),
        rate: Number(t.rate) || 0,
      })),
    })
  }

  return (
    <KeyboardAvoid style={styles.screen}>
      <ScreenHeader title={headerTitle} fallbackHref={fallbackHref} />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* ── Transaction — the date + the customer ─────────────────────── */}
        <View style={styles.card}>
          <SectionHeading title="Transaction" />
          <DateField
            label="Date"
            required
            value={date}
            onChangeText={(v) => {
              setDate(v)
              touch('date')
            }}
            error={show(errors.date, 'date')}
            placeholder="YYYY-MM-DD"
          />
          {/* The customer picker row — the ranked party search sheet. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Customer: ${partyName ?? 'not selected'}`}
            accessibilityHint="Opens the customer search"
            onPress={() => setPartySheetOpen(true)}
            style={({ pressed }) => [styles.pickerRow, pressed && styles.pickerRowPressed]}
          >
            <UserRound size={ICON_SIZE.sm} color={TEXT_SECONDARY} />
            <View style={styles.pickerRowTextBlock}>
              <Text style={styles.pickerRowLabel}>Customer</Text>
              <Text
                numberOfLines={1}
                style={[styles.pickerRowValue, partyName == null && styles.pickerRowPlaceholder]}
              >
                {partyName ?? 'Search customer…'}
              </Text>
            </View>
            <Plus size={ICON_SIZE.sm} color={TEXT_DISABLED} />
          </Pressable>
          {show(errors.customer, 'customer') != null ? (
            <Text accessibilityRole="alert" style={styles.inlineError}>
              {errors.customer}
            </Text>
          ) : null}
        </View>

        {/* ── Quoted Items — the stock picker + the editable quoted
                prices; legacy lines require their device selection ─────── */}
        <View style={styles.card}>
          <SectionHeading
            title="Quoted Items"
            description="Real in-stock devices at their quoted prices"
            action={
              <View style={styles.itemHeadingActions}>
                <Button
                  title="Refresh"
                  variant="outline"
                  onPress={refreshStock}
                  icon={RefreshCcw}
                  accessibilityLabel="Refresh stock"
                />
                <Button
                  title="Add device"
                  variant="outline"
                  onPress={() => {
                    setMappingKey(null)
                    setDeviceSheetOpen(true)
                  }}
                />
              </View>
            }
          />
          {items.length === 0 ? (
            <View style={styles.emptyItems}>
              <Text style={styles.emptyItemsText}>
                No items quoted yet. Search your stock to add phones to this quotation.
              </Text>
              {show(errors.items, 'items') != null ? (
                <Text accessibilityRole="alert" style={styles.inlineError}>
                  {errors.items}
                </Text>
              ) : null}
            </View>
          ) : (
            <View style={styles.itemList}>
              {items.map((item) => (
                <View
                  key={item.key}
                  style={[styles.itemRow, item.inventory_item_id ? styles.itemRowMapped : styles.itemRowLegacy]}
                >
                  <View style={styles.itemTextBlock}>
                    <Text numberOfLines={1} style={styles.itemTitle}>
                      {item.inventory_item_id != null ? (
                        `${item.brand} ${item.model}`
                      ) : (
                        <Text style={styles.legacyTitle}>{item.legacyDescription ?? 'Unmapped legacy line'}</Text>
                      )}
                    </Text>
                    <Text numberOfLines={1} style={styles.itemSpec}>
                      {item.inventory_item_id != null
                        ? `${item.imei}${item.ram_rom !== '' ? ` • ${item.ram_rom}` : ''}${item.color !== '' ? ` • ${item.color}` : ''}`
                        : `Legacy quoted rate: ₹${formatMoney(Number(item.rate) || 0)} — select the device below`}
                    </Text>
                    {item.legacyDescription != null && item.inventory_item_id != null ? (
                      <Text style={styles.mappedNote}>Mapped from legacy line: “{item.legacyDescription}”</Text>
                    ) : null}
                    {item.inventory_item_id == null ? (
                      <Button
                        title="Select device"
                        variant="outline"
                        onPress={() => {
                          setMappingKey(item.key)
                          setDeviceSheetOpen(true)
                        }}
                        accessibilityLabel={`Select the device for legacy line ${item.legacyDescription ?? 'unmapped'}`}
                      />
                    ) : null}
                  </View>
                  <MoneyField
                    label="Quoted price"
                    value={item.rate}
                    onChangeText={(v) => updateItemRate(item.key, v)}
                    accessibilityLabel={`Quoted price for ${item.brand} ${item.model}`}
                    placeholder="0.00"
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${item.brand} ${item.model}`}
                    hitSlop={SPACE.xs}
                    onPress={() => removeItem(item.key)}
                    style={styles.removeButton}
                  >
                    <Trash2 size={ICON_SIZE.sm} color={DANGER} />
                  </Pressable>
                </View>
              ))}
              {show(errors.items, 'items') != null ? (
                <Text accessibilityRole="alert" style={styles.inlineError}>
                  {errors.items}
                </Text>
              ) : null}
              {show(errors.legacy, 'legacy') != null ? (
                <Text accessibilityRole="alert" style={styles.inlineError}>
                  {errors.legacy}
                </Text>
              ) : null}
            </View>
          )}
        </View>

        {/* ── Trade-Ins — the PROPOSED free-text commercial proposals ───── */}
        <View style={styles.card}>
          <SectionHeading
            title="Trade-In Items"
            description="Proposed exchanges — the devices are received at conversion"
          />
          {tradeIns.length === 0 ? (
            <Text style={styles.emptyItemsText}>
              No proposed trade-ins. Add one below if the quotation includes an exchange.
            </Text>
          ) : (
            <View style={styles.itemList}>
              {tradeIns.map((ti, tiIndex) => (
                <View key={ti.key} style={styles.tradeInCard}>
                  <Field
                    label="Proposed exchange"
                    value={ti.description}
                    onChangeText={(v) => updateTradeIn(ti.key, { description: v })}
                    placeholder="e.g. iPhone 13 — good condition"
                  />
                  <View style={styles.tradeInNumbersRow}>
                    <MoneyField
                      label="Qty"
                      value={ti.qty}
                      onChangeText={(v) => updateTradeIn(ti.key, { qty: v })}
                      onBlur={() => touch(`qty-${ti.key}`)}
                      error={show(errors.tradeIns[tiIndex]?.qty ?? null, `qty-${ti.key}`)}
                      accessibilityLabel="Proposed trade-in quantity"
                      placeholder="1"
                    />
                    <MoneyField
                      label="Est. Credit"
                      value={ti.rate}
                      onChangeText={(v) => updateTradeIn(ti.key, { rate: v })}
                      onBlur={() => touch(`rate-${ti.key}`)}
                      error={show(errors.tradeIns[tiIndex]?.rate ?? null, `rate-${ti.key}`)}
                      placeholder="0.00"
                    />
                    <View style={styles.tradeInAmountBlock}>
                      <Text style={styles.tradeInAmount}>₹{formatMoney(tradeInAmount(ti))}</Text>
                      <Text style={styles.tradeInAmountCaption}>Amount</Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Remove proposed trade-in"
                      hitSlop={SPACE.xs}
                      onPress={() => removeTradeIn(ti.key)}
                      style={styles.removeButton}
                    >
                      <Trash2 size={ICON_SIZE.sm} color={DANGER} />
                    </Pressable>
                  </View>
                </View>
              ))}
            </View>
          )}
          <Button
            title="Add Proposed Trade-In"
            variant="outline"
            icon={Plus}
            onPress={addTradeIn}
            fullWidth
          />
        </View>

        {/* ── Totals — the provisional math + the discount ──────────────── */}
        <View style={styles.card}>
          <SectionHeading title="Totals" />
          <SummaryLine label="Subtotal" value={formatMoney(subtotal)} />
          {totalTradeInCredit > 0 ? (
            <SummaryLine
              label="Trade-In"
              value={`− ${formatMoney(totalTradeInCredit)}`}
              tone={SUCCESS}
            />
          ) : null}
          <MoneyField
            label="Discount"
            value={discount}
            onChangeText={(v) => {
              setDiscount(v)
              touch('discount')
            }}
            onBlur={() => touch('discount')}
            error={show(errors.discount, 'discount')}
            placeholder="0.00"
          />
          <View style={styles.finalTotalRow}>
            <Text style={styles.finalTotalLabel}>Grand Total</Text>
            <MoneyText value={finalTotal} size="lg" />
          </View>
          {mode === 'edit' ? (
            <Text style={styles.revisionNote}>
              Saving keeps the quotation number — this is a revision.
            </Text>
          ) : null}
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
      </ScrollView>

      {/* ── The sticky submission bar — the live provisional total + the
              submit (the backend totals are authoritative on submit) ─────── */}
      <View style={styles.bottomBar}>
        <View style={styles.bottomTotalBlock}>
          <Text style={styles.bottomTotalLabel}>Grand Total</Text>
          <MoneyText value={finalTotal} size="lg" />
        </View>
        <Button
          title={submitLabel}
          onPress={handleSubmit}
          loading={isSaving}
          icon={mode === 'create' ? Plus : undefined}
          accessibilityHint="Saves the quotation"
        />
      </View>

      {/* The picker sheets (the ranked search reads; the modal overlays). */}
      <PartyPickerSheet
        visible={partySheetOpen}
        onClose={() => setPartySheetOpen(false)}
        onSelect={(party) => {
          setPartyId(party.id)
          setPartyName(party.name)
          touch('customer')
        }}
      />
      <DevicePickerSheet
        visible={deviceSheetOpen}
        onClose={() => setDeviceSheetOpen(false)}
        excludeIds={mappedIds}
        onSelect={(device) => {
          if (mappingKey != null) mapLegacyDevice(mappingKey, device)
          else addDevice(device)
          setMappingKey(null)
        }}
      />
    </KeyboardAvoid>
  )
}

/** One label + value line of the totals block (the provisional math). */
function SummaryLine({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={styles.summaryRow}>
      <Text style={[styles.summaryLabel, tone != null ? { color: tone } : null]}>{label}</Text>
      <Text style={[styles.summaryValue, tone != null ? { color: tone } : null]}>{value}</Text>
    </View>
  )
}

// ── Styles ───────────────────────────────────────────────────────────────────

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
    paddingBottom: SPACE.xl,
  },
  card: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  pickerRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    paddingHorizontal: SPACE.md,
  },
  pickerRowPressed: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  pickerRowTextBlock: {
    flex: 1,
    gap: 2,
  },
  pickerRowLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  pickerRowValue: {
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
  },
  pickerRowPlaceholder: {
    color: TEXT_SECONDARY,
  },
  emptyItems: {
    gap: SPACE.sm,
  },
  itemHeadingActions: {
    flexDirection: 'row',
    flexShrink: 0,
    gap: SPACE.xs,
  },
  emptyItemsText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
  inlineError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  itemList: {
    gap: SPACE.sm,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderWidth: 1,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
  },
  itemRowMapped: {
    borderColor: BORDER,
    backgroundColor: SURFACE_BACKGROUND,
  },
  itemRowLegacy: {
    borderColor: withAlpha(WARNING, 0.4),
    backgroundColor: withAlpha(WARNING, 0.06),
  },
  itemTextBlock: {
    flex: 1,
    gap: SPACE.xs,
  },
  itemTitle: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  legacyTitle: {
    color: WARNING,
    fontWeight: '600',
  },
  itemSpec: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  mappedNote: {
    fontSize: FONT.caption,
    color: WARNING,
  },
  tradeInCard: {
    borderWidth: 1,
    borderColor: withAlpha(SUCCESS, 0.25),
    backgroundColor: withAlpha(SUCCESS, 0.04),
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
    gap: SPACE.sm,
  },
  tradeInNumbersRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: SPACE.sm,
  },
  tradeInAmountBlock: {
    alignItems: 'flex-end',
    paddingBottom: SPACE.md,
    flexShrink: 0,
  },
  tradeInAmount: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: SUCCESS,
    fontVariant: ['tabular-nums'],
  },
  tradeInAmountCaption: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  removeButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACE.md,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  summaryLabel: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_SECONDARY,
  },
  summaryValue: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  finalTotalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  finalTotalLabel: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  revisionNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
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
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
  },
  bottomTotalBlock: {
    flex: 1,
    gap: 2,
  },
  bottomTotalLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
})
