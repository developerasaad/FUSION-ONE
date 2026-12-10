// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ReceivePaymentSheet — the mobile record-payment sheet for a sale invoice
 * (the native counterpart of the web target's ONE PaymentDialog — the same
 * core payment submission the web dialog performs: the payment-context
 * fetch + the sale payments endpoint).
 *
 * BUSINESS AUTHORITY: the sheet's constraints come from the backend
 * payment-context contract (GET /api/sales/{id}/payment-context —
 * eligibility + reason, the amount bound, the admissible date window and
 * the banking pickers), fetched ONLY when the sheet is actually open
 * (action-scoped). The client renders these constraints for immediate
 * feedback and NEVER reconstructs the policy; the receive_payment RPC
 * remains the authoritative revalidation at submit time. What stays
 * client-side is presentational only: the summary figures from the
 * invoice row (the context's authoritative values replace them on
 * arrival), the today-clamped date prefill, and the amount prefill from
 * the context's due.
 *
 * The form's real fields render immediately; only their VALUES wait for
 * the authoritative context (labels, inputs and pickers stay mounted and
 * disabled — the sheet body never collapses to a spinner and back).
 */
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { PaymentContext } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { DateField } from '@/ui/DateField'
import { MoneyField } from '@/ui/MoneyField'
import { ModalSheet } from '@/ui/ModalSheet'
import { PickerField, type PickerFieldOption } from '@/ui/PickerField'
import { formatMoney } from '@fusion-one/core'
import { invalidateAccountMoney, invalidateSales } from '@/features/invalidate'
import { usePaymentContext } from './api'
import { receivePayment } from '@/features/sales/mutations'
import { ApiError } from '@/platform/api/client'

/** The invoice facts the sheet renders as its summary (the sale row's own
 *  authoritative figures — the context replaces them on arrival). */
export interface ReceivePaymentInvoice {
  id: string
  billNumber: string
  partyName: string | null
  total: number
  paid: number
  due: number
}

export interface ReceivePaymentSheetProps {
  visible: boolean
  onClose: () => void
  invoice: ReceivePaymentInvoice | null
  /** Called after a successful submission (the parent refreshes its view). */
  onRecorded?: () => void
}

/** The user-facing wording for each not-allowed reason (presentation of
 *  the backend's stable reason values — never a client-side policy). */
const REASON_NOTICES: Record<string, string> = {
  cancelled: 'This invoice is cancelled — payments can no longer be recorded against it.',
  paid_in_full: 'This invoice is already paid in full.',
  no_open_year: 'No open financial year — payments can only be recorded in the open year.',
  empty_date_window: "This bill's date does not allow a payment in the open financial year yet.",
}

/** One summary chip of the invoice's figures. */
function SummaryChip({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={styles.chip}>
      <Text style={styles.chipLabel}>{label}</Text>
      <Text style={[styles.chipValue, tone != null ? { color: tone } : null]}>{value}</Text>
    </View>
  )
}

export function ReceivePaymentSheet({ visible, onClose, invoice, onRecorded }: ReceivePaymentSheetProps) {
  const queryClient = useQueryClient()

  // The authoritative action context — fetched ONLY while the sheet is
  // actually open (action-scoped).
  const contextQuery = usePaymentContext('sale', invoice?.id, visible && !!invoice)
  const ctx: PaymentContext | null = contextQuery.data ?? null

  const [amount, setAmount] = useState('')
  const [date, setDate] = useState('')
  const [bankId, setBankId] = useState('')
  const [modeId, setModeId] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)

  // (Re)initialize from the FRESH context whenever the sheet opens (or the
  // context lands). The prefill key binds to the context's data timestamp:
  // the fields are (re)applied only once fresh data for the current target
  // arrives — never from a stale cache, and never again after the user
  // edits (no fetch happens while the sheet stays open).
  const todayISO = new Date().toISOString().split('T')[0]
  const prefillKey =
    visible && invoice && ctx && !contextQuery.isFetching
      ? `${invoice.id}:${contextQuery.dataUpdatedAt}`
      : null
  const [appliedKey, setAppliedKey] = useState<string | null>(null)
  if (prefillKey !== appliedKey) {
    setAppliedKey(prefillKey)
    if (invoice != null && ctx != null) {
      setAmount(String(ctx.due))
      // Today clamped into the admissible window (presentational default —
      // the server revalidates the submitted date).
      const minimumDate = ctx.minimum_date
      const maximumDate = ctx.maximum_date
      setDate(
        minimumDate && maximumDate
          ? todayISO < minimumDate
            ? minimumDate
            : todayISO > maximumDate
              ? maximumDate
              : todayISO
          : todayISO,
      )
      setBankId('')
      setModeId('')
      setSubmitError(null)
      setAttempted(false)
    }
  }

  // The business constraints (server-owned): the amount bound and the
  // admissible date window.
  const maximumAmount = ctx?.maximum_amount ?? null
  const minimumDate = ctx?.minimum_date ?? null
  const maximumDate = ctx?.maximum_date ?? null

  const bankAccounts = ctx?.accounts ?? []
  const paymentModes = ctx?.payment_modes ?? []
  const selectedBank = bankAccounts.find((b) => b.id === bankId)
  const applicableModes = paymentModes.filter((m) => m.bank_account_id === bankId)
  // A non-cash account with NO configured payment modes: the mode field
  // would otherwise be a required dropdown with nothing to select — guide
  // the user to add one (the guidance also becomes the submit error).
  const noModesAvailable = !!selectedBank && !selectedBank.is_cash && applicableModes.length === 0

  const accountOptions: PickerFieldOption[] = bankAccounts.map((b) => ({
    value: b.id,
    label: `${b.name}${b.is_cash ? ' (Cash)' : ''}`,
  }))
  const modeOptions: PickerFieldOption[] = applicableModes.map((m) => ({
    value: m.id,
    label: m.name,
  }))

  // ── Validation (per field; immediate feedback from the BACKEND
  //    constraints — the receive_payment RPC stays authoritative at
  //    submit time) ──
  const errors = {
    amount: (() => {
      const parsedAmount = Number(amount)
      if (!amount.trim() || Number.isNaN(parsedAmount) || parsedAmount <= 0) {
        return 'Enter an amount greater than zero.'
      }
      if (maximumAmount !== null && parsedAmount > maximumAmount) {
        return 'Amount cannot be greater than the balance due.'
      }
      return null
    })(),
    date: !date
      ? 'Date is required.'
      : minimumDate && maximumDate && (date < minimumDate || date > maximumDate)
        ? `Payment date must be between ${minimumDate} and ${maximumDate}.`
        : null,
    account: !bankId ? 'Select an account.' : null,
    mode:
      selectedBank && !selectedBank.is_cash && !modeId
        ? noModesAvailable
          ? 'Add a payment mode to this account first.'
          : 'Select a payment mode.'
        : null,
  }
  const show = (error: string | null) => (attempted ? error : null)

  const summary = ctx ?? (invoice ? { total: invoice.total, paid: invoice.paid, due: invoice.due } : null)
  // While the authoritative context is unresolved the form's REAL
  // structure renders (labels, inputs, pickers — disabled).
  const ctxPending = contextQuery.isLoading || !ctx
  const notAllowedNotice = ctx && !ctx.allowed ? (REASON_NOTICES[ctx.reason ?? ''] ?? null) : null

  const handleSubmit = async () => {
    if (!invoice || !ctx?.allowed) return
    setAttempted(true)
    setSubmitError(null)
    if (Object.values(errors).some(Boolean)) return
    setSubmitting(true)
    try {
      await receivePayment({
        saleId: invoice.id,
        amount: Number(amount),
        date,
        bankAccountId: bankId,
        paymentModeId: modeId || null,
      })
      // The payment is recorded in the OPEN year while the bill keeps its
      // own (possibly closed) year and its live paid/due moves — the
      // centralized semantic invalidation refreshes both views.
      await Promise.all([
        invalidateSales(queryClient, invoice.id),
        invalidateAccountMoney(queryClient),
      ])
      onRecorded?.()
      onClose()
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to record the payment.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <ModalSheet visible={visible && !!invoice} onClose={() => !submitting && onClose()}>
      <Text accessibilityRole="header" style={styles.title}>
        Receive Payment
      </Text>

      {invoice != null ? (
        <View style={styles.body}>
          {notAllowedNotice != null ? (
            <View style={styles.noticeBand}>
              <Text style={styles.noticeText}>{notAllowedNotice}</Text>
            </View>
          ) : null}

          {/* The invoice summary row. */}
          <View style={styles.invoiceRow}>
            <View style={styles.invoiceBlock}>
              <Text style={styles.chipLabel}>Invoice</Text>
              <Text numberOfLines={1} style={styles.invoiceValue}>
                {invoice.billNumber}
              </Text>
            </View>
            <View style={[styles.invoiceBlock, styles.invoiceBlockRight]}>
              <Text style={styles.chipLabel}>Customer</Text>
              <Text numberOfLines={1} style={styles.invoiceValue}>
                {invoice.partyName ?? '—'}
              </Text>
            </View>
          </View>

          {summary != null ? (
            <View style={styles.chipRow}>
              <SummaryChip label="Total" value={`₹${formatMoney(summary.total)}`} />
              <SummaryChip label="Received" value={`₹${formatMoney(summary.paid)}`} tone={SUCCESS} />
              <SummaryChip label="Due" value={`₹${formatMoney(summary.due)}`} tone={DANGER} />
            </View>
          ) : null}

          {/* The form's real fields render immediately; only their VALUES
              wait for the authoritative context. */}
          <View style={styles.form}>
            <MoneyField
              label="Amount"
              value={amount}
              onChangeText={(v) => {
                setAmount(v)
                if (submitError != null) setSubmitError(null)
              }}
              error={show(errors.amount)}
              placeholder="0.00"
              editable={!ctxPending}
            />
            <DateField
              label="Date"
              value={date}
              onChangeText={(v) => {
                setDate(v)
                if (submitError != null) setSubmitError(null)
              }}
              error={show(errors.date)}
              editable={!ctxPending}
              placeholder="YYYY-MM-DD"
            />
            <PickerField
              label="Account"
              value={bankId}
              options={accountOptions}
              onSelect={(v) => {
                setBankId(v)
                setModeId('')
              }}
              placeholder={ctxPending ? 'Loading…' : 'Select account'}
              sheetTitle="Select account"
              loading={ctxPending}
              disabled={ctxPending}
              error={show(errors.account)}
              required
            />
            {selectedBank && !selectedBank.is_cash ? (
              <PickerField
                label="Payment Mode"
                value={modeId}
                options={modeOptions}
                onSelect={setModeId}
                placeholder={noModesAvailable ? 'Add a payment mode to this account first.' : 'Select mode'}
                sheetTitle="Select payment mode"
                emptyMessage="Add a payment mode to this account first."
                disabled={ctxPending}
                error={show(errors.mode)}
                required
              />
            ) : null}

            {/* The reserved submit-error line — never a layout shift. */}
            <View style={styles.errorRow}>
              {submitError != null ? (
                <Text accessibilityRole="alert" style={styles.submitError}>
                  {submitError}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={styles.actions}>
            <Button title="Cancel" variant="outline" onPress={onClose} disabled={submitting} fullWidth />
            <Button
              title="Receive Payment"
              onPress={() => void handleSubmit()}
              loading={submitting}
              disabled={!ctx?.allowed}
              fullWidth
            />
          </View>
        </View>
      ) : null}
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  body: {
    gap: SPACE.md,
  },
  noticeBand: {
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  noticeText: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  invoiceRow: {
    flexDirection: 'row',
    gap: SPACE.md,
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  invoiceBlock: {
    flex: 1,
    gap: 2,
  },
  invoiceBlockRight: {
    alignItems: 'flex-end',
  },
  invoiceValue: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  chipRow: {
    flexDirection: 'row',
    gap: SPACE.sm,
  },
  chip: {
    flex: 1,
    alignItems: 'center',
    gap: SPACE.xs,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingVertical: SPACE.sm,
  },
  chipLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  chipValue: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  form: {
    gap: SPACE.xs,
  },
  errorRow: {
    minHeight: FONT.caption + SPACE.sm,
    justifyContent: 'center',
  },
  submitError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
})
