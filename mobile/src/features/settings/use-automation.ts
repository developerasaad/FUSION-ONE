// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Messaging automation — the MOBILE mirror of the web settings binding
 * (web/src/features/settings/AutomationManageDialog.tsx's
 * useAutomationSettings): the five automatic-sending switches
 * (`message_settings`) with per-row optimistic save through the existing
 * PUT /api/message/settings patch API, per-row saving state, and rollback
 * on failure. Owner-only editing (the same UX gate; the backend re-verifies).
 *
 * The five switches' field catalogue (key + label) is the canonical
 * AUTO_SEND_FIELDS in @fusion-one/core (domains/settings/contracts.ts).
 */
import { useEffect, useRef, useState } from 'react'

import { useSession } from '@/platform/session'
import { useMessageSettings, useUpdateMessageSettings } from '@/features/messaging/queries'
import type { AutomationSwitchKey, MessageSettings } from '@fusion-one/core'

const NEUTRAL: MessageSettings = {
  autoSendSale: false,
  autoSendPurchase: false,
  autoSendProforma: false,
  autoSendReceiptIn: false,
  autoSendReceiptOut: false,
}

/**
 * The automation card's read + per-row optimistic-toggle hook.
 *
 * Returns:
 *   - `settings`  the current switch states (server-authoritative once the
 *                read resolves; NEUTRAL all-off while pending so the rows
 *                render real disabled switches from frame 1)
 *   - `pending`   true while the initial read is in flight
 *   - `saving`    the set of keys currently being persisted (per-row saving
 *                 state — only the affected row shows "Saving…")
 *   - `toggle`    the optimistic per-row toggle: flips the local state
 *                 immediately, fires a single-key PUT, rolls back on error
 *                 (the rollback error line is the caller's reserved slot),
 *                 removes the key from `saving` on settle
 *   - `isOwner`   echoed from the session so the card can disable the
 *                 switches for non-owners
 */
export function useAutomationSettings() {
  const { isOwner } = useSession()
  const settingsQuery = useMessageSettings()
  const updateMutation = useUpdateMessageSettings()

  const [switches, setSwitches] = useState<MessageSettings>(() =>
    settingsQuery.data ? settingsQuery.data.settings : NEUTRAL,
  )
  const [saving, setSaving] = useState<ReadonlySet<AutomationSwitchKey>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  const loadedRef = useRef(settingsQuery.isSuccess)
  useEffect(() => {
    if (loadedRef.current || !settingsQuery.data) return
    loadedRef.current = true
    setSwitches(settingsQuery.data.settings)
  }, [settingsQuery.data])

  const pending = settingsQuery.isLoading

  const toggle = (key: AutomationSwitchKey, next: boolean) => {
    if (!isOwner) return
    if (saving.has(key)) return // prevent duplicate submissions while saving
    const previous = switches[key]
    // Optimistic: flip the local state immediately.
    setSwitches((current) => ({ ...current, [key]: next }))
    setSaving((current) => new Set(current).add(key))
    setError(null)
    updateMutation.mutate(
      { [key]: next },
      {
        onError: (cause) => {
          // Roll back the optimistic flip on failure; the caller surfaces
          // the human-readable error in its reserved slot.
          setSwitches((current) => ({ ...current, [key]: previous }))
          setError(cause instanceof Error ? cause.message : 'Unable to change automatic sending')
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
    error,
    clearError: () => setError(null),
    toggle,
    isOwner,
  }
}
