// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useSensitiveAction — the MOBILE mirror of the web target's §17 wrapper
 * (web/src/features/auth/useSensitiveAction.tsx + RecentVerificationDialog):
 * a sensitive operation (changing the email, changing the password) runs
 * through here; when the backend answers RECENT_VERIFICATION_REQUIRED, the
 * reusable verification sheet opens (the OTP challenge over identity
 * send/verify), and after a successful identity verification the ORIGINAL
 * operation resumes automatically — the user never repeats the action.
 *
 * The sheet element is returned as `verificationSheet`; render it once
 * where the actions live (the same contract as the web hook).
 */
import { useCallback, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { alertDialog } from '@/platform/confirm'
import { authErrorCopy } from '@/features/auth/error-copy'

import {
  completeIdentityVerification,
  isRecentVerificationRequired,
  sendCurrentCode,
  startIdentityVerification,
  type PreauthStatus,
} from './api'
import { OtpChallengeSheet, type ChallengeState } from './OtpChallengeSheet'

export interface SensitiveActionState {
  /** Run a sensitive action (its RECENT_VERIFICATION_REQUIRED outcome opens
   *  the verification sheet and retries the action after success). */
  runSensitive: (actionLabel: string, action: () => Promise<void>) => Promise<void>
  /** The verification sheet — render it once where the actions live. */
  verificationSheet: ReactNode
}

export function useSensitiveAction(): SensitiveActionState {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [status, setStatus] = useState<PreauthStatus | null>(null)
  const [starting, setStarting] = useState(false)
  const [resuming, setResuming] = useState(false)
  const retryRef = useRef<(() => Promise<void>) | null>(null)

  const runSensitive = useCallback(async (actionLabel: string, action: () => Promise<void>) => {
    try {
      await action()
    } catch (err) {
      if (!isRecentVerificationRequired(err)) throw err
      // The session's proof of identity is stale: open the reusable
      // verification sheet; a successful verification retries the action.
      setLabel(actionLabel)
      retryRef.current = action
      setStarting(true)
      setOpen(true)
      setStatus(null)
      try {
        const s = await startIdentityVerification()
        setStatus(s)
      } catch (cause) {
        setOpen(false)
        alertDialog({ title: 'Could Not Send Code', message: authErrorCopy(cause) })
      } finally {
        setStarting(false)
      }
    }
  }, [])

  const handleVerified = useCallback(
    async (code: string): Promise<void> => {
      await completeIdentityVerification(code)
      // Verified: resume the original operation automatically.
      const retry = retryRef.current
      retryRef.current = null
      setResuming(true)
      try {
        if (retry != null) await retry()
        alertDialog({ title: 'Identity Verified', message: 'You can continue.' })
        setOpen(false)
      } catch (err) {
        if (isRecentVerificationRequired(err)) {
          // The window lapsed mid-resume: re-verify once more.
          alertDialog({
            title: 'Verification Needed',
            message: 'For your security, verify your identity again.',
          })
          const s = await startIdentityVerification()
          setStatus(s)
          return
        }
        throw err
      } finally {
        setResuming(false)
      }
    },
    [],
  )

  const verificationSheet = (
    <OtpChallengeSheet
      visible={open}
      onClose={() => {
        retryRef.current = null
        setOpen(false)
      }}
      title="Verify it's you"
      prompt={`For your security, confirm your identity before ${label}.`}
      challenge={
        starting || status == null
          ? {}
          : {
              destinationMask: status.destinationMask,
              challengeExpiresAt: status.challengeExpiresAt,
              resendAvailableAt: status.resendAvailableAt,
            }
      }
      onVerify={handleVerified}
      onSend={async () => {
        const next = await sendCurrentCode()
        const state: ChallengeState = {
          destinationMask: next.destinationMask,
          challengeExpiresAt: next.challengeExpiresAt,
          resendAvailableAt: next.resendAvailableAt,
        }
        return state
      }}
      verifyLabel="Verify"
      disabled={starting || resuming || status == null}
    />
  )

  return { runSensitive, verificationSheet }
}
