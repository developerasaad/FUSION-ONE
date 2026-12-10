// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * AccountNameSheet — the mobile Add/Edit Bank Account sheet (the native
 * counterpart of the web target's AccountsPage account modal, over the
 * SAME core banking-setup endpoints: POST /api/bank-accounts for a new
 * account, PUT /api/bank-accounts/{id} for a rename). The server provisions
 * a created account as non-cash (cash accounts come only from the store
 * setup); there is no account delete in the product.
 *
 * ROLE: the banking-setup management surface is owner-only on mobile (gated
 * by useSession().isOwner at the call site); the backend re-verifies the
 * accounts.write permission authoritatively.
 */
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { BankAccountRow } from '@fusion-one/core'
import { DANGER, FONT, SPACE, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { ModalSheet } from '@/ui/ModalSheet'
import { invalidateBanking } from '@/features/invalidate'
import { createBankAccount, renameBankAccount } from './mutations'
import { ApiError } from '@/platform/api/client'

export interface AccountNameSheetProps {
  visible: boolean
  onClose: () => void
  /** The account being renamed, or null when creating. */
  editing: BankAccountRow | null
}

export function AccountNameSheet({ visible, onClose, editing }: AccountNameSheetProps) {
  const queryClient = useQueryClient()

  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  // Reset the form to the target's state on every open (the same fresh
  // cycle the web modal runs).
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const seedKey = visible ? (editing?.id ?? 'new') : null
  if (seedKey !== loadedFor) {
    setLoadedFor(seedKey)
    setName(editing?.name ?? '')
    setSaving(false)
    setAttempted(false)
    setSubmitError(null)
  }

  const error = !name.trim() ? 'Account name is required.' : null
  const showError = attempted ? error : null

  const handleSubmit = async () => {
    // Duplicate-submission protection: the saving state locks the submit.
    if (saving) return
    setAttempted(true)
    setSubmitError(null)
    if (error != null) return

    setSaving(true)
    try {
      if (editing != null) {
        await renameBankAccount(editing.id, name.trim())
      } else {
        // The server provisions the account as non-cash (the product's
        // only account-creation path — cash accounts come from the store
        // setup).
        await createBankAccount(name.trim())
      }
      await invalidateBanking(queryClient)
      onClose()
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to save the account.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={() => !saving && onClose()}>
      <Text accessibilityRole="header" style={styles.title}>
        {editing != null ? 'Edit Account' : 'Add Bank Account'}
      </Text>

      <View style={styles.form}>
        <Field
          label="Account Name"
          required
          value={name}
          onChangeText={setName}
          error={showError}
          placeholder="e.g. HDFC Current Account"
          autoFocus={visible}
        />
        {editing?.is_cash ? (
          <Text style={styles.note}>Cash accounts keep their cash identity — only the name changes.</Text>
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
