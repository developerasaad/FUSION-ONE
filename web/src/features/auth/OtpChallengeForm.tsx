// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The shared OTP challenge surface — ONE component every verification-code
 * entry renders (login MFA, forgot-password, account-setup verification,
 * email-change confirmation, identity verification). It owns: the masked
 * email destination banner, the six-cell OTP control, the expiry countdown
 * (driven by the server's challengeExpiresAt), and the resend countdown
 * (driven by the server's resendAvailableAt).
 *
 * There is no channel selection anywhere — the code always rides email, so
 * the ONE resend action ("Resend code") is the only delivery control. The
 * parent supplies the challenge state and the verify/send callbacks (all
 * through the preauth HttpOnly cookie; no tokens exist in the browser).
 */
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/components/ui/utils'
import { cooldownSeconds } from '@/features/auth/api'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { OtpInput } from '@/features/auth/OtpInput'
import { Mail, RefreshCw } from 'lucide-react'

export interface ChallengeState {
  /** Masked email destination the code went to. */
  destinationMask?: string
  /** RFC3339 — when the active OTP challenge expires. */
  challengeExpiresAt?: string
  /** RFC3339 — when the next resend is allowed (absent = now). */
  resendAvailableAt?: string
}

export interface ChallengeCardProps {
  /** The current challenge (from the flow's stage-1 response or status). */
  challenge: ChallengeState
  /** Verify the entered code. Resolve → flow continues; reject → error
   *  toast (the parent decides whether the flow restarts). */
  onVerify: (code: string) => Promise<void>
  /** Send the CURRENT code to email again. The SAME still-active code is
   *  re-delivered; the server mints a new one only when the current is no
   *  longer usable. */
  onSend: () => Promise<ChallengeState>
  /** Verify-button label (flow-specific: "Sign In" / "Continue"). */
  verifyLabel?: string
  /** Hint shown above the input. */
  prompt?: string
}

/** mm:ss remaining until the challenge expires (null when absent/past). */
function expirySeconds(expiresAt: string | undefined, now = Date.now()): number | null {
  if (!expiresAt) return null
  const remaining = Math.ceil((new Date(expiresAt).getTime() - now) / 1000)
  return remaining > 0 ? remaining : null
}

function formatMmss(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function OtpChallengeForm({
  challenge,
  onVerify,
  onSend,
  verifyLabel = 'Verify',
  prompt,
}: ChallengeCardProps) {
  const [code, setCode] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [sending, setSending] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const { error } = useToast()

  const [challengeState, setChallengeState] = useState<ChallengeState>(challenge)
  useEffect(() => setChallengeState(challenge), [challenge])

  // The resend countdown ticks from the server-provided window.
  const [remaining, setRemaining] = useState(() => cooldownSeconds(challengeState.resendAvailableAt))
  useEffect(() => {
    setRemaining(cooldownSeconds(challengeState.resendAvailableAt))
  }, [challengeState.resendAvailableAt])
  useEffect(() => {
    if (remaining <= 0) return
    const t = setTimeout(() => setRemaining((r) => r - 1), 1000)
    return () => clearTimeout(t)
  }, [remaining])

  // The expiry countdown ticks from the server-provided challenge window.
  const [expiresIn, setExpiresIn] = useState(() => expirySeconds(challengeState.challengeExpiresAt))
  useEffect(() => {
    setExpiresIn(expirySeconds(challengeState.challengeExpiresAt))
  }, [challengeState.challengeExpiresAt])
  useEffect(() => {
    if (expiresIn === null || expiresIn <= 0) return
    const t = setTimeout(() => setExpiresIn((s) => (s === null ? null : s - 1)), 1000)
    return () => clearTimeout(t)
  }, [expiresIn])

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = code.trim()
    if (!/^\d{6}$/.test(trimmed)) {
      setFormError('Enter the 6-digit code.')
      return
    }
    setFormError(null)
    setVerifying(true)
    try {
      await onVerify(trimmed)
      // Flow continues (parent navigates); nothing to reset here.
    } catch (err) {
      const message = authErrorCopy(err)
      setFormError(message)
      error('Verification Failed', message)
    } finally {
      setVerifying(false)
    }
  }

  const handleSend = async () => {
    setSending(true)
    setFormError(null)
    try {
      setChallengeState(await onSend())
      // The OTP field is NOT cleared on a successful send: re-delivering
      // the SAME still-active code must never reset what the user already
      // typed (mandate). A genuinely NEW challenge (expired/exhausted →
      // fresh code minted) carries a new destinationMask/expiry and the
      // user clears/edits the field themselves; an invalid verification
      // response also does not auto-clear (the user sees the error and
      // corrects the code).
    } catch (err) {
      error('Could Not Send Code', authErrorCopy(err))
    } finally {
      setSending(false)
    }
  }

  const busy = verifying || sending

  return (
    <form onSubmit={handleVerify} className="space-y-5" noValidate>
      {/* Where the code went — the masked email destination only. */}
      <div
        className="rounded-xl border border-slate-200 bg-slate-50/70 p-4"
        data-testid="otp-destination"
      >
        <p className="text-sm font-medium text-slate-900">
          {prompt ?? 'We sent a verification code.'}
        </p>
        <ul className="mt-1.5 space-y-1">
          {challengeState.destinationMask ? (
            <li className="flex items-center gap-2 text-sm text-slate-600">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-slate-500 ring-1 ring-slate-200">
                <Mail className="h-4 w-4" aria-hidden />
              </span>
              Email{' '}
              <span className="font-medium text-slate-800">{challengeState.destinationMask}</span>
            </li>
          ) : (
            <li className="flex items-center gap-2 text-sm text-slate-600">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-slate-500 ring-1 ring-slate-200">
                <Mail className="h-4 w-4" aria-hidden />
              </span>
              Email
            </li>
          )}
        </ul>
        <p className="mt-2 text-xs text-slate-400" data-testid="otp-expiry">
          {expiresIn !== null && expiresIn > 0
            ? `The code expires in ${formatMmss(expiresIn)}.`
            : 'The code expires a few minutes after it was sent.'}
        </p>
      </div>

      <div className="space-y-2">
        <OtpInput
          value={code}
          onChange={(v) => {
            setCode(v)
            if (formError) setFormError(null)
          }}
          invalid={formError !== null}
          autoFocus
          disabled={busy}
        />
        {/* Reserved error line — the control's error state never shifts layout. */}
        <p
          className={cn(
            'pl-1 text-xs text-red-600 transition-opacity',
            formError ? 'opacity-100' : 'pointer-events-none select-none opacity-0',
          )}
          role={formError ? 'alert' : undefined}
        >
          {formError ?? '\u00A0'}
        </p>
      </div>

      <Button
        type="submit"
        className="h-11 w-full text-base"
        isLoading={verifying}
        disabled={code.trim().length !== 6 || busy}
      >
        {verifyLabel}
      </Button>

      <div className="flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={() => handleSend()}
          disabled={busy || remaining > 0}
          className={cn(
            'inline-flex h-8 items-center gap-1.5 text-xs font-medium transition-colors',
            remaining > 0 || busy
              ? 'cursor-not-allowed text-slate-400'
              : 'text-slate-700 hover:text-slate-900',
          )}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', sending && 'animate-spin')} aria-hidden />
          {remaining > 0
            ? `Resend code in ${remaining}s`
            : sending
              ? 'Sending…'
              : 'Resend code'}
        </button>
      </div>
    </form>
  )
}
