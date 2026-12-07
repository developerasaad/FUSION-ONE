// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The shared OTP challenge surface — ONE component every verification-code
 * entry renders (login MFA, forgot-password, account-setup verification,
 * contact-change confirmation, identity verification). It owns: the
 * delivered-transports banner (the same active code may travel through
 * every verified transport), the six-cell OTP control, the resend
 * countdown (driven by the server's resendAvailableAt), and the
 * "Send code to email / WhatsApp" actions.
 *
 * It never knows the flow's purpose — the parent supplies the challenge
 * state and the verify/send callbacks (all through the preauth HttpOnly
 * cookie; no tokens exist in the browser).
 */
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/components/ui/utils'
import {
  channelLabel,
  cooldownSeconds,
  type AuthChannel,
  type DeliveredDestination,
} from '@/features/auth/api'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { OtpInput } from '@/features/auth/OtpInput'
import { Mail, MessageCircle, RefreshCw } from 'lucide-react'

export interface ChallengeState {
  channel?: AuthChannel
  destinationMask?: string
  channels?: AuthChannel[]
  deliveredTo?: DeliveredDestination[]
  resendAvailableAt?: string
}

export interface ChallengeCardProps {
  /** The current challenge (from the flow's stage-1 response or status). */
  challenge: ChallengeState
  /** Verify the entered code. Resolve → flow continues; reject → error
   *  toast (the parent decides whether the flow restarts). */
  onVerify: (code: string) => Promise<void>
  /** Send the CURRENT code through the given verified transport (empty =
   * the current one). The SAME still-active code is re-delivered; the
   * server mints a new one only when the current is no longer usable. */
  onSend: (channel?: AuthChannel) => Promise<ChallengeState>
  /** Verify-button label (flow-specific: "Sign In" / "Continue"). */
  verifyLabel?: string
  /** Hint shown above the input. */
  prompt?: string
}

function ChannelIcon({ channel }: { channel: AuthChannel }) {
  return channel === 'whatsapp' ? (
    <MessageCircle className="h-4 w-4" aria-hidden />
  ) : (
    <Mail className="h-4 w-4" aria-hidden />
  )
}

/** The delivered-transports banner: when the SAME active code went through
 * more than one transport, say exactly that — human language, never
 * technical delivery state. */
function DeliveredBanner({ deliveredTo }: { deliveredTo: DeliveredDestination[] }) {
  if (deliveredTo.length <= 1) return null
  return (
    <p className="text-sm text-slate-600" data-testid="same-code-banner">
      We sent the same verification code to:
    </p>
  )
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
  const [sending, setSending] = useState<AuthChannel | 'current' | null>(null)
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

  const otherChannels = useMemo(
    () => (challengeState.channels ?? []).filter((c) => c !== challengeState.channel),
    [challengeState.channels, challengeState.channel],
  )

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

  const handleSend = async (channel: AuthChannel | undefined) => {
    const key = channel ?? 'current'
    setSending(key)
    setFormError(null)
    try {
      setChallengeState(await onSend(channel))
      // The OTP field is NOT cleared on a successful send: re-delivering
      // the SAME still-active code through another transport must never
      // reset what the user already typed (mandate). A genuinely NEW
      // challenge (expired/exhausted → fresh code minted) carries a new
      // destinationMask/expiry and the user clears/edits the field
      // themselves; an invalid verification response also does not
      // auto-clear (the user sees the error and corrects the code).
    } catch (err) {
      error('Could Not Send Code', authErrorCopy(err))
    } finally {
      setSending(null)
    }
  }

  const busy = verifying || sending !== null

  return (
    <form onSubmit={handleVerify} className="space-y-5" noValidate>
      {/* Where the code went — masked destinations only. */}
      <div
        className="rounded-xl border border-slate-200 bg-slate-50/70 p-4"
        data-testid="otp-destination"
      >
        <p className="text-sm font-medium text-slate-900">
          {prompt ?? 'We sent a verification code.'}
        </p>
        <DeliveredBanner deliveredTo={challengeState.deliveredTo ?? []} />
        <ul className="mt-1.5 space-y-1">
          {(challengeState.deliveredTo ??
            (challengeState.channel
              ? [{ channel: challengeState.channel, destinationMask: challengeState.destinationMask ?? '' }]
              : [])).map(
            (d) => (
              <li key={d.channel} className="flex items-center gap-2 text-sm text-slate-600">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-slate-500 ring-1 ring-slate-200">
                  <ChannelIcon channel={d.channel} />
                </span>
                {channelLabel(d.channel)}{' '}
                <span className="font-medium text-slate-800">{d.destinationMask}</span>
              </li>
            ),
          )}
        </ul>
        <p className="mt-2 text-xs text-slate-400">The code expires a few minutes after it was sent.</p>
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
          onClick={() => handleSend(undefined)}
          disabled={busy || remaining > 0}
          className={cn(
            'inline-flex h-8 items-center gap-1.5 text-xs font-medium transition-colors',
            remaining > 0 || busy
              ? 'cursor-not-allowed text-slate-400'
              : 'text-slate-700 hover:text-slate-900',
          )}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', sending === 'current' && 'animate-spin')} aria-hidden />
          {remaining > 0
            ? `Resend code in ${remaining}s`
            : sending === 'current'
              ? 'Sending…'
              : 'Resend code'}
        </button>

        {otherChannels.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {otherChannels.map((channel) => (
              <button
                key={channel}
                type="button"
                onClick={() => handleSend(channel)}
                disabled={busy || remaining > 0}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 transition-colors hover:border-slate-900/30 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ChannelIcon channel={channel} />
                {sending === channel ? 'Sending…' : `Send code to ${channelLabel(channel).toLowerCase() === 'email' ? 'email' : 'WhatsApp'}`}
              </button>
            ))}
          </div>
        )}
      </div>
    </form>
  )
}
