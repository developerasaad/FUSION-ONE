// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * AddFundsSheet — the mobile Add Funds sheet (the native counterpart of the
 * web target's AccountsPage Add Funds modal, over the SAME core funds
 * movement: POST /api/accounts/add-funds with the open year's id).
 *
 * BUSINESS AUTHORITY: the funds movement posts into the OPEN financial year
 * — the RPC requires status 'open' and re-validates the date against it
 * authoritatively. The client renders the open year's bounds as the date
 * field's presentational clamp (the prefill); the account picker reads the
 * shared accounts directory. Validation mirrors the web modal exactly
 * (account required, an amount greater than zero, the date required) with
 * inline errors shown after the submit attempt. An account FUNDS movement
 * posts no payment-register row and touches no party's dues — the §45
 * invalidation split (invalidateAccountFunds).
 */
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { BankAccountRow, FYContext } from '@fusion-one/core'
import { DANGER, FONT, SPACE, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { DateField } from '@/ui/DateField'
import { Field } from '@/ui/Field'
import { MoneyField } from '@/ui/MoneyField'
import { ModalSheet } from '@/ui/ModalSheet'
import { PickerField } from '@/ui/PickerField'
import { clampToFinancialYear } from './api'
import { addFunds } from './mutations'
import { invalidateAccountFunds } from '@/features/invalidate'
import { ApiError } from '@/platform/api/client'

export interface AddFundsSheetProps {
  visible: boolean
  onClose: () => void
  /** The shared accounts directory (the picker's options). */
  accounts: BankAccountRow[]
  /** The resolved OPEN financial year (the movement posts into it). */
  openYear: FYContext
  /** A card's preselected account (the header button passes none). */
  preselectedAccountId?: string
}

/** The open-year date-bounds hint (presentational — the server
 *  re-validates). */
const boundsHint = (fy: FYContext) =>
  `Between ${fy.start_date} and ${fy.end_date} (the open year).`

export function AddFundsSheet({
  visible,
  onClose,
  accounts,
  openYear,
  preselectedAccountId,
}: AddFundsSheetProps) {
  const queryClient = useQueryClient()

  // ── Form state (the web modal's exact field set) ─────────────────────
  const [accountId, setAccountId] = useState(preselectedAccountId ?? '')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(() => clampToFinancialYear(openYear))
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  // ── Validation (the web modal's exact rules; the RPC stays the
  //    authoritative transaction-layer check) ──────────────────────────
  const parsedAmount = Number(amount)
  const errors = {
    account: !accountId ? 'Select an account.' : null,
    amount:
      !amount || Number.isNaN(parsedAmount) || parsedAmount <= 0
        ? 'Enter an amount greater than zero.'
        : null,
    date: !date ? 'Date is required.' : null,
  }
  const show = (error: string | null) => (attempted ? error : null)

  const accountOptions = accounts.map((a) => ({
    value: a.id,
    label: `${a.name}${a.is_cash ? ' (Cash)' : ''}`,
  }))

  const handleSubmit = async () => {
    // Duplicate-submission protection: the saving state locks the submit.
    if (saving) return
    setAttempted(true)
    setSubmitError(null)
    if (Object.values(errors).some(Boolean)) return

    setSaving(true)
    try {
      await addFunds({
        bank_account_id: accountId,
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
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to add funds.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={() => !saving && onClose()}>
      <Text accessibilityRole="header" style={styles.title}>
        Add Funds
      </Text>
      <Text style={styles.description}>
        Add money to an account in the open financial year.
      </Text>

      <View style={styles.form}>
        <PickerField
          label="Account"
          required
          value={accountId}
          options={accountOptions}
          onSelect={setAccountId}
          placeholder="Select account"
          sheetTitle="Select account"
          error={show(errors.account)}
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
          placeholder="e.g. Opening balance, cash deposit, etc."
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
        <Button
          title="Add Funds"
          onPress={() => void handleSubmit()}
          loading={saving}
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
  description: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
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
