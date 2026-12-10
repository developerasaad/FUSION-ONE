// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * TransferFundsSheet — the mobile Transfer Funds sheet (the native
 * counterpart of the web target's AccountsPage Transfer modal, over the
 * SAME core funds movement: POST /api/accounts/transfer-funds with the open
 * year's id).
 *
 * BUSINESS AUTHORITY: the movement posts into the OPEN financial year — the
 * RPC requires status 'open' and re-validates the date against it
 * authoritatively. The source account's FY balance renders beside the
 * picker (the server fold's value — presentational guidance, never a
 * client-side gate; the server accepts the transfer regardless of the shown
 * balance). The destination picker excludes the source. Validation mirrors
 * the web modal exactly. A transfer posts no payment-register row and
 * touches no party's dues — the §45 invalidation split
 * (invalidateAccountFunds).
 */
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { BankAccountRow, FYContext } from '@fusion-one/core'
import { formatMoney } from '@fusion-one/core'
import { DANGER, FONT, SPACE, SUCCESS, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { DateField } from '@/ui/DateField'
import { Field } from '@/ui/Field'
import { MoneyField } from '@/ui/MoneyField'
import { ModalSheet } from '@/ui/ModalSheet'
import { PickerField } from '@/ui/PickerField'
import { clampToFinancialYear } from './api'
import { transferFunds } from './mutations'
import { invalidateAccountFunds } from '@/features/invalidate'
import { ApiError } from '@/platform/api/client'

export interface TransferFundsSheetProps {
  visible: boolean
  onClose: () => void
  /** The shared accounts directory (the pickers' options). */
  accounts: BankAccountRow[]
  /** The FY balance fold (the source balance guidance line). */
  balances: Record<string, number>
  /** The resolved OPEN financial year (the movement posts into it). */
  openYear: FYContext
  /** A card's preselected source account (the header button passes none). */
  preselectedFromId?: string
}

/** The open-year date-bounds hint (presentational — the server
 *  re-validates). */
const boundsHint = (fy: FYContext) =>
  `Between ${fy.start_date} and ${fy.end_date} (the open year).`

export function TransferFundsSheet({
  visible,
  onClose,
  accounts,
  balances,
  openYear,
  preselectedFromId,
}: TransferFundsSheetProps) {
  const queryClient = useQueryClient()

  // ── Form state (the web modal's exact field set) ─────────────────────
  const [fromId, setFromId] = useState(preselectedFromId ?? '')
  const [toId, setToId] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(() => clampToFinancialYear(openYear))
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  // The source account's FY balance (the server fold's value — the web
  // modal renders the same guidance line).
  const sourceBalance = fromId ? (balances[fromId] ?? 0) : null

  // ── Validation (the web modal's exact rules; the RPC stays the
  //    authoritative transaction-layer check) ──────────────────────────
  const parsedAmount = Number(amount)
  const errors = {
    from: !fromId ? 'Select a source account.' : null,
    to: !toId ? 'Select a destination account.' : null,
    amount:
      !amount || Number.isNaN(parsedAmount) || parsedAmount <= 0
        ? 'Enter an amount greater than zero.'
        : null,
    date: !date ? 'Date is required.' : null,
  }
  const show = (error: string | null) => (attempted ? error : null)

  const accountLabel = (a: BankAccountRow) => `${a.name}${a.is_cash ? ' (Cash)' : ''}`
  const fromOptions = accounts.map((a) => ({ value: a.id, label: accountLabel(a) }))
  const toOptions = accounts
    .filter((a) => a.id !== fromId)
    .map((a) => ({ value: a.id, label: accountLabel(a) }))

  const handleSubmit = async () => {
    // Duplicate-submission protection: the saving state locks the submit.
    if (saving) return
    setAttempted(true)
    setSubmitError(null)
    if (Object.values(errors).some(Boolean)) return

    setSaving(true)
    try {
      await transferFunds({
        from_bank_account_id: fromId,
        to_bank_account_id: toId,
        amount: parsedAmount,
        date,
        notes,
        financial_year_id: openYear.id,
      })
      // The §45 split: balances + the account ledger only (no payment
      // register, no party dues, no outstanding set).
      await invalidateAccountFunds(queryClient)
      onClose()
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to transfer funds.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={() => !saving && onClose()}>
      <Text accessibilityRole="header" style={styles.title}>
        Transfer Funds
      </Text>
      <Text style={styles.description}>
        Move money between accounts within the open financial year.
      </Text>

      <View style={styles.form}>
        <PickerField
          label="From Account"
          required
          value={fromId}
          options={fromOptions}
          onSelect={(v) => {
            setFromId(v)
            // Selecting the destination as source clears it (the web
            // modal's same rule — the destination excludes the source).
            if (v === toId) setToId('')
          }}
          placeholder="Select source"
          sheetTitle="Select source account"
          error={show(errors.from)}
        />
        {sourceBalance != null ? (
          <Text style={styles.balanceLine}>
            Balance:{' '}
            <Text
              style={[
                styles.balanceValue,
                { color: sourceBalance < 0 ? DANGER : SUCCESS },
              ]}
            >
              ₹{formatMoney(sourceBalance)}
            </Text>
          </Text>
        ) : null}
        <PickerField
          label="To Account"
          required
          value={toId}
          options={toOptions}
          onSelect={setToId}
          placeholder="Select destination"
          sheetTitle="Select destination account"
          error={show(errors.to)}
        />
        <MoneyField
          label="Amount"
          required
          value={amount}
          onChangeText={setAmount}
          error={show(errors.amount)}
          placeholder="0.00"
        />
        <DateField
          label="Date"
          required
          value={date}
          onChangeText={setDate}
          error={show(errors.date)}
          hint={boundsHint(openYear)}
          placeholder="YYYY-MM-DD"
        />
        <Field
          label="Notes (optional)"
          value={notes}
          onChangeText={setNotes}
          placeholder="e.g. Cash deposit to bank"
        />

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
        <Button title="Cancel" variant="outline" onPress={onClose} disabled={saving} fullWidth />
        <Button title="Transfer" onPress={() => void handleSubmit()} loading={saving} fullWidth />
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
  description: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  form: {
    gap: SPACE.xs,
  },
  balanceLine: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    marginTop: -SPACE.xs,
  },
  balanceValue: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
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
