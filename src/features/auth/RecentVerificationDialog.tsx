// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The ONE reusable identity-verification dialog (never a page). When a
 * sensitive operation answers RECENT_VERIFICATION_REQUIRED, the caller
 * opens this dialog with the operation it was performing; after a
 * successful verification the original operation resumes AUTOMATICALLY —
 * the user never repeats the action manually.
 *
 * The dialog uses the same channel-agnostic OTP architecture: a code is
 * delivered through a VERIFIED transport (the preferred one by default),
 * and "Send code to email / WhatsApp" re-delivers the SAME active code.
 * Wording stays human — no "step-up", "challenge", or "preauth".
 */
import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import {
  completeIdentityVerification,
  isRecentVerificationRequired,
  sendCurrentCode,
  startIdentityVerification,
  type PreauthStatus,
} from '@/features/auth/api'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { OtpChallengeForm } from '@/features/auth/OtpChallengeForm'

export interface RecentVerificationDialogProps {
  /** Open state (the caller drives it from the caught error). */
  isOpen: boolean
  /** What the user was doing — human wording, e.g. "changing your email". */
  actionLabel: string
  /** Re-run the paused operation after a successful verification. The
   * caller's retry receives its own errors (a second
   * RECENT_VERIFICATION_REQUIRED would re-open this dialog). */
  onVerified: () => Promise<void>
  /** Cancellation (the dialog closes; nothing else happens). */
  onClose: () => void
}

export function RecentVerificationDialog({
  isOpen,
  actionLabel,
  onVerified,
  onClose,
}: RecentVerificationDialogProps) {
  const { success, error } = useToast()
  const [status, setStatus] = useState<PreauthStatus | null>(null)
  const [starting, setStarting] = useState(false)
  const [resuming, setResuming] = useState(false)

  // Open → deliver the first code through the preferred verified transport.
  useEffect(() => {
    if (!isOpen) {
      setStatus(null)
      return
    }
    let cancelled = false
    setStarting(true)
    startIdentityVerification()
      .then((s) => {
        if (!cancelled) setStatus(s)
      })
      .catch((err) => {
        if (cancelled) return
        error('Could Not Send Code', authErrorCopy(err))
        onClose()
      })
      .finally(() => {
        if (!cancelled) setStarting(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  const handleVerify = async (code: string) => {
    await completeIdentityVerification(code)
    // Verified: resume the original operation automatically.
    setResuming(true)
    try {
      await onVerified()
      success('Identity Verified', 'You can continue.')
      onClose()
    } catch (err) {
      if (isRecentVerificationRequired(err)) {
        // The window lapsed mid-resume: re-verify once more.
        error('Verification Needed', 'For your security, verify your identity again.')
        const s = await startIdentityVerification()
        setStatus(s)
        return
      }
      throw err
    } finally {
      setResuming(false)
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Verify it's you"
      description={`For your security, confirm your identity before ${actionLabel}.`}
      className="max-w-md"
    >
      {starting || !status ? (
        <p className="py-6 text-center text-sm text-slate-500" role="status">
          Sending a verification code…
        </p>
      ) : resuming ? (
        <p className="py-6 text-center text-sm text-slate-500" role="status">
          Verified — continuing…
        </p>
      ) : (
        <OtpChallengeForm
          challenge={status}
          onVerify={handleVerify}
          onSend={async (channel) => sendCurrentCode(channel)}
          verifyLabel="Verify"
        />
      )}
    </Modal>
  )
}
