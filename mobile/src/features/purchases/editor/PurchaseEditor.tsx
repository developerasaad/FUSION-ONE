// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PurchaseEditor — the mobile Create Purchase editor (§42: the FULL-SCREEN
 * editor — the pushed route /purchases/new, the Create sheet's Create
 * Purchase destination; the behavioral reference is the web target's
 * NewPurchasePage). Vertical sections:
 *
 *   Bill Details    — the business date + the supplier (the ranked party
 *                     search sheet over the parties contracts, with the
 *                     + New Party workflow);
 *   Phones Received — the bill's lines: new-device rows (the inventory
 *                     form's exact field set + the shared core validators
 *                     + the in-bill duplicate-IMEI check) AND
 *                     existing-device rows (the purchase-eligibility
 *                     picker — Type A: the inventory record's identity is
 *                     read-only display, only the confirmed supplier bill
 *                     cost is editable);
 *   Payment         — paid now, the deposit account + payment mode (the
 *                     shared banking directories), the provisional totals
 *                     (items / paid / total / balance due);
 *   sticky bar      — the live provisional total + Save Purchase.
 *
 * THE PROVISIONAL MATH mirrors the web editor exactly (the backend total is
 * authoritative on submit — the editor's figures are UX only):
 *   total       = Σ Number(purchase_price) || 0
 *   balanceDue  = max(0, total − (Number(paid) || 0))
 *
 * The submit posts the core's create-purchase contract (the ONE canonical
 * Type A / Type B line-item mapping in buildPurchaseItemsPayload); the
 * backend resolves the single open financial year authoritatively (no
 * `financial_year_id` — the create RPC rejects when no year is open and
 * re-validates the date against the resolved year).
 *
 * EDITOR DISCIPLINE: numeric keyboards for every numeric field, keyboard
 * avoidance, the unsaved-change confirmation on BOTH the hardware/browser
 * back and the header's Back (the ONE removal-prevention intercept), and
 * duplicate-submission protection (the saving state locks the submit).
 *
 * SEAMS: the Inventory row action's ?item= preselection params join when
 * the mobile inventory detail lands. The historical-FY context has landed
 * (features/fy/fy-context) and flows through the useFyReadOnly seam this
 * editor already consumes: a deliberate closed-year browse disables it.
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { usePreventRemove } from 'expo-router'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, Search, Trash2, UserRound, Wallet } from 'lucide-react-native'

import type { PurchaseEligibleItem } from '@fusion-one/core'
import { formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, SUCCESS } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import { ScreenHeader } from '@/components/ScreenHeader'
import { useSession } from '@/platform/session'
import { ApiError } from '@/platform/api/client'
import { confirmDialog } from '@/platform/confirm'
import { useFyReadOnly } from '@/features/fy-read-only'
import { invalidateInventory, invalidatePurchases } from '@/features/invalidate'
import { useBankAccounts, usePaymentModes } from '@/features/accounts/api'
import { isInventoryFormValid, validateInventoryForm, type InventoryFormErrors } from '@/features/inventory/api'
import { Button } from '@/ui/Button'
import { DateField, ISO_DATE_INVALID, isIsoDateShape } from '@/ui/DateField'
import { EmptyState } from '@/ui/EmptyState'
import { Field } from '@/ui/Field'
import { ImeiField } from '@/ui/ImeiField'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { MoneyField } from '@/ui/MoneyField'
import { MoneyText } from '@/ui/MoneyText'
import { PickerField } from '@/ui/PickerField'
import { RamRomField } from '@/ui/RamRomField'
import { SectionHeading } from '@/ui/SectionHeading'
import { StatusBadge } from '@/ui/StatusBadge'
import { withAlpha } from '@/ui/color'
import { createPurchase } from '../mutations'
import { SupplierPickerSheet } from './SupplierPickerSheet'
import { ExistingDeviceSheet } from './ExistingDeviceSheet'

/** One line of the bill — the web page's PhoneItem shape exactly. */
interface PhoneItem {
  id: string // temp id for the UI list
  /**
   * Present ONLY on an existing-device line (Type A): the inventory record
   * whose acquisition this bill documents. The device's identity comes from
   * that record — the identity fields below are read-only display values.
   */
  inventory_item_id?: string
  /** The referenced device's inventory status (Type A display only). */
  existingStatus?: 'in_stock' | 'sold'
  /** The device's recorded cost before this bill (Type A reference hint). */
  recordedCost?: number
  brand: string
  model: string
  imei: string
  ram_rom: string
  color: string
  purchase_price: string
  base_selling_price: string
}

const emptyItem = (): PhoneItem => ({
  id: Math.random().toString(),
  brand: '', model: '', imei: '', ram_rom: '', color: '', purchase_price: '', base_selling_price: '',
})

/** An existing-device line seeded from its inventory record (Type A) —
 *  identity from the record (read-only display), the cost prefilled with
 *  the recorded amount as reference (the user confirms the actual supplier
 *  bill cost — never silently treated as confirmed). */
const existingItemFrom = (device: PurchaseEligibleItem): PhoneItem => ({
  id: Math.random().toString(),
  inventory_item_id: device.id,
  existingStatus: device.status,
  recordedCost: Number(device.purchase_price),
  brand: device.brand,
  model: device.model,
  imei: device.imei,
  ram_rom: device.ram_rom ?? '',
  color: device.color ?? '',
  purchase_price: String(device.purchase_price),
  base_selling_price: String(device.base_selling_price),
})

/** One line's per-field errors (the inventory form's map + the in-bill
 *  duplicate-IMEI outcome). */
type ItemErrors = InventoryFormErrors & { duplicate: string | null }

const CANCEL_COPY = {
  title: 'Discard this purchase?',
  message: 'The bill has not been saved. Leaving now discards the entered details.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
}

export function PurchaseEditor() {
  const router = useRouter()
  const { state } = useSession()
  const fyReadOnly = useFyReadOnly()

  // ── The gating seam: creation needs a READY session (role never gates
  //    creation — the backend remains the enforcement boundary) and a
  //    non-read-only FY context. ─────────────────────────────────────────
  if (state === 'LOADING') {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Create Purchase" fallbackHref="/purchases" />
        <LoadingIndicator fullscreen label="Loading…" />
      </View>
    )
  }
  if (state !== 'READY' || fyReadOnly) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Create Purchase" fallbackHref="/purchases" />
        <View style={styles.unavailable}>
          <EmptyState
            title={fyReadOnly ? 'Creation is disabled in a closed financial year.' : 'Creation is unavailable for this account.'}
            description="Sign in with an authorized account to record purchases."
          />
        </View>
      </View>
    )
  }

  return <PurchaseEditorForm />
}

function PurchaseEditorForm() {
  const router = useRouter()
  const queryClient = useQueryClient()

  // ── Form state (the web page's exact field set) ────────────────────────
  const [date, setDate] = useState('')
  const [partyName, setPartyName] = useState<string | null>(null)
  const [partyId, setPartyId] = useState('')
  const [items, setItems] = useState<PhoneItem[]>([emptyItem()])
  const [paid, setPaid] = useState('')
  const [bankAccountId, setBankAccountId] = useState('')
  const [paymentModeId, setPaymentModeId] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)
  const [touched, setTouched] = useState<Set<string>>(new Set())

  // The picker sheets.
  const [supplierSheetOpen, setSupplierSheetOpen] = useState(false)
  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false)

  // The shared banking directories (the editor's payment pickers; the form
  // is never blocked on them — the pickers render a Loading… placeholder
  // until they land, mirroring the web page's loading contract).
  const bankQuery = useBankAccounts()
  const modeQuery = usePaymentModes()
  const bankAccounts = bankQuery.data ?? []
  const paymentModes = modeQuery.data ?? []

  // Default the date to TODAY (no FY-range clamp — the backend validates
  // the date against the resolved open year authoritatively). Applied
  // DURING RENDER so the first PAINTED frame already carries it.
  const todayISO = useMemo(() => new Date().toISOString().split('T')[0], [])
  if (!date) {
    setDate(todayISO)
  }

  // ── The provisional math (the web page's exact derivations; the backend
  //    total is authoritative on submit) ─────────────────────────────────
  const total = useMemo(
    () => items.reduce((sum, item) => sum + (Number(item.purchase_price) || 0), 0),
    [items],
  )
  const due = useMemo(() => Math.max(0, total - (Number(paid) || 0)), [total, paid])

  // The selected account's payment modes (computed before the validation
  // memo so the empty-modes guidance is part of the same render truth).
  const selectedBank = bankAccounts.find((b) => b.id === bankAccountId)
  const applicableModes = paymentModes.filter((m) => m.bank_account_id === bankAccountId)
  // A non-cash account with NO configured payment modes: the required mode
  // picker would otherwise have nothing to select — guide the user to add
  // one (the guidance is also the submit error, never "Select a payment
  // mode." with an empty list).
  const noModesAvailable = !!selectedBank && !selectedBank.is_cash && applicableModes.length === 0

  // ── Validation (per field; the web page's exact copy — the create RPC
  //    stays the authoritative transaction-layer check) ─────────────────
  // A new-device row has exactly the inventory form's field set — the ONE
  // shared per-field validator. An existing-device row validates only its
  // confirmed cost (identity comes from the database record); its IMEI
  // still participates in the in-bill duplicate check.
  const rowErrors = useMemo(() => {
    const map = new Map<string, ItemErrors>()
    const seen = new Map<string, number>()
    items.forEach((item, index) => {
      const base: InventoryFormErrors = item.inventory_item_id
        ? {
            brand: null,
            model: null,
            imei: null,
            ram_rom: null,
            color: null,
            purchase_price: Number(item.purchase_price) >= 0 && item.purchase_price !== '' && !Number.isNaN(Number(item.purchase_price))
              ? null
              : 'Enter a valid purchase price.',
            base_selling_price: null,
          }
        : validateInventoryForm(item)
      const trimmed = item.imei.trim()
      const firstIndex = seen.get(trimmed)
      const duplicate = trimmed && firstIndex !== undefined && firstIndex !== index
        ? 'This IMEI is already in the list.'
        : null
      if (trimmed && firstIndex === undefined) seen.set(trimmed, index)
      map.set(item.id, { ...base, duplicate })
    })
    return map
  }, [items])

  const nPaid = Number(paid) || 0
  const headerErrors = useMemo(
    () => ({
      // The backend validates the date against the resolved open year
      // authoritatively; the client checks presence + the wire shape (the
      // friendly out-of-range message arrives on submit).
      date: !date ? 'Date is required.' : !isIsoDateShape(date) ? ISO_DATE_INVALID : null,
      party: partyId ? null : 'Select a supplier.',
      paid: (() => {
        if (nPaid < 0) return 'Paid amount cannot be negative.'
        if (nPaid > total) return 'Paid amount cannot be greater than the invoice total.'
        return null
      })(),
      account: (() => {
        if (nPaid <= 0) return null
        if (!bankAccountId) return 'Select an account for the payment.'
        const bk = bankAccounts.find((b) => b.id === bankAccountId)
        if (!bk?.is_cash && !paymentModeId) {
          return applicableModes.length === 0 ? 'Add a payment mode to this account first.' : 'Select a payment mode.'
        }
        return null
      })(),
    }),
    [date, partyId, nPaid, total, bankAccountId, paymentModeId, bankAccounts, applicableModes.length],
  )

  const hasErrors =
    Object.values(headerErrors).some(Boolean) ||
    [...rowErrors.values()].some((e) => !isInventoryFormValid(e) || e.duplicate != null)

  const show = (key: string, error: string | null) => (touched.has(key) || attempted ? error : null)
  const touch = (key: string) => setTouched((prev) => new Set(prev).add(key))

  // ── Handlers ────────────────────────────────────────────────────────────
  const handleAddItem = () => {
    setItems([...items, emptyItem()])
  }

  const handleSelectExisting = (device: PurchaseEligibleItem) => {
    setItems((prev) =>
      prev.some((it) => it.inventory_item_id === device.id) ? prev : [...prev, existingItemFrom(device)],
    )
  }

  const handleRemoveItem = (id: string) => {
    if (items.length === 1) return
    setItems(items.filter((item) => item.id !== id))
  }

  const handleItemChange = (id: string, field: keyof PhoneItem, value: string) => {
    setItems(items.map((item) => {
      if (item.id !== id) return item
      // An existing-device line's identity is fixed to its inventory record;
      // only the confirmed acquisition cost is editable.
      if (item.inventory_item_id && field !== 'purchase_price') return item
      return { ...item, [field]: value }
    }))
  }

  // ── Unsaved-change protection ──────────────────────────────────────────
  const itemDirty = (item: PhoneItem) =>
    item.brand.trim() !== '' ||
    item.model.trim() !== '' ||
    item.imei.trim() !== '' ||
    item.ram_rom.trim() !== '' ||
    item.color.trim() !== '' ||
    item.purchase_price.trim() !== '' ||
    item.base_selling_price.trim() !== ''
  const dirty =
    partyId !== '' ||
    paid.trim() !== '' ||
    date !== todayISO ||
    items.length > 1 ||
    items.some(itemDirty)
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

  const handleSave = async () => {
    // Validate the complete form: show every error inline (the app-wide
    // interaction model). Duplicate-submission protection: the saving
    // state locks the submit.
    if (isSaving) return
    setAttempted(true)
    setSubmitError(null)
    if (hasErrors) return

    setIsSaving(true)
    try {
      // No `financial_year_id` in the payload — the backend resolves the
      // single open year itself and re-validates the date authoritatively.
      // The account fallback matches the web page exactly (the first
      // account when none was picked); the optional-chain guard only keeps
      // the empty-directory edge from crashing the editor — the backend
      // answers a missing account with its friendly business message.
      const { purchaseId } = await createPurchase({
        partyId,
        date,
        items,
        total,
        paid: nPaid,
        due,
        bankAccountId: bankAccountId || bankAccounts[0]?.id || '',
        paymentModeId,
      })

      // Centralized semantic invalidation (the web page's exact set): a
      // purchase affects the purchases registers, the party-scoped views,
      // the stock (the new devices join inventory; the existing-device
      // lineage becomes billed) and the dashboard/alert surfaces.
      await Promise.all([
        invalidatePurchases(queryClient),
        invalidateInventory(queryClient),
      ])

      // Successful save replaces the editor with the resulting bill — Back
      // from the detail returns to where the editor was entered from
      // (Purchases, …), never to the completed editor.
      router.replace({ pathname: '/purchases/[id]', params: { id: purchaseId } } as Href)
    } catch (err: unknown) {
      setIsSaving(false)
      setSubmitError(err instanceof Error ? err.message : 'Failed to save purchase.')
    }
  }

  return (
    <KeyboardAvoid style={styles.screen}>
      <ScreenHeader title="Create Purchase" fallbackHref="/purchases" />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* ── Bill Details — the date + the supplier ─────────────────────── */}
        <View style={styles.card}>
          <SectionHeading title="Bill Details" />
          <DateField
            label="Date"
            required
            value={date}
            onChangeText={(v) => {
              setDate(v)
              touch('date')
            }}
            error={show('date', headerErrors.date)}
            placeholder="YYYY-MM-DD"
          />
          {/* The supplier picker row — the ranked party search sheet. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Supplier: ${partyName ?? 'not selected'}`}
            accessibilityHint="Opens the supplier search"
            onPress={() => setSupplierSheetOpen(true)}
            style={({ pressed }) => [styles.pickerRow, pressed && styles.pickerRowPressed]}
          >
            <UserRound size={ICON_SIZE.sm} color={TEXT_SECONDARY} />
            <View style={styles.pickerRowTextBlock}>
              <Text style={styles.pickerRowLabel}>Supplier</Text>
              <Text
                numberOfLines={1}
                style={[styles.pickerRowValue, partyName == null && styles.pickerRowPlaceholder]}
              >
                {partyName ?? 'Search supplier…'}
              </Text>
            </View>
            <Plus size={ICON_SIZE.sm} color={TEXT_DISABLED} />
          </Pressable>
          {show('party', headerErrors.party) != null ? (
            <Text accessibilityRole="alert" style={styles.inlineError}>
              {show('party', headerErrors.party)}
            </Text>
          ) : null}
        </View>

        {/* ── Phones Received — new-device rows + existing-device rows ────── */}
        <View style={styles.card}>
          <SectionHeading title="Phones Received" />
          <View style={styles.itemList}>
            {items.map((item, index) => {
              const err = rowErrors.get(item.id)!
              const isExisting = !!item.inventory_item_id
              const title = item.brand.trim() !== '' ? `${item.brand} ${item.model}`.trim() : `Phone ${index + 1}`
              const E = (field: keyof ItemErrors) =>
                show(`${field}-${item.id}`, field === 'duplicate' ? err.duplicate : err[field])
              return (
                <View key={item.id} style={styles.itemCard}>
                  <View style={styles.itemHead}>
                    <Text numberOfLines={1} style={styles.itemHeadTitle}>{title}</Text>
                    {isExisting ? (
                      <StatusBadge tone={item.existingStatus === 'sold' ? 'neutral' : 'ok'}>
                        Existing · {item.existingStatus === 'sold' ? 'Sold' : 'In Stock'}
                      </StatusBadge>
                    ) : null}
                    {items.length > 1 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Remove phone ${index + 1}`}
                        hitSlop={SPACE.xs}
                        onPress={() => handleRemoveItem(item.id)}
                        style={styles.removeButton}
                      >
                        <Trash2 size={ICON_SIZE.sm} color={DANGER} />
                      </Pressable>
                    ) : null}
                  </View>

                  {isExisting ? (
                    <View style={styles.existingBody}>
                      {/* Identity from the record — read-only display values. */}
                      <View style={styles.existingIdentity}>
                        <Text numberOfLines={1} style={styles.existingIdentityTitle}>
                          {item.brand} {item.model}
                        </Text>
                        <Text numberOfLines={1} style={styles.itemSpec}>
                          {item.imei}
                          {item.ram_rom !== '' ? ` • ${item.ram_rom}` : ''}
                          {item.color !== '' ? ` • ${item.color}` : ''}
                        </Text>
                      </View>
                      <MoneyField
                        label="Bill Cost (Purchase Price)"
                        required
                        value={item.purchase_price}
                        onChangeText={(v) => handleItemChange(item.id, 'purchase_price', v)}
                        error={E('purchase_price')}
                        hint={
                          item.recordedCost !== undefined
                            ? `Recorded inventory cost ₹${formatMoney(item.recordedCost)} — not yet billed. Enter the cost confirmed by the supplier bill.`
                            : null
                        }
                        placeholder="0.00"
                      />
                      <View style={styles.readonlyRow}>
                        <Text style={styles.readonlyLabel}>Selling Price / MRP</Text>
                        <Text style={styles.readonlyValue}>
                          ₹{formatMoney(item.base_selling_price)} · from the inventory record
                        </Text>
                      </View>
                    </View>
                  ) : (
                    <View style={styles.itemFields}>
                      <Field
                        label="Brand"
                        required
                        placeholder="Apple"
                        value={item.brand}
                        onBlur={() => touch(`brand-${item.id}`)}
                        onChangeText={(v) => handleItemChange(item.id, 'brand', v)}
                        error={E('brand')}
                      />
                      <Field
                        label="Model"
                        required
                        placeholder="iPhone 15"
                        value={item.model}
                        onBlur={() => touch(`model-${item.id}`)}
                        onChangeText={(v) => handleItemChange(item.id, 'model', v)}
                        error={E('model')}
                      />
                      <ImeiField
                        label="IMEI (15 digits)"
                        required
                        placeholder="123456789012345"
                        value={item.imei}
                        onBlur={() => touch(`imei-${item.id}`)}
                        onChangeText={(v) => handleItemChange(item.id, 'imei', v)}
                        error={E('imei') ?? E('duplicate')}
                      />
                      <RamRomField
                        label="RAM / ROM"
                        required
                        placeholder="12/256"
                        value={item.ram_rom}
                        onBlur={() => touch(`ram_rom-${item.id}`)}
                        onChangeText={(v) => handleItemChange(item.id, 'ram_rom', v)}
                        error={E('ram_rom')}
                      />
                      <Field
                        label="Color"
                        required
                        placeholder="Black"
                        value={item.color}
                        onBlur={() => touch(`color-${item.id}`)}
                        onChangeText={(v) => handleItemChange(item.id, 'color', v)}
                        error={E('color')}
                      />
                      <MoneyField
                        label="Purchase Price"
                        required
                        value={item.purchase_price}
                        onBlur={() => touch(`purchase_price-${item.id}`)}
                        onChangeText={(v) => handleItemChange(item.id, 'purchase_price', v)}
                        error={E('purchase_price')}
                        placeholder="0.00"
                      />
                      <MoneyField
                        label="Selling Price / MRP"
                        required
                        value={item.base_selling_price}
                        onBlur={() => touch(`base_selling_price-${item.id}`)}
                        onChangeText={(v) => handleItemChange(item.id, 'base_selling_price', v)}
                        error={E('base_selling_price')}
                        placeholder="0.00"
                      />
                    </View>
                  )}
                </View>
              )
            })}
          </View>

          <View style={styles.addItemRow}>
            <Button title="Add Another Phone" variant="outline" icon={Plus} onPress={handleAddItem} fullWidth />
            <Button
              title="Add Existing Device"
              variant="outline"
              icon={Search}
              onPress={() => setDeviceSheetOpen(true)}
              fullWidth
            />
          </View>
        </View>

        {/* ── Payment & Summary — the paid-now amount, the banking pickers
                and the provisional totals ──────────────────────────────── */}
        <View style={styles.card}>
          <SectionHeading title="Payment & Summary" />
          <MoneyField
            label="Paid Now"
            value={paid}
            onChangeText={(v) => {
              setPaid(v)
              touch('paid')
            }}
            error={show('paid', headerErrors.paid)}
            placeholder="0.00"
          />
          {nPaid > 0 ? (
            <View style={styles.paymentPanel}>
              <SectionHeading title="Payment Details" />
              <PickerFieldBlock
                bankAccounts={bankAccounts}
                bankAccountId={bankAccountId}
                onSelectBank={(v) => {
                  setBankAccountId(v)
                  setPaymentModeId('')
                  touch('account')
                }}
                selectedBank={selectedBank}
                applicableModes={applicableModes}
                noModesAvailable={noModesAvailable}
                paymentModeId={paymentModeId}
                onSelectMode={(v) => {
                  setPaymentModeId(v)
                  touch('account')
                }}
                bankLoading={bankQuery.isLoading}
                modeLoading={modeQuery.isLoading}
                error={show('account', headerErrors.account)}
              />
            </View>
          ) : null}

          {/* Totals — the soft inset panel (the web summary block). */}
          <View style={styles.totalsPanel}>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Items</Text>
              <Text style={styles.summaryValue}>{items.length}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={[styles.summaryLabel, { color: SUCCESS }]}>Paid</Text>
              <Text style={[styles.summaryValue, { color: SUCCESS }]}>− ₹{formatMoney(nPaid)}</Text>
            </View>
            <View style={[styles.summaryRow, styles.summaryRowTotal]}>
              <Text style={styles.summaryLabelBold}>Total</Text>
              <MoneyText value={total} size="lg" />
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabelBold}>Balance Due</Text>
              <MoneyText value={due} size="lg" tone={due > 0 ? 'danger' : 'muted'} />
            </View>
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
              submit (the backend total is authoritative on submit). The
              web page's disabled contract mirrors: no save while the
              banking directory resolves (the default account comes from
              that list). ───────────────────────────────────────────────── */}
      <View style={styles.bottomBar}>
        <View style={styles.bottomTotalBlock}>
          <Text style={styles.bottomTotalLabel}>Total</Text>
          <MoneyText value={total} size="lg" />
        </View>
        <Button
          title="Save Purchase"
          onPress={() => void handleSave()}
          loading={isSaving}
          disabled={bankQuery.isLoading}
          icon={Wallet}
          accessibilityHint="Records the purchase bill"
        />
      </View>

      {/* The picker sheets (the ranked search + the eligible-device set). */}
      <SupplierPickerSheet
        visible={supplierSheetOpen}
        onClose={() => setSupplierSheetOpen(false)}
        onSelect={(party) => {
          setPartyId(party.id)
          setPartyName(party.name)
          touch('party')
        }}
      />
      <ExistingDeviceSheet
        visible={deviceSheetOpen}
        onClose={() => setDeviceSheetOpen(false)}
        excludeIds={items
          .map((it) => it.inventory_item_id)
          .filter((v): v is string => v != null)}
        onSelect={handleSelectExisting}
      />
    </KeyboardAvoid>
  )
}

/** The payment pickers block (account + mode) — the same dual-directory
 *  composition the sale editor renders, extracted for the purchase editor's
 *  conditional payment panel. */
function PickerFieldBlock({
  bankAccounts,
  bankAccountId,
  onSelectBank,
  selectedBank,
  applicableModes,
  noModesAvailable,
  paymentModeId,
  onSelectMode,
  bankLoading,
  modeLoading,
  error,
}: {
  bankAccounts: { id: string; name: string; is_cash: boolean }[]
  bankAccountId: string
  onSelectBank: (value: string) => void
  selectedBank: { id: string; name: string; is_cash: boolean } | undefined
  applicableModes: { id: string; name: string }[]
  noModesAvailable: boolean
  paymentModeId: string
  onSelectMode: (value: string) => void
  bankLoading: boolean
  modeLoading: boolean
  error: string | null
}) {
  return (
    <>
      <PickerField
        label="From Account"
        required
        value={bankAccountId}
        options={bankAccounts.map((b) => ({
          value: b.id,
          label: `${b.name}${b.is_cash ? ' (Cash)' : ''}`,
        }))}
        onSelect={onSelectBank}
        placeholder={bankLoading ? 'Loading…' : 'Select Account'}
        sheetTitle="Select account"
        loading={bankLoading}
        disabled={bankLoading}
        error={error}
      />
      {selectedBank && !selectedBank.is_cash ? (
        <PickerField
          label="Payment Mode"
          required
          hint={noModesAvailable ? 'Add a payment mode to this account first.' : null}
          value={paymentModeId}
          options={applicableModes.map((m) => ({ value: m.id, label: m.name }))}
          onSelect={onSelectMode}
          placeholder={modeLoading ? 'Loading…' : 'Select'}
          sheetTitle="Select payment mode"
          emptyMessage="Add a payment mode to this account first."
          loading={modeLoading}
          disabled={modeLoading}
          error={error}
        />
      ) : null}
    </>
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
  itemList: {
    gap: SPACE.md,
  },
  itemCard: {
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
  itemHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    minHeight: 32,
  },
  itemHeadTitle: {
    flexShrink: 1,
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  removeButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  existingBody: {
    gap: SPACE.sm,
  },
  existingIdentity: {
    gap: 2,
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.03),
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  existingIdentityTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  itemSpec: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  readonlyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    minHeight: FONT.caption + SPACE.sm,
  },
  readonlyLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  readonlyValue: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  itemFields: {
    gap: SPACE.xs,
  },
  addItemRow: {
    flexDirection: 'row',
    gap: SPACE.md,
    marginTop: SPACE.xs,
  },
  paymentPanel: {
    gap: SPACE.xs,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
  },
  totalsPanel: {
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  summaryRowTotal: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  summaryLabel: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  summaryLabelBold: {
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  summaryValue: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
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
