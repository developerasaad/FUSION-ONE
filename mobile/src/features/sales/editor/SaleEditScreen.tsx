// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SaleEditScreen — the mobile Edit Sale editor (§42: the FULL-SCREEN editor
 * discipline), the mobile mirror of the web target's EditSalePage over the
 * CANONICAL ATOMIC EDIT (PUT /api/sales/{id}).
 *
 * THE EDITABLE SURFACE (exactly the web's): the business date, the
 * additional discount, and every line item's sold price. Trade-ins and
 * payments are NOT editable (the atomic edit contract covers prices, date
 * and discount only — the backend recomputes every total server-side).
 *
 * THE PROVISIONAL MATH mirrors the web editor exactly (the backend total is
 * authoritative on save — the editor's figures are UX only):
 *   subtotal        = Σ Number(sold_price) || 0
 *   tradeInCredit   = Σ trade-in credit (read-only)
 *   newFinalTotal   = max(0, subtotal − discount − tradeInCredit)
 *   alreadyPaid     = sale.paid
 *   newDue          = max(0, newFinalTotal − alreadyPaid)
 *   isBelowPaid     = newFinalTotal < alreadyPaid  → save disabled + the
 *                     same constraint error copy as the web form.
 *
 * GATING: the explicit historical financial-year context makes the form
 * READ-ONLY (a presentation hint, exactly like the web — the sale's own
 * row owns its FY, the backend derives it and re-validates every write
 * authoritatively; a closed-year sale is rejected on save with the
 * friendly server message).
 *
 * EDITOR DISCIPLINE: numeric keyboards for every numeric field, keyboard
 * avoidance, the unsaved-change confirmation on BOTH the hardware/browser
 * back (usePreventRemove) and the header's back control, duplicate-
 * submission protection (the saving state locks the submit), ApiError
 * surfacing in the reserved error line. On success the editor REPLACES
 * itself with the resulting invoice (Back from the detail follows the
 * user's real history — never back into the completed editor).
 */
import { useEffect, useMemo, useState } from 'react'
import { usePreventRemove, useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { AlertTriangle, Lock } from 'lucide-react-native'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { formatMoney } from '@fusion-one/core'
import type { SaleEditDetail } from '@fusion-one/core'
import {
  BORDER,
  DANGER,
  FONT,
  RADIUS,
  SPACE,
  SURFACE_BACKGROUND,
  SURFACE_CARD,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '@/theme/tokens'
import { ScreenHeader } from '@/components/ScreenHeader'
import { ApiError } from '@/platform/api/client'
import { confirmDialog } from '@/platform/confirm'
import { useFyReadOnly } from '@/features/fy-read-only'
import { invalidateSales } from '@/features/invalidate'
import { useSaleEditView, salesKeys } from '../api'
import { updateSale } from '../mutations'
import { Button } from '@/ui/Button'
import { DateField, ISO_DATE_INVALID, isIsoDateShape } from '@/ui/DateField'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { MoneyField } from '@/ui/MoneyField'
import { MoneyText } from '@/ui/MoneyText'
import { SectionHeading } from '@/ui/SectionHeading'

/** One editable line item — the edit view's row, kept as a live string
 *  field for the numeric keyboard (the backend total is authoritative). */
interface EditableItem {
  saleItemId: string
  brand: string
  model: string
  imei: string
  ramRom: string
  color: string
  baseSellingPrice: number
  soldPrice: string
}

const DISCARD_COPY = {
  title: 'Discard changes?',
  message: 'Your edits have not been saved. Leaving now discards them.',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
}

function toEditableItems(items: SaleEditDetail['items']): EditableItem[] {
  const rows: EditableItem[] = []
  for (const row of items) {
    rows.push({
      saleItemId: row.id,
      brand: row.inventory_items?.brand ?? '',
      model: row.inventory_items?.model ?? '',
      imei: row.inventory_items?.imei ?? '',
      ramRom: row.inventory_items?.ram_rom ?? '',
      color: row.inventory_items?.color ?? '',
      baseSellingPrice: Number(row.inventory_items?.base_selling_price) || 0,
      soldPrice: row.sold_price != null ? String(row.sold_price) : '0',
    })
  }
  return rows
}

export function SaleEditScreen({ saleId }: { saleId: string }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const fyReadOnly = useFyReadOnly()
  const editQuery = useSaleEditView(saleId)
  const detail = editQuery.data

  // ── The editable form state, seeded from the edit view when it lands ──
  const [seeded, setSeeded] = useState(false)
  const [original, setOriginal] = useState<{
    paid: number
    date: string
    discount: string
    prices: string[]
  } | null>(null)
  const [date, setDate] = useState('')
  const [discount, setDiscount] = useState('0')
  const [items, setItems] = useState<EditableItem[]>([])
  const [dateError, setDateError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [leaveConfirmed, setLeaveConfirmed] = useState(false)

  useEffect(() => {
    if (detail?.sale == null || seeded) return
    const editable = toEditableItems(detail.items)
    setSeeded(true)
    setOriginal({
      paid: Number(detail.sale.paid) || 0,
      date: detail.sale.date,
      discount: detail.sale.discount != null ? String(detail.sale.discount) : '0',
      prices: editable.map((item) => item.soldPrice),
    })
    setDate(detail.sale.date)
    setDiscount(detail.sale.discount != null ? String(detail.sale.discount) : '0')
    setItems(editable)
  }, [detail, seeded])

  // ── The provisional math (UX only — the backend recomputes) ──────────
  const subtotal = useMemo(
    () => items.reduce((acc, item) => acc + (Number(item.soldPrice) || 0), 0),
    [items],
  )
  const tradeInCredit = useMemo(
    () => (detail?.tradeIns ?? []).reduce((acc, ti) => acc + Number(ti.credit_value || 0), 0),
    [detail],
  )
  const alreadyPaid = original?.paid ?? 0
  const newFinalTotal = Math.max(0, subtotal - (Number(discount) || 0) - tradeInCredit)
  const newDue = Math.max(0, newFinalTotal - alreadyPaid)
  const isBelowPaid = newFinalTotal < alreadyPaid

  // ── Unsaved-change protection (the editor discipline) ────────────────
  const dirty =
    original != null &&
    (date !== original.date ||
      discount.trim() !== original.discount.trim() ||
      items.some((item, i) => item.soldPrice !== original.prices[i]))

  usePreventRemove(dirty && !leaveConfirmed && !saving, ({ repeat }) => {
    void confirmDialog({ ...DISCARD_COPY, destructive: true }).then((discard) => {
      if (discard) {
        setLeaveConfirmed(true)
        repeat()
      }
    })
  })

  const setItemPrice = (saleItemId: string, price: string) => {
    setItems((prev) => prev.map((i) => (i.saleItemId === saleItemId ? { ...i, soldPrice: price } : i)))
  }

  const handleSave = async () => {
    if (saving || fyReadOnly) return
    // The web's constraint set: a real calendar date and a final total that
    // never drops below the already-received amount (the backend re-checks
    // both authoritatively — this is the honest UX mirror, not enforcement).
    if (!isIsoDateShape(date)) {
      setDateError(ISO_DATE_INVALID)
      return
    }
    setDateError(null)
    if (isBelowPaid) return
    setFormError(null)
    setSaving(true)
    try {
      await updateSale({
        saleId,
        date,
        discount: Number(discount) || 0,
        items: items.map((item) => ({
          sale_item_id: item.saleItemId,
          sold_price: Number(item.soldPrice) || 0,
        })),
      })
      // Centralized semantic invalidation + the editor's own cache family
      // (the sale's totals/status changed: detail, register, the money and
      // analytics folds, and the edit view itself).
      await Promise.all([
        invalidateSales(queryClient, saleId),
        queryClient.invalidateQueries({ queryKey: salesKeys.edit(saleId) }),
      ])
      // Successful save replaces the editor with the resulting invoice —
      // Back from the detail follows the user's real history.
      setLeaveConfirmed(true)
      router.replace({ pathname: '/sales/[id]', params: { id: saleId } } as Href)
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Could not save the changes. Please try again.',
      )
    } finally {
      setSaving(false)
    }
  }

  if (editQuery.isError) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Edit Invoice" fallbackHref={`/sales/${saleId}`} />
        <View style={styles.errorBlock}>
          <Text style={styles.errorTitle}>The invoice could not be loaded.</Text>
          <Text style={styles.errorNote}>Please try again.</Text>
          <Button title="Retry" variant="outline" onPress={() => void editQuery.refetch()} />
        </View>
      </View>
    )
  }

  if (detail == null || detail.sale == null) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Edit Invoice" fallbackHref={`/sales/${saleId}`} />
        <LoadingIndicator fullscreen label="Loading" />
      </View>
    )
  }

  const readOnly = fyReadOnly
  const billNumber = detail.sale.bill_number

  return (
    <View style={styles.screen}>
      <ScreenHeader title={billNumber ? `Edit ${billNumber}` : 'Edit Invoice'} fallbackHref={`/sales/${saleId}`} />
      <KeyboardAvoid style={styles.flex}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.content, { paddingBottom: SPACE.xl }]}
          keyboardShouldPersistTaps="handled"
        >
          {readOnly ? (
            <View style={styles.readOnlyBanner}>
              <Lock size={16} color={TEXT_SECONDARY} />
              <View style={styles.bannerText}>
                <Text style={styles.bannerTitle}>Read-only</Text>
                <Text style={styles.bannerBody}>
                  You are browsing a closed financial year. This invoice stays a read-only
                  commercial document.
                </Text>
              </View>
            </View>
          ) : null}

          {/* The header facts — the date + the discount. */}
          <View style={styles.card}>
            <SectionHeading title="Invoice" />
            {readOnly ? (
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Date</Text>
                <Text style={styles.totalValue}>{date}</Text>
              </View>
            ) : (
              <DateField
                label="Date"
                value={date}
                onChangeText={(v) => {
                  setDate(v)
                  if (dateError != null) setDateError(null)
                }}
                error={dateError}
              />
            )}
            {readOnly ? (
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Additional discount</Text>
                <MoneyText value={Number(discount) || 0} size="sm" />
              </View>
            ) : (
              <MoneyField label="Additional discount" value={discount} onChangeText={setDiscount} />
            )}
          </View>

          {/* The line items — each sold price is editable. */}
          <View style={styles.card}>
            <SectionHeading
              title="Items"
              description={items.length === 0 ? 'No devices on this invoice.' : undefined}
            />
            {items.map((item, index) => (
              <View key={item.saleItemId} style={styles.itemRow}>
                <View style={styles.itemIdentity}>
                  <Text style={styles.itemTitle}>
                    {item.brand} {item.model}
                  </Text>
                  {item.imei !== '' ? <Text style={styles.itemNote}>{item.imei}</Text> : null}
                  {item.ramRom !== '' || item.color !== '' ? (
                    <Text style={styles.itemNote}>
                      {[item.ramRom, item.color].filter((p) => p !== '').join(' · ')}
                    </Text>
                  ) : null}
                  <Text style={styles.itemNote}>
                    Base price {formatMoney(item.baseSellingPrice)}
                  </Text>
                </View>
                <View style={styles.itemPrice}>
                  {readOnly ? (
                    <View style={styles.totalRow}>
                      <Text style={styles.totalLabel}>Sold price</Text>
                      <MoneyText value={Number(item.soldPrice) || 0} size="sm" />
                    </View>
                  ) : (
                    <MoneyField
                      label={`Sold price ${index + 1}`}
                      value={item.soldPrice}
                      onChangeText={(v) => setItemPrice(item.saleItemId, v)}
                    />
                  )}
                </View>
              </View>
            ))}
          </View>

          {/* The trade-ins — read-only credit rows (the atomic edit never
              touches trade-ins; the cancel flow owns them). */}
          {(detail.tradeIns ?? []).length > 0 ? (
            <View style={styles.card}>
              <SectionHeading title="Trade-ins" description="Credit values stay fixed on edit." />
              {(detail.tradeIns ?? []).map((ti) => (
                <View key={ti.id} style={styles.tradeInRow}>
                  <View style={styles.itemIdentity}>
                    <Text style={styles.itemTitle}>
                      {ti.inventory_items?.brand ?? ''} {ti.inventory_items?.model ?? ''}
                    </Text>
                    {ti.inventory_items?.imei ? (
                      <Text style={styles.itemNote}>{ti.inventory_items.imei}</Text>
                    ) : null}
                  </View>
                  <Text style={styles.tradeInCredit}>
                    −{formatMoney(Number(ti.credit_value) || 0)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {/* The provisional totals — UX only, the backend recomputes. */}
          <View style={styles.card}>
            <SectionHeading title="Totals" />
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Subtotal</Text>
              <MoneyText value={subtotal} size="sm" />
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Additional discount</Text>
              <MoneyText value={Number(discount) || 0} size="sm" />
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Trade-in credit</Text>
              <MoneyText value={tradeInCredit} size="sm" tone="muted" />
            </View>
            <View style={[styles.totalRow, styles.totalHighlight]}>
              <Text style={styles.totalLabelStrong}>New final total</Text>
              <MoneyText value={newFinalTotal} size="sm" tone={isBelowPaid ? 'danger' : 'default'} />
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Already received</Text>
              <MoneyText value={alreadyPaid} size="sm" />
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>New balance due</Text>
              <MoneyText value={newDue} size="sm" />
            </View>
            {isBelowPaid ? (
              <View style={styles.constraint}>
                <AlertTriangle size={14} color={DANGER} />
                <Text style={styles.constraintText}>
                  Total cannot be less than the already-received amount of{' '}
                  {formatMoney(alreadyPaid)}.
                </Text>
              </View>
            ) : null}
            {formError != null ? (
              <View style={styles.constraint}>
                <AlertTriangle size={14} color={DANGER} />
                <Text style={styles.constraintText}>{formError}</Text>
              </View>
            ) : null}
          </View>
        </ScrollView>

        {/* The sticky save bar — the live provisional total + Save. */}
        {!readOnly ? (
          <Pressable pointerEvents="box-none" style={styles.stickyBar}>
            <View style={styles.stickyTotal}>
              <Text style={styles.stickyLabel}>New final total</Text>
              <MoneyText value={newFinalTotal} size="md" />
            </View>
            <Button
              title="Save changes"
              onPress={() => void handleSave()}
              loading={saving}
              disabled={saving || isBelowPaid || !seeded}
              accessibilityHint="Saves the edited prices, date and discount"
            />
          </Pressable>
        ) : null}
      </KeyboardAvoid>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  flex: {
    flex: 1,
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
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  readOnlyBanner: {
    flexDirection: 'row',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
  },
  bannerText: {
    flex: 1,
  },
  bannerTitle: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  bannerBody: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    marginTop: 2,
  },
  itemRow: {
    flexDirection: 'row',
    gap: SPACE.md,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  itemIdentity: {
    flex: 1,
    gap: 2,
  },
  itemTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  itemNote: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  itemPrice: {
    width: 150,
  },
  tradeInRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  tradeInCredit: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  totalLabel: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  totalLabelStrong: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  totalValue: {
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
  },
  totalHighlight: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  constraint: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.sm,
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.md,
    padding: SPACE.md,
  },
  constraintText: {
    flex: 1,
    fontSize: FONT.caption,
    color: DANGER,
  },
  stickyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.lg,
    backgroundColor: SURFACE_CARD,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    padding: SPACE.lg,
  },
  stickyTotal: {
    gap: 2,
  },
  stickyLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  errorBlock: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    padding: SPACE.xl,
  },
  errorTitle: {
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  errorNote: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    marginBottom: SPACE.md,
  },
})
