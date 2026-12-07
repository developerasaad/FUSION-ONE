// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The sensitive-action wrapper — the §17 flow's frontend half. A sensitive
 * operation (changing email, adding a phone, changing password, removing
 * a phone) runs through here: when the backend answers
 * RECENT_VERIFICATION_REQUIRED, the reusable verification dialog opens,
 * and after a successful identity verification the ORIGINAL operation
 * resumes automatically — the user never repeats the action manually.
 */
import { useCallback, useRef, useState } from 'react'
import { RecentVerificationDialog } from '@/features/auth/RecentVerificationDialog'
import { isRecentVerificationRequired } from '@/features/auth/api'

export interface SensitiveActionState {
  /** Run a sensitive action (its RECENT_VERIFICATION_REQUIRED outcome opens
   *  the verification dialog and retries the action after success). */
  runSensitive: (actionLabel: string, action: () => Promise<void>) => Promise<void>
  /** The verification dialog — render it once where the actions live. */
  verificationDialog: React.ReactNode
}

export function useSensitiveAction(): SensitiveActionState {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const retryRef = useRef<(() => Promise<void>) | null>(null)

  const runSensitive = useCallback(async (actionLabel: string, action: () => Promise<void>) => {
    try {
      await action()
    } catch (err) {
      if (!isRecentVerificationRequired(err)) throw err
      // The session's proof of identity is stale: open the reusable
      // verification dialog; a successful verification retries the action.
      setLabel(actionLabel)
      retryRef.current = action
      setOpen(true)
    }
  }, [])

  const verificationDialog = (
    <RecentVerificationDialog
      isOpen={open}
      actionLabel={label}
      onVerified={async () => {
        const retry = retryRef.current
        retryRef.current = null
        if (retry) await retry()
      }}
      onClose={() => {
        retryRef.current = null
        setOpen(false)
      }}
    />
  )

  return { runSensitive, verificationDialog }
}
