// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SaleEditor — the mobile Create Sale editor (§42: the FULL-SCREEN editor —
 * the pushed route /sales/new; the behavioral reference is the web target's
 * NewSalePage). Vertical sections:
 *
 *   Transaction  — the business date + the customer (the ranked party
 *                  search sheet over the parties contracts);
 *   Sale Items    — the device selector (the ONE canonical ranked in-stock
 *                  search), each device's editable provisional sold price,
 *                  removal;
 *   Trade-Ins     — the trade-in entry sheet (the ONE shared core validator
 *                  per field + the duplicate-IMEI check), credit + optional
 *                  MRP;
 *   Payment       — subtotal / trade-in credit / additional discount /
 *                  exchange-bonus value / the live final total / paid now /
 *                  the deposit account + payment mode (the shared banking
 *                  directories) / the balance due;
 *   sticky bar    — the live provisional total + Complete Sale.
 *
 * THE PROVISIONAL MATH mirrors the web editor exactly (the backend total is
 * authoritative on submit — the editor's figures are UX only):
 *   subtotal        = Σ Number(sold_price) || 0
 *   tradeInCredit   = Σ Number(credit_value) || 0
 *   exchangeBonus   = Σ max(0, (Number(mrp) || 0) − (Number(credit_value) || 0))
 *   finalTotal      = max(0, subtotal − (Number(discount) || 0) − tradeInCredit)
 *   balanceDue      = max(0, finalTotal − (Number(paid) || 0))
 *
 * EDITOR DISCIPLINE: numeric keyboards for every numeric field, keyboard
 * avoidance, the unsaved-change confirmation on BOTH the hardware/browser
 * back (usePreventRemove) and the header's back control, duplicate-
 * submission protection (the saving state locks the submit), ApiError
 * surfacing in the reserved error line, and the same validation copy as the
 * web form (presence + the immediate per-field rules; the backend stays
 * the authoritative transaction-layer check).
 *
 * GATING (the seam, wired): creation is gated on the live session (state
 * READY) and the FY read-only seam (useFyReadOnly — the explicit
 * historical FY context: while the user deliberately browses a closed
 * year, this editor disables through the same seam; the backend remains
 * the enforcement boundary).
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { usePreventRemove } from 'expo-router'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2, UserRound, Wallet } from 'lucide-react-native'

import { formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, SUCCESS } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import { ScreenHeader } from '@/components/ScreenHeader'
import { useSession } from '@/platform/session'
import { ApiError } from '@/platform/api/client'
import { confirmDialog } from '@/platform/confirm'
import { useFyReadOnly } from '@/features/fy-read-only'
import { invalidateInventory, invalidateSales } from '@/features/invalidate'
import { useBankAccounts, usePaymentModes } from '@/features/accounts/api'
import { Button } from '@/ui/Button'
import { DateField, ISO_DATE_INVALID, isIsoDateShape } from '@/ui/DateField'
import { EmptyState } from '@/ui/EmptyState'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { MoneyField } from '@/ui/MoneyField'
import { MoneyText } from '@/ui/MoneyText'
import { PickerField } from '@/ui/PickerField'
import { SectionHeading } from '@/ui/SectionHeading'
import { withAlpha } from '@/ui/color'
import { createSale } from '../mutations'
import { PartyPickerSheet } from './PartyPickerSheet'
import { DevicePickerSheet } from './DevicePickerSheet'
import { TradeInSheet, type TradeInItem } from './TradeInSheet'

/** One selected device of the invoice (the web editor's item shape). */
interface SelectedSaleItem {
  id: string
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  /** The live editable provisional price (the backend total is authoritative). */
  sold_price: string
  base_selling_price: string
}

const CANCEL_COPY = {
  title: 'Discard this sale?',
  message: 'The invoice has not been saved. Leaving now discards the entered details.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
}

export function SaleEditor() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { state } = useSession()
  const fyReadOnly = useFyReadOnly()

  // ── The gating seam: creation needs a READY session (role never gates
  //    creation — the backend remains the enforcement boundary) and a
  //    non-read-only FY context. ─────────────────────────────────────────
  if (state === 'LOADING') {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Create Sale" fallbackHref="/sales" />
        <LoadingIndicator fullscreen label="Loading…" />
      </View>
    )
  }
  if (state !== 'READY' || fyReadOnly) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Create Sale" fallbackHref="/sales" />
        <View style={styles.unavailable}>
          <EmptyState
            title={fyReadOnly ? 'Creation is disabled in a closed financial year.' : 'Creation is unavailable for this account.'}
            description="Sign in with an authorized account to record sales."
          />
        </View>
      </View>
    )
  }

  return <SaleEditorForm />
}

function SaleEditorForm() {
  const router = useRouter()
  const queryClient = useQueryClient()

  // ── Form state (the web editor's exact field set) ─────────────────────
  const [date, setDate] = useState('')
  const [partyName, setPartyName] = useState<string | null>(null)
  const [partyId, setPartyId] = useState('')
  const [discount, setDiscount] = useState('')
  const [paid, setPaid] = useState('')
  const [bankAccountId, setBankAccountId] = useState('')
  const [paymentModeId, setPaymentModeId] = useState('')
  const [selectedItems, setSelectedItems] = useState<SelectedSaleItem[]>([])
  const [tradeIns, setTradeIns] = useState<TradeInItem[]>([])
  const [isSaving, setIsSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)
  const [touched, setTouched] = useState<Set<string>>(new Set())

  // The picker sheets.
  const [partySheetOpen, setPartySheetOpen] = useState(false)
  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false)
  const [tradeInSheetOpen, setTradeInSheetOpen] = useState(false)
  const [editingTradeIn, setEditingTradeIn] = useState<TradeInItem | null>(null)

  // The shared banking directories (the editor's payment pickers; the
  // form is never blocked on them — the pickers render a Loading…
  // placeholder until they land).
  const bankQuery = useBankAccounts()
  const modeQuery = usePaymentModes()
  const bankAccounts = bankQuery.data ?? []
  const paymentModes = modeQuery.data ?? []

  // Default selections applied DURING RENDER (not in a post-render effect)
  // so the first PAINTED frame of the already-loaded form already carries
  // them — exactly like the web editor's render-phase defaults.
  const todayISO = useMemo(() => new Date().toISOString().split('T')[0], [])
  if (bankAccounts.length > 0 && !bankAccountId) {
    setBankAccountId(bankAccounts[0].id)
  }
  // Default the date to TODAY (no FY-range clamp — the backend validates
  // the date against the resolved open year authoritatively).
  if (!date) {
    setDate(todayISO)
  }

  // ── The provisional math (the web editor's exact derivations; the
  //    backend total is authoritative on submit) ────────────────────────
  const subtotal = useMemo(
    () => selectedItems.reduce((acc, item) => acc + (Number(item.sold_price) || 0), 0),
    [selectedItems],
  )
  const totalTradeInCredit = useMemo(
    () => tradeIns.reduce((acc, ti) => acc + (Number(ti.credit_value) || 0), 0),
    [tradeIns],
  )
  const totalMrpGap = useMemo(
    () =>
      tradeIns.reduce((acc, ti) => {
        const g = (Number(ti.mrp) || 0) - (Number(ti.credit_value) || 0)
        return acc + (g > 0 ? g : 0)
      }, 0),
    [tradeIns],
  )
  const finalTotal = useMemo(
    () => Math.max(0, subtotal - (Number(discount) || 0) - totalTradeInCredit),
    [subtotal, discount, totalTradeInCredit],
  )
  const due = useMemo(
    () => Math.max(0, finalTotal - (Number(paid) || 0)),
    [finalTotal, paid],
  )

  // The selected account's payment modes (the empty-modes guidance is part
  // of the same render truth).
  const selectedBank = bankAccounts.find((b) => b.id === bankAccountId)
  const applicableModes = paymentModes.filter((m) => m.bank_account_id === bankAccountId)
  const noModesAvailable = !!selectedBank && !selectedBank.is_cash && applicableModes.length === 0

  // ── Validation (per field, the web form's exact copy; the create_sale
  //    RPC stays the authoritative transaction-layer check) ─────────────
  const nPaid = Number(paid) || 0
  const errors = useMemo(
    () => ({
      customer: partyId ? null : 'Select a customer.',
      // The backend validates the date against the resolved open year
      // authoritatively; the client checks presence + the wire shape (the
      // friendly out-of-range message arrives on submit).
      date: !date ? 'Date is required.' : !isIsoDateShape(date) ? ISO_DATE_INVALID : null,
      // A sale needs at least one product (₹0 totals are legitimate — a
      // full discount or trade-in credit can bring the payable to zero).
      items: selectedItems.length === 0 ? 'Add at least one product before saving the sale.' : null,
      paid: nPaid > finalTotal ? 'Paid amount cannot be greater than the invoice total.' : null,
      account: (() => {
        if (nPaid <= 0) return null
        if (!bankAccountId) return 'Select an account for the payment.'
        const bk = bankAccounts.find((b) => b.id === bankAccountId)
        if (!bk?.is_cash && !paymentModeId) {
          return applicableModes.length === 0
            ? 'Add a payment mode to this account first.'
            : 'Select a payment mode.'
        }
        return null
      })(),
    }),
    [partyId, date, selectedItems.length, nPaid, finalTotal, bankAccountId, paymentModeId, bankAccounts, applicableModes.length],
  )
  const hasErrors = Object.values(errors).some(Boolean)

  const show = (field: keyof typeof errors) =>
    touched.has(field) || attempted ? errors[field] : null
  const touch = (field: string) => setTouched((prev) => new Set(prev).add(field))

  // ── Unsaved-change protection ──────────────────────────────────────────
  const dirty =
    partyId !== '' ||
    selectedItems.length > 0 ||
    tradeIns.length > 0 ||
    discount.trim() !== '' ||
    paid.trim() !== ''
  const [leaveConfirmed, setLeaveConfirmed] = useState(false)

  const confirmDiscard = (): Promise<boolean> =>
    confirmDialog({ ...CANCEL_COPY, destructive: true })

  // The hardware/browser back intercept (expo-router SDK 58's removal-
  // prevention contract): the blocked removal is held until the user
  // confirms the discard, then the confirmed leave re-runs the blocked
  // action (the header's default Back flows through the SAME intercept).
  usePreventRemove(dirty && !leaveConfirmed, ({ repeat }) => {
    void confirmDiscard().then((discard) => {
      if (discard) {
        setLeaveConfirmed(true)
        repeat()
      }
    })
  })

  // ── Handlers ────────────────────────────────────────────────────────────
  const addDevice = (device: {
    id: string
    brand: string
    model: string
    imei: string
    ram_rom: string | null
    color: string | null
    base_selling_price: number
  }) => {
    if (selectedItems.find((i) => i.id === device.id)) return
    setSelectedItems((prev) => [
      ...prev,
      {
        id: device.id,
        brand: device.brand,
        model: device.model,
        imei: device.imei,
        ram_rom: device.ram_rom ?? '',
        color: device.color ?? '',
        sold_price: String(device.base_selling_price),
        base_selling_price: String(device.base_selling_price),
      },
    ])
  }

  const updateItemPrice = (id: string, price: string) => {
    setSelectedItems((prev) => prev.map((i) => (i.id === id ? { ...i, sold_price: price } : i)))
  }
  const removeItem = (id: string) => {
    setSelectedItems((prev) => prev.filter((i) => i.id !== id))
  }

  const saveTradeIn = (item: TradeInItem) => {
    setTradeIns((prev) =>
      prev.some((t) => t.id === item.id) ? prev.map((t) => (t.id === item.id ? item : t)) : [...prev, item],
    )
    setEditingTradeIn(null)
  }
  const removeTradeIn = (id: string) => {
    setTradeIns((prev) => prev.filter((t) => t.id !== id))
  }

  const handleSave = async () => {
    // Validate the complete form: show every error inline (the app-wide
    // interaction model). Duplicate-submission protection: the saving
    // state locks the submit.
    if (isSaving) return
    setAttempted(true)
    setSubmitError(null)
    if (hasErrors) return

    const paidNumber = Number(paid) || 0
    setIsSaving(true)
    try {
      // No `financial_year_id` in the payload — the backend resolves the
      // single open year itself and re-validates the date authoritatively.
      const { saleId } = await createSale({
        partyId,
        date,
        selectedItems: selectedItems.map((item) => ({ id: item.id, sold_price: item.sold_price })),
        tradeIns,
        discount: Number(discount) || 0,
        paid: paidNumber,
        bankAccountId,
        paymentModeId,
      })

      // Centralized semantic invalidation (FY-agnostic — the backend owns
      // the resolved year): the registers, the inventory views, the
      // dashboard sections and the alert counts all converge.
      await Promise.all([
        invalidateSales(queryClient),
        invalidateInventory(queryClient),
      ])

      // Successful save replaces the editor with the resulting invoice —
      // Back from the detail returns to where the editor was entered from
      // (Sales, …), never to the completed editor.
      router.replace({ pathname: '/sales/[id]', params: { id: saleId } } as Href)
    } catch (err: unknown) {
      setIsSaving(false)
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to save sale.')
    }
  }

  return (
    <KeyboardAvoid style={styles.screen}>
      <ScreenHeader title="Create Sale" fallbackHref="/sales" />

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
            error={show('date')}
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
          {show('customer') != null ? (
            <Text accessibilityRole="alert" style={styles.inlineError}>
              {show('customer')}
            </Text>
          ) : null}
        </View>

        {/* ── Sale Items — the stock picker + the editable prices ───────── */}
        <View style={styles.card}>
          <SectionHeading
            title="Sale Items"
            action={
              <Button
                title="Add device"
                variant="outline"
                onPress={() => setDeviceSheetOpen(true)}
              />
            }
          />
          {selectedItems.length === 0 ? (
            <View style={styles.emptyItems}>
              <Text style={styles.emptyItemsText}>
                No items selected yet. Search your stock to add phones to this sale.
              </Text>
              {show('items') != null ? (
                <Text accessibilityRole="alert" style={styles.inlineError}>
                  {show('items')}
                </Text>
              ) : null}
            </View>
          ) : (
            <View style={styles.itemList}>
              {selectedItems.map((item) => (
                <View key={item.id} style={styles.itemRow}>
                  <View style={styles.itemTextBlock}>
                    <Text numberOfLines={1} style={styles.itemTitle}>
                      {item.brand} {item.model}
                    </Text>
                    <Text numberOfLines={1} style={styles.itemSpec}>
                      {item.imei}
                      {item.ram_rom !== '' ? ` • ${item.ram_rom}` : ''}
                      {item.color !== '' ? ` • ${item.color}` : ''}
                    </Text>
                  </View>
                  <MoneyField
                    label="Sold price"
                    value={item.sold_price}
                    onChangeText={(v) => updateItemPrice(item.id, v)}
                    accessibilityLabel={`Sold price for ${item.brand} ${item.model}`}
                    placeholder="0.00"
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${item.brand} ${item.model}`}
                    hitSlop={SPACE.xs}
                    onPress={() => removeItem(item.id)}
                    style={styles.removeButton}
                  >
                    <Trash2 size={ICON_SIZE.sm} color={DANGER} />
                  </Pressable>
                </View>
              ))}
              {show('items') != null ? (
                <Text accessibilityRole="alert" style={styles.inlineError}>
                  {show('items')}
                </Text>
              ) : null}
            </View>
          )}
        </View>

        {/* ── Trade-Ins — the entry sheet + the credit list ─────────────── */}
        <View style={styles.card}>
          <SectionHeading
            title="Trade-Ins"
            action={
              <Button
                title="Add"
                variant="outline"
                onPress={() => {
                  setEditingTradeIn(null)
                  setTradeInSheetOpen(true)
                }}
              />
            }
          />
          {tradeIns.length === 0 ? (
            <Text style={styles.emptyItemsText}>No trade-ins associated.</Text>
          ) : (
            <View style={styles.itemList}>
              {tradeIns.map((ti) => (
                <Pressable
                  key={ti.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Edit trade-in ${ti.brand} ${ti.model}`}
                  onPress={() => {
                    setEditingTradeIn(ti)
                    setTradeInSheetOpen(true)
                  }}
                  style={({ pressed }) => [styles.tradeInRow, pressed && styles.pickerRowPressed]}
                >
                  <View style={styles.itemTextBlock}>
                    <Text numberOfLines={1} style={styles.itemTitle}>
                      {ti.brand || 'Exchange'} {ti.model}
                    </Text>
                    <Text numberOfLines={1} style={styles.itemSpec}>
                      {ti.imei}
                      {ti.ram_rom !== '' ? ` • ${ti.ram_rom}` : ''}
                    </Text>
                  </View>
                  <View style={styles.itemMoneyBlock}>
                    <Text style={styles.creditValue}>−₹{formatMoney(Number(ti.credit_value) || 0)}</Text>
                    <Text style={styles.creditCaption}>Credit</Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove trade-in ${ti.brand} ${ti.model}`}
                    hitSlop={SPACE.xs}
                    onPress={() => removeTradeIn(ti.id)}
                    style={styles.removeButton}
                  >
                    <Trash2 size={ICON_SIZE.sm} color={DANGER} />
                  </Pressable>
                </Pressable>
              ))}
            </View>
          )}
        </View>

        {/* ── Payment & totals — the provisional math + the banking
                pickers (the sticky bar carries the live total) ─────────── */}
        <View style={styles.card}>
          <SectionHeading title="Payment & Totals" />
          <SummaryLine label="Subtotal" value={formatMoney(subtotal)} />
          {totalTradeInCredit > 0 ? (
            <SummaryLine
              label="Trade-In"
              value={`− ${formatMoney(totalTradeInCredit)}`}
              tone={SUCCESS}
            />
          ) : null}
          <MoneyField
            label="Additional Discount"
            value={discount}
            onChangeText={(v) => {
              setDiscount(v)
              touch('discount')
            }}
            placeholder="0.00"
          />
          {totalMrpGap > 0 ? (
            <SummaryLine label="★ Exchange Bonus Value" value={formatMoney(totalMrpGap)} tone={INDIGO} />
          ) : null}
          <View style={styles.finalTotalRow}>
            <Text style={styles.finalTotalLabel}>Final Total</Text>
            <MoneyText value={finalTotal} size="lg" />
          </View>

          <View style={styles.paymentPanel}>
            <MoneyField
              label="Paid Now"
              value={paid}
              onChangeText={(v) => {
                setPaid(v)
                touch('paid')
              }}
              onBlur={() => touch('paid')}
              error={show('paid')}
              placeholder="0.00"
            />
            <PickerField
              label="Deposit Account"
              required
              value={bankAccountId}
              options={bankAccounts.map((b) => ({
                value: b.id,
                label: `${b.name}${b.is_cash ? ' (Cash)' : ''}`,
              }))}
              onSelect={(v) => {
                setBankAccountId(v)
                setPaymentModeId('')
                touch('account')
              }}
              placeholder={bankQuery.isLoading ? 'Loading…' : 'Select Account'}
              sheetTitle="Select account"
              loading={bankQuery.isLoading}
              disabled={bankQuery.isLoading}
              error={show('account')}
            />
            {selectedBank && !selectedBank.is_cash ? (
              <PickerField
                label="Payment Mode"
                required
                hint={noModesAvailable ? 'Add a payment mode to this account first.' : null}
                value={paymentModeId}
                options={applicableModes.map((m) => ({ value: m.id, label: m.name }))}
                onSelect={(v) => {
                  setPaymentModeId(v)
                  touch('account')
                }}
                placeholder={modeQuery.isLoading ? 'Loading…' : 'Select'}
                sheetTitle="Select payment mode"
                emptyMessage="Add a payment mode to this account first."
                loading={modeQuery.isLoading}
                disabled={modeQuery.isLoading}
                error={show('account')}
              />
            ) : null}
          </View>

          <View style={styles.dueRow}>
            <Text style={styles.dueLabel}>Balance Due</Text>
            <MoneyText value={due} size="lg" tone={due > 0 ? 'danger' : 'muted'} />
          </View>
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
              submit (the backend total is authoritative on submit) ─────── */}
      <View style={styles.bottomBar}>
        <View style={styles.bottomTotalBlock}>
          <Text style={styles.bottomTotalLabel}>Final Total</Text>
          <MoneyText value={finalTotal} size="lg" />
        </View>
        <Button
          title="Complete Sale"
          onPress={() => void handleSave()}
          loading={isSaving}
          icon={Wallet}
          accessibilityHint="Records the invoice"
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
        excludeIds={selectedItems.map((i) => i.id)}
        onSelect={addDevice}
      />
      <TradeInSheet
        visible={tradeInSheetOpen}
        onClose={() => {
          setTradeInSheetOpen(false)
          setEditingTradeIn(null)
        }}
        existing={tradeIns}
        editing={editingTradeIn}
        onSave={saveTradeIn}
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
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.sm,
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    minHeight: 56,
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
  inlineError: {
    fontSize: FONT.caption,
    color: DANGER,
  },
  emptyItems: {
    alignItems: 'center',
    gap: SPACE.sm,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.lg,
  },
  emptyItemsText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
  itemList: {
    gap: SPACE.md,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.sm,
  },
  tradeInRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderWidth: 1,
    borderColor: withAlpha(SUCCESS, 0.3),
    backgroundColor: withAlpha(SUCCESS, 0.04),
    borderRadius: RADIUS.sm,
    padding: SPACE.sm,
  },
  itemTextBlock: {
    flex: 1,
    gap: 2,
  },
  itemTitle: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  itemSpec: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  itemMoneyBlock: {
    alignItems: 'flex-end',
    gap: 2,
  },
  creditValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: SUCCESS,
    fontVariant: ['tabular-nums'],
  },
  creditCaption: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  removeButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  summaryLabel: {
    fontSize: FONT.body,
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
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  paymentPanel: {
    gap: SPACE.xs,
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
  },
  dueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dueLabel: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: TEXT_PRIMARY,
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
    justifyContent: 'space-between',
    gap: SPACE.lg,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    backgroundColor: SURFACE_CARD,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
  },
  bottomTotalBlock: {
    flexShrink: 1,
    gap: 2,
  },
  bottomTotalLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
})
