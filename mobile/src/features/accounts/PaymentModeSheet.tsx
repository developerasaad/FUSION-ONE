// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * PaymentModeSheet — the mobile Add Payment Mode sheet (the native
 * counterpart of the web target's AccountsPage mode modal, over the SAME
 * core banking-setup endpoint: POST /api/payment-modes — a new mode bound
 * to its bank account). Modes belong to non-cash accounts only (the account
 * card's Add control appears there); removal happens at the card with the
 * platform destructive confirmation.
 *
 * ROLE: the banking-setup management surface is owner-only on mobile (gated
 * by useSession().isOwner at the call site); the backend re-verifies the
 * accounts.write permission authoritatively.
 */
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { DANGER, FONT, SPACE, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { ModalSheet } from '@/ui/ModalSheet'
import { invalidateBanking } from '@/features/invalidate'
import { createPaymentMode } from './mutations'
import { ApiError } from '@/platform/api/client'

export interface PaymentModeSheetProps {
  visible: boolean
  onClose: () => void
  /** The bank account the new mode binds to (the card that opened it). */
  bankAccountId: string
  /** The account's display name (the sheet's guidance line). */
  bankAccountName: string
}

export function PaymentModeSheet({
  visible,
  onClose,
  bankAccountId,
  bankAccountName,
}: PaymentModeSheetProps) {
  const queryClient = useQueryClient()

  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  // Reset the form on every open (the same fresh cycle the web modal runs).
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const seedKey = visible ? bankAccountId : null
  if (seedKey !== loadedFor) {
    setLoadedFor(seedKey)
    setName('')
    setSaving(false)
    setAttempted(false)
    setSubmitError(null)
  }

  const error = !name.trim() ? 'Mode name is required.' : null
  const showError = attempted ? error : null

  const handleSubmit = async () => {
    // Duplicate-submission protection: the saving state locks the submit.
    if (saving) return
    setAttempted(true)
    setSubmitError(null)
    if (error != null) return

    setSaving(true)
    try {
      await createPaymentMode(bankAccountId, name.trim())
      await invalidateBanking(queryClient)
      onClose()
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to add the mode.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={() => !saving && onClose()}>
      <Text accessibilityRole="header" style={styles.title}>
        Add Payment Mode
      </Text>

      <View style={styles.form}>
        <Text style={styles.accountLine}>For {bankAccountName}</Text>
        <Field
          label="Mode Name"
          required
          value={name}
          onChangeText={setName}
          error={showError}
          placeholder="e.g. UPI, Card, Bank Transfer"
          autoFocus={visible}
        />
        <Text style={styles.note}>
          Payment modes help track where money comes from within this account.
        </Text>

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
        <Button title="Save" onPress={() => void handleSubmit()} loading={saving} fullWidth />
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
  accountLine: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  note: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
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
