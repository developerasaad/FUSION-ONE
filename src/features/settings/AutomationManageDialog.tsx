// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Messaging automation — the five automatic-sending switches
 * (`message_settings`), presented INLINE on the Settings page.
 *
 * The dialog wrapper is GONE (the Settings mandate removed it): the five
 * switches render directly in the Messaging automation card as compact
 * title + Switch rows (no per-row descriptions — the labels are
 * self-explanatory and the card stays dense), with a proper accessible
 * Switch control, per-row optimistic save through the existing
 * PUT /api/message/settings patch API, per-row saving state, and rollback
 * on failure. The automation logic itself is unchanged — owner-only
 * editing, the same five switches, the same partial-patch persistence.
 *
 * This module exports:
 *   - `AUTO_SEND_FIELDS`  the five field definitions (key + label)
 *   - `useAutomationSettings()`  the read+local-state hook for the inline card
 *   - `useAutomationSummary()`  the {enabled,disabled} summary for any
 *                               summary surface (kept for backwards
 *                               compatibility with the existing tests +
 *                               any future summary consumer)
 */
import { useEffect, useRef, useState } from 'react'
import { useSession } from '@/components/providers/SessionProvider'
import { useToast } from '@/components/ui/Toast'
import { useMessageSettings, useUpdateMessageSettings } from '@/features/messaging/queries'
import type { MessageSettings } from '@/platform/messaging/types'

type AutoSendKey = keyof MessageSettings

export const AUTO_SEND_FIELDS: ReadonlyArray<{ key: AutoSendKey; label: string }> = [
  { key: 'autoSendSale', label: 'Sales Invoice' },
  { key: 'autoSendPurchase', label: 'Purchase Bill' },
  { key: 'autoSendProforma', label: 'Quotation / Proforma' },
  { key: 'autoSendReceiptIn', label: 'Payment Receipt (In)' },
  { key: 'autoSendReceiptOut', label: 'Payment Receipt (Out)' },
]

const NEUTRAL: MessageSettings = {
  autoSendSale: false,
  autoSendPurchase: false,
  autoSendProforma: false,
  autoSendReceiptIn: false,
  autoSendReceiptOut: false,
}

/**
 * The inline automation card's read + per-row optimistic-toggle hook.
 *
 * Returns:
 *   - `settings`   the current switch states (server-authoritative once the
 *                  read resolves; NEUTRAL all-off while pending so the rows
 *                  render real disabled switches from frame 1, never a
 *                  whole-card skeleton)
 *   - `pending`    true while the initial read is in flight
 *   - `saving`    the set of keys currently being persisted (per-row saving
 *                 state — only the affected row shows "Saving…", the rest
 *                 stay interactive)
 *   - `toggle`    the optimistic per-row toggle: flips the local state
 *                 immediately, fires a single-key PUT, rolls back on error
 *                 with a human-readable toast, removes the key from `saving`
 *                 on settle
 *   - `isOwner`   echoed from the session so the card can disable the
 *                 switches for non-owners
 */
export function useAutomationSettings() {
  const { isOwner } = useSession()
  const { error } = useToast()
  const settingsQuery = useMessageSettings()
  const updateMutation = useUpdateMessageSettings()

  const [switches, setSwitches] = useState<MessageSettings>(() =>
    settingsQuery.data ? settingsQuery.data.settings : NEUTRAL,
  )
  const [saving, setSaving] = useState<Set<AutoSendKey>>(() => new Set())
  const loadedRef = useRef(settingsQuery.isSuccess)
  useEffect(() => {
    if (loadedRef.current || !settingsQuery.data) return
    loadedRef.current = true
    setSwitches(settingsQuery.data.settings)
  }, [settingsQuery.data])

  const pending = settingsQuery.isLoading

  const toggle = (key: AutoSendKey, next: boolean) => {
    if (!isOwner) return
    if (saving.has(key)) return // prevent duplicate submissions while this setting saves
    const previous = switches[key]
    // Optimistic: flip the local state immediately.
    setSwitches((current) => ({ ...current, [key]: next }))
    setSaving((current) => new Set(current).add(key))
    updateMutation.mutate(
      { [key]: next },
      {
        onError: (cause) => {
          // Roll back the optimistic flip on failure; clear human-readable feedback.
          setSwitches((current) => ({ ...current, [key]: previous }))
          error('Update failed', cause instanceof Error ? cause.message : 'Unable to change automatic sending')
        },
        onSettled: () => {
          setSaving((current) => {
            const nextSet = new Set(current)
            nextSet.delete(key)
            return nextSet
          })
        },
      },
    )
  }

  return {
    settings: switches,
    pending,
    saving,
    toggle,
    isOwner,
  }
}

/**
 * The five automation switches' labels + which are enabled, for any summary
 * surface. Returns null while the settings read is unresolved.
 *
 * Kept for backwards compatibility with the existing test suite + any future
 * summary consumer; the inline Settings card uses `useAutomationSettings`
 * directly.
 */
export function useAutomationSummary(): { enabled: string[]; disabled: string[] } | null {
  const settingsQuery = useMessageSettings()
  if (!settingsQuery.data) return null
  const s = settingsQuery.data.settings
  const enabled: string[] = []
  const disabled: string[] = []
  for (const field of AUTO_SEND_FIELDS) {
    if (s[field.key]) enabled.push(field.label)
    else disabled.push(field.label)
  }
  return { enabled, disabled }
}
