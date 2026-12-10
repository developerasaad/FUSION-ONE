// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * ConvertProformaScreen — the mobile Proforma → Sale conversion editor (the
 * pushed route /proformas/[id]/convert; the behavioral reference is the web
 * target's ConvertProformaDialog, composed as the app's FULL-SCREEN
 * transaction editor). Conversion is ONE atomic business operation — the
 * create-sale RPC in proforma mode (POST /api/sales with `proforma_id`):
 * the commercial terms (party, quoted items, quoted prices, discount) come
 * from the DATABASE; this editor collects only the conversion-time
 * decisions:
 *
 *   Fulfillment  — inventory-backed lines are locked to their quoted
 *                  device; legacy free-text lines are mapped by the user
 *                  through the shared ranked stock search;
 *   Trade-Ins     — the ACTUAL devices received now, prefilled from the
 *                  PROPOSED trade-ins (a proposal is not a received
 *                  device — the user confirms the real details through the
 *                  shared trade-in entry sheet);
 *   Payment       — the sale date, the paid-now amount, the deposit account
 *                  + payment mode (the shared banking directories) and the
 *                  provisional totals.
 *
 * No sessionStorage, no client-side status updates: the RPC links the sale
 * to the quotation and marks it converted in the same transaction (never a
 * parallel sale creation). The backend re-validates availability, the date
 * and the year's lifecycle authoritatively; the client renders the same
 * constraints for immediate feedback.
 *
 * EDITOR DISCIPLINE: the unsaved-change confirmation on BOTH the
 * hardware/browser back and the header's Back, and duplicate-submission
 * protection (the converting state locks the submit).
 */
import { useMemo, useState } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { usePreventRemove } from 'expo-router'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, ShoppingCart, Trash2 } from 'lucide-react-native'

import type { ProformaEditable } from '@fusion-one/core'
import { formatMoney, validateTradeInDeviceFields } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/ui/Button'
import { EmptyState } from '@/ui/EmptyState'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { MoneyField } from '@/ui/MoneyField'
import { MoneyText } from '@/ui/MoneyText'
import { PickerField } from '@/ui/PickerField'
import { SectionHeading } from '@/ui/SectionHeading'
import { StatusBadge } from '@/ui/StatusBadge'
import { DateField } from '@/ui/DateField'
import { withAlpha } from '@/ui/color'
import { RefreshCw } from 'lucide-react-native'
import { confirmDialog } from '@/platform/confirm'
import { ApiError } from '@/platform/api/client'
import { invalidateInventory, invalidateProformas, invalidateSales } from '@/features/invalidate'
import { useBankAccounts, usePaymentModes } from '@/features/accounts/api'
import { convertProforma } from '@/features/sales/mutations'
import { DevicePickerSheet } from '@/features/sales/editor/DevicePickerSheet'
import { TradeInSheet, type TradeInItem } from '@/features/sales/editor/TradeInSheet'
import { useProformaEditView } from './api'

/** The conversion editor's discard copy. */
const CANCEL_COPY = {
  title: 'Discard this conversion?',
  message: 'The sale has not been created. Leaving now discards the conversion details.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
}

export function ConvertProformaScreen() {
  const router = useRouter()
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''

  // The conversion consumes the EDITABLE representation (GET
  // /api/proformas/{id}/edit — the one view that carries the recorded
  // lines and proposed trade-ins; the compact detail view carries only
  // counts + actions and can never drive a conversion).
  const detailQuery = useProformaEditView(id)
  const detail = detailQuery.data

  if (detailQuery.isError) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Convert to Sale" fallbackHref={`/proformas/${id}`} />
        <View style={styles.gateBlock}>
          <EmptyState
            title="The quotation could not be loaded."
            description="Please try again."
            action={<Button title="Retry" variant="outline" onPress={() => void detailQuery.refetch()} />}
          />
        </View>
      </View>
    )
  }

  if (detail == null) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Convert to Sale" fallbackHref={`/proformas/${id}`} />
        <LoadingIndicator fullscreen label="Loading the quotation…" />
      </View>
    )
  }

  // Guards: only an ACTIVE quotation can be converted (the server
  // re-validates authoritatively; the client renders the honest state).
  if (detail.proforma.status !== 'active') {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Convert to Sale" fallbackHref={`/proformas/${id}`} />
        <View style={styles.gateBlock}>
          <EmptyState
            title="This quotation can no longer be converted."
            description={`The quotation is ${detail.proforma.status} — only an active quotation converts to a sale.`}
            action={
              <Button
                title="Back to quotation"
                variant="outline"
                onPress={() =>
                  router.replace({ pathname: '/proformas/[id]', params: { id } } as Href)
                }
              />
            }
          />
        </View>
      </View>
    )
  }

  return <ConvertProformaForm proformaId={id} detail={detail} />
}

// ── The form ─────────────────────────────────────────────────────────────────

interface Fulfillment {
  proformaItemId: string
  inventoryItemId: string | null
}

function ConvertProformaForm({ proformaId, detail }: { proformaId: string; detail: ProformaEditable }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const proforma = detail.proforma

  // Action-scoped reference data: the screen itself is the gate (it only
  // mounts when the conversion actually starts — the same contract the web
  // dialog's `open` prop provides).
  const bankQuery = useBankAccounts()
  const modeQuery = usePaymentModes()
  const bankAccounts = bankQuery.data ?? []
  const paymentModes = modeQuery.data ?? []

  // ── Form state (the web dialog's exact field set, seeded at mount from
  //    the database quotation) ──────────────────────────────────────────
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0])
  // Line fulfillments — inventory-backed lines pre-locked to their device.
  const [fulfillments, setFulfillments] = useState<Fulfillment[]>(() =>
    detail.items.map((item) => ({
      proformaItemId: item.id,
      inventoryItemId: item.inventory_item_id ?? null,
    })),
  )
  // ACTUAL trade-ins received at conversion — prefilled from the PROPOSED
  // trade-ins (credit = proposed rate); the user confirms the real device
  // details. A proposed trade-in is not a received device.
  const [tradeIns, setTradeIns] = useState<TradeInItem[]>(() =>
    detail.tradeIns.map((ti) => ({
      id: Math.random().toString(36).slice(2),
      brand: '',
      model: ti.description,
      imei: '',
      ram_rom: '',
      color: '',
      credit_value: String(Number(ti.rate) || 0),
      mrp: '',
    })),
  )
  const [paid, setPaid] = useState('')
  const [bankAccountId, setBankAccountId] = useState('')
  const [paymentModeId, setPaymentModeId] = useState('')
  const [converting, setConverting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [leaveConfirmed, setLeaveConfirmed] = useState(false)

  // The picker sheets.
  const [fulfillmentSheetOpen, setFulfillmentSheetOpen] = useState(false)
  const [mappingItemId, setMappingItemId] = useState<string | null>(null)
  const [tradeInSheetOpen, setTradeInSheetOpen] = useState(false)
  const [editingTradeIn, setEditingTradeIn] = useState<TradeInItem | null>(null)

  // Default bank selection applied DURING RENDER once accounts load (the
  // same pattern as the sale editor — the first painted frame carries it).
  if (bankAccounts.length > 0 && !bankAccountId) {
    setBankAccountId(bankAccounts[0].id)
  }

  // ── The business derivations (the web dialog's exact rules) ──────────
  const unmappedLines = detail.items.filter(
    (item) =>
      !item.inventory_item_id &&
      !fulfillments.find((f) => f.proformaItemId === item.id)?.inventoryItemId,
  )
  const missingAvailability = detail.items.filter((item) => {
    if (!item.inventory_item_id) return false
    const inv = item.inventory_items
    return !inv || inv.status !== 'in_stock'
  })

  const subtotal = useMemo(
    () => detail.items.reduce((acc, item) => acc + (Number(item.value) || 0), 0),
    [detail.items],
  )
  const totalTradeInCredit = useMemo(
    () => tradeIns.reduce((acc, ti) => acc + (Number(ti.credit_value) || 0), 0),
    [tradeIns],
  )
  const discount = Number(proforma.discount) || 0
  const finalTotal = Math.max(0, subtotal - discount - totalTradeInCredit)
  const nPaid = Number(paid) || 0
  const due = Math.max(0, finalTotal - nPaid)

  const selectedBank = bankAccounts.find((b) => b.id === bankAccountId)
  const applicableModes = paymentModes.filter((m) => m.bank_account_id === bankAccountId)
  // A non-cash account with NO configured payment modes: the required mode
  // field would otherwise have nothing to select — guide the user to add one.
  const noModesAvailable = !!selectedBank && !selectedBank.is_cash && applicableModes.length === 0

  // Per-trade-in validation + the duplicate-IMEI outcome (the same checks
  // the web dialog renders inline; the sheet validates on save, the
  // seeded proposals need explicit completion).
  const tradeInErrors = useMemo(() => tradeIns.map((ti) => validateTradeInDeviceFields(ti)), [tradeIns])
  const duplicateImeiIds = useMemo(() => {
    const seen = new Set<string>()
    const dups = new Set<string>()
    for (const ti of tradeIns) {
      const key = ti.imei.trim()
      if (!key) continue
      if (seen.has(key)) dups.add(ti.id)
      else seen.add(key)
    }
    return dups
  }, [tradeIns])

  // ── Inline field errors (per field; the RPC stays authoritative) ──────
  const errors = {
    paid: nPaid > finalTotal ? 'Paid amount cannot be greater than the invoice total.' : null,
    account:
      nPaid > 0 && !bankAccountId ? 'Select an account for the payment.' : null,
    mode:
      nPaid > 0 && selectedBank && !selectedBank.is_cash && !paymentModeId
        ? noModesAvailable
          ? 'Add a payment mode to this account first.'
          : 'Select a payment mode.'
        : null,
  }
  const show = (error: string | null) => (attempted ? error : null)

  // ── Unsaved-change protection ──────────────────────────────────────────
  const confirmDiscard = (): Promise<boolean> =>
    confirmDialog({ ...CANCEL_COPY, destructive: true })

  usePreventRemove(dirty && !leaveConfirmed, ({ repeat }) => {
    void confirmDiscard().then((discard) => {
      if (discard) {
        setLeaveConfirmed(true)
        repeat()
      }
    })
  })

  // ── Handlers ────────────────────────────────────────────────────────────
  const lockedIds = detail.items.flatMap((i) => (i.inventory_item_id ? [i.inventory_item_id] : []))
  const otherMappedIds = fulfillments
    .filter((fm) => fm.proformaItemId !== mappingItemId && fm.inventoryItemId != null)
    .map((fm) => fm.inventoryItemId!)
  const pickerExcludeIds = [...lockedIds, ...otherMappedIds]

  const pickFulfillment = (proformaItemId: string, inventoryItemId: string) => {
    setFulfillments((prev) =>
      prev.map((f) => (f.proformaItemId === proformaItemId ? { ...f, inventoryItemId } : f)),
    )
    setDirty(true)
  }

  const saveTradeIn = (item: TradeInItem) => {
    setTradeIns((prev) =>
      prev.some((t) => t.id === item.id) ? prev.map((t) => (t.id === item.id ? item : t)) : [...prev, item],
    )
    setEditingTradeIn(null)
    setDirty(true)
  }
  const removeTradeIn = (id: string) => {
    setTradeIns((prev) => prev.filter((t) => t.id !== id))
    setDirty(true)
  }
  const addTradeIn = () => {
    setEditingTradeIn(null)
    setTradeInSheetOpen(true)
  }

  const handleConvert = async () => {
    // Duplicate-submission protection: the converting state locks the
    // submit.
    if (converting) return
    setAttempted(true)
    setSubmitError(null)

    // The web dialog's exact submit checks, in the same order.
    if (missingAvailability.length > 0) {
      setSubmitError(
        `${missingAvailability[0].inventory_items?.brand ?? 'A quoted device'} is no longer in stock. Edit or void this quotation.`,
      )
      return
    }
    if (unmappedLines.length > 0) {
      setSubmitError('Select the device being sold for every quoted line before converting.')
      return
    }
    const tradeInInvalid =
      tradeInErrors.some((e) => Object.values(e).some(Boolean)) || duplicateImeiIds.size > 0
    if (tradeInInvalid) {
      setSubmitError("Complete every received trade-in device's details first.")
      return
    }
    if (errors.paid || errors.account || errors.mode) return

    setConverting(true)
    try {
      const { saleId } = await convertProforma({
        proformaId,
        date,
        items: fulfillments,
        tradeIns,
        paid: nPaid,
        bankAccountId,
        paymentModeId: paymentModeId || null,
      })

      // Conversion posts into the quotation's OWN financial year — the
      // backend derives it from the proforma. Prefix-key invalidation
      // covers every cached variant (the exact web map).
      await Promise.all([
        invalidateSales(queryClient),
        invalidateProformas(queryClient, proformaId),
        invalidateInventory(queryClient),
      ])

      // The conversion's result replaces the editor — Back from the sale
      // follows the user's real history, never back into the completed
      // editor.
      router.replace({ pathname: '/sales/[id]', params: { id: saleId } } as Href)
    } catch (err: unknown) {
      setSubmitError(
        err instanceof ApiError ? err.message : 'The quotation could not be converted.',
      )
    } finally {
      setConverting(false)
    }
  }

  return (
    <KeyboardAvoid style={styles.screen}>
      <ScreenHeader title={`Convert ${proforma.bill_number}`} fallbackHref={`/proformas/${proformaId}`} />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* A quoted device no longer available — the banner blocks the
            conversion honestly (the backend re-validates). */}
        {missingAvailability.length > 0 ? (
          <View style={styles.availabilityBanner}>
            <RefreshCw size={ICON_SIZE.sm} color={DANGER} />
            <Text style={styles.availabilityTitle}>A quoted device is no longer available</Text>
            <Text style={styles.availabilityBody}>
              {missingAvailability
                .map((i) => `${i.inventory_items?.brand ?? ''} ${i.inventory_items?.model ?? ''}`.trim())
                .join(', ')}{' '}
              was sold or removed after this quotation. Edit or void the quotation to proceed.
            </Text>
          </View>
        ) : null}

        {/* ── Quotation terms (locked — they come from the database) ──── */}
        <View style={styles.card}>
          <SectionHeading title="Quotation Terms" description="Locked — the sale uses the quoted terms" />
          <View style={styles.itemList}>
            {detail.items.map((item) => {
              const locked = item.inventory_item_id != null
              const device = item.inventory_items
              const fulfillment = fulfillments.find((f) => f.proformaItemId === item.id)
              return (
                <View key={item.id} style={[styles.termRow, locked ? styles.termMapped : styles.termLegacy]}>
                  <View style={styles.itemTextBlock}>
                    {locked ? (
                      <>
                        <Text numberOfLines={1} style={styles.itemTitle}>
                          {device?.brand} {device?.model}
                        </Text>
                        <Text numberOfLines={1} style={styles.itemSpec}>
                          {device?.imei} • {device?.ram_rom} • {device?.color}
                        </Text>
                      </>
                    ) : (
                      <>
                        <Text numberOfLines={1} style={styles.legacyTitle}>
                          {item.description}
                        </Text>
                        <Text style={styles.legacySpec}>Legacy line — select the device being sold</Text>
                        <Button
                          title={fulfillment?.inventoryItemId != null ? 'Change device' : 'Select device'}
                          variant="outline"
                          onPress={() => {
                            setMappingItemId(item.id)
                            setFulfillmentSheetOpen(true)
                          }}
                          accessibilityLabel={`Select the device being sold for ${item.description ?? 'quoted line'}`}
                        />
                        {fulfillment?.inventoryItemId != null ? (
                          <Text style={styles.fulfillmentNote}>
                            Selling at the quoted ₹{formatMoney(Number(item.value))}.
                          </Text>
                        ) : null}
                      </>
                    )}
                  </View>
                  <View style={styles.termRight}>
                    <MoneyText value={item.value} size="sm" />
                    <Text style={styles.termCaption}>Quoted</Text>
                  </View>
                </View>
              )
            })}
          </View>
        </View>

        {/* ── Trade-ins received now — the ACTUAL devices ─────────────── */}
        <View style={styles.card}>
          <SectionHeading
            title="Trade-Ins Received Now"
            description="Prefilled from the proposals — confirm the real devices"
            action={
              <Button title="Add" variant="outline" onPress={addTradeIn} />
            }
          />
          {tradeIns.length === 0 ? (
            <Text style={styles.emptyNote}>No trade-in devices received.</Text>
          ) : (
            <View style={styles.itemList}>
              {tradeIns.map((ti, tiIndex) => {
                const invalid =
                  Object.values(tradeInErrors[tiIndex] ?? {}).some(Boolean) ||
                  duplicateImeiIds.has(ti.id)
                return (
                  <View key={ti.id} style={[styles.tradeInRow, invalid && styles.tradeInRowInvalid]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Edit trade-in ${ti.brand} ${ti.model}`}
                      onPress={() => {
                        setEditingTradeIn(ti)
                        setTradeInSheetOpen(true)
                      }}
                      style={({ pressed }) => [styles.tradeInPress, pressed && styles.pressedSurface]}
                    >
                      <View style={styles.itemTextBlock}>
                        <Text numberOfLines={1} style={styles.itemTitle}>
                          {ti.brand || 'Device'} {ti.model}
                        </Text>
                        <Text numberOfLines={1} style={styles.itemSpec}>
                          {ti.imei !== '' ? ti.imei : 'Details needed'}
                        </Text>
                      </View>
                      <View style={styles.termRight}>
                        <MoneyText value={Number(ti.credit_value) || 0} size="sm" tone="success" />
                        <Text style={styles.termCaption}>Credit</Text>
                      </View>
                    </Pressable>
                    {invalid ? <StatusBadge tone="warn">Details needed</StatusBadge> : null}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove trade-in ${ti.brand} ${ti.model}`}
                      hitSlop={SPACE.xs}
                      onPress={() => removeTradeIn(ti.id)}
                      style={styles.removeButton}
                    >
                      <Trash2 size={ICON_SIZE.sm} color={DANGER} />
                    </Pressable>
                  </View>
                )
              })}
            </View>
          )}
        </View>

        {/* ── Payment + totals ────────────────────────────────────────── */}
        <View style={styles.card}>
          <SectionHeading title="Payment" />
          <DateField
            label="Sale Date"
            required
            value={date}
            onChangeText={(v) => {
              setDate(v)
              setDirty(true)
            }}
            placeholder="YYYY-MM-DD"
          />
          <SummaryLine label="Subtotal (quoted)" value={formatMoney(subtotal)} />
          {discount > 0 ? <SummaryLine label="Discount (quoted)" value={`− ${formatMoney(discount)}`} /> : null}
          {totalTradeInCredit > 0 ? (
            <SummaryLine
              label="Trade-In (actual)"
              value={`− ${formatMoney(totalTradeInCredit)}`}
              tone={SUCCESS}
            />
          ) : null}
          <View style={styles.finalTotalRow}>
            <Text style={styles.finalTotalLabel}>Final Total</Text>
            <MoneyText value={finalTotal} size="lg" />
          </View>

          <MoneyField
            label="Paid Now"
            value={paid}
            onChangeText={(v) => {
              setPaid(v)
              setDirty(true)
            }}
            error={show(errors.paid)}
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
              setDirty(true)
            }}
            placeholder={bankQuery.isLoading ? 'Loading…' : 'Select Account'}
            sheetTitle="Select account"
            loading={bankQuery.isLoading}
            disabled={bankQuery.isLoading}
            error={show(errors.account)}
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
                setDirty(true)
              }}
              placeholder={modeQuery.isLoading ? 'Loading…' : 'Select'}
              sheetTitle="Select payment mode"
              emptyMessage="Add a payment mode to this account first."
              loading={modeQuery.isLoading}
              disabled={modeQuery.isLoading}
              error={show(errors.mode)}
            />
          ) : null}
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

        <Text style={styles.atomicNote}>
          Conversion is atomic: the sale is created from the quotation's stored terms, the quoted
          devices are sold at their quoted prices, and the quotation is marked converted — all in
          one transaction. A quotation can only ever produce one sale.
        </Text>
      </ScrollView>

      {/* ── The sticky submission bar ─────────────────────────────────── */}
      <View style={styles.bottomBar}>
        <View style={styles.bottomTotalBlock}>
          <Text style={styles.bottomTotalLabel}>Final Total</Text>
          <MoneyText value={finalTotal} size="lg" />
        </View>
        <Button
          title="Complete Sale"
          onPress={() => void handleConvert()}
          loading={converting}
          icon={ShoppingCart}
          accessibilityHint="Creates the sale from this quotation"
        />
      </View>

      {/* The picker sheets (the ranked stock search; the trade-in entry). */}
      <DevicePickerSheet
        visible={fulfillmentSheetOpen}
        onClose={() => setFulfillmentSheetOpen(false)}
        excludeIds={pickerExcludeIds}
        onSelect={(device) => {
          if (mappingItemId != null) pickFulfillment(mappingItemId, device.id)
          setMappingItemId(null)
        }}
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

/** One label + value line of the totals block. */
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
  gateBlock: {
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
  availabilityBanner: {
    alignItems: 'center',
    gap: SPACE.xs,
    borderWidth: 1,
    borderColor: DANGER,
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  availabilityTitle: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: DANGER,
    textAlign: 'center',
  },
  availabilityBody: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  itemList: {
    gap: SPACE.sm,
  },
  termRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderWidth: 1,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
  },
  termMapped: {
    borderColor: BORDER,
    backgroundColor: SURFACE_BACKGROUND,
  },
  termLegacy: {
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
  itemSpec: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  legacyTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: WARNING,
  },
  legacySpec: {
    fontSize: FONT.caption,
    color: WARNING,
  },
  fulfillmentNote: {
    fontSize: FONT.caption,
    color: SUCCESS,
  },
  termRight: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  termCaption: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  tradeInRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: withAlpha(SUCCESS, 0.3),
    backgroundColor: withAlpha(SUCCESS, 0.04),
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
  },
  tradeInRowInvalid: {
    borderColor: WARNING,
  },
  tradeInPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    minHeight: 44,
  },
  pressedSurface: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.04),
  },
  removeButton: {
    width: 32,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    textAlign: 'center',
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
  dueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  dueLabel: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: TEXT_SECONDARY,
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
  atomicNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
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
