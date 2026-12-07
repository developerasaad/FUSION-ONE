// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Profile security dialogs: changing the email (prove-before-persist —
 * the OTP goes to the NEW address), adding/changing/removing the optional
 * WhatsApp number, changing the password, and the signed-in devices
 * manager. Every sensitive operation runs through the recent-verification
 * wrapper: a stale proof opens the reusable verification dialog and the
 * operation resumes automatically after it.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PasswordInput } from '@/components/ui/PasswordInput'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/components/ui/utils'
import {
  changePassword,
  channelLabel,
  confirmEmailChange,
  confirmPhoneChange,
  fetchSessions,
  removePhone,
  revokeSession,
  sendCurrentCode,
  setPreferredMfaChannel,
  startEmailChange,
  startPhoneChange,
  type AuthChannel,
  type ContactState,
  type SessionView,
} from '@/features/auth/api'
import { OtpChallengeForm, type ChallengeState } from '@/features/auth/OtpChallengeForm'
import { useSensitiveAction } from '@/features/auth/useSensitiveAction'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { Trash2, Clock, Mail, MessageCircle } from 'lucide-react'

/** One masked row of a dialog's verification stage. The prompt clearly
 * says what is being verified and where the code went — human copy, never
 * internal terms (challenge/channel/step-up). */
function ChallengeStage({
  challenge,
  onVerify,
  verifyLabel,
  purpose,
}: {
  challenge: ChallengeState
  onVerify: (code: string) => Promise<void>
  verifyLabel: string
  /** The verification purpose drives the human copy and which alternate
   * transports (if any) the form may offer. */
  purpose: 'email_change' | 'phone_change'
}) {
  const prompt =
    purpose === 'phone_change'
      ? `Enter the 6-digit code we sent to WhatsApp ${challenge.destinationMask ?? ''}.`.trim()
      : `Enter the 6-digit code we sent to ${challenge.destinationMask ?? 'your new email'}.`
  return (
    <OtpChallengeForm
      challenge={challenge}
      onVerify={onVerify}
      onSend={async (channel) => sendCurrentCode(channel)}
      verifyLabel={verifyLabel}
      prompt={prompt}
    />
  )
}

/** ── Change email ── prove-before-persist: the OTP goes to the NEW
 * address; the old verified email stays trusted until the proof. */
export function ChangeEmailDialog({
  isOpen,
  onClose,
  onContactsChanged,
}: {
  isOpen: boolean
  onClose: () => void
  onContactsChanged: () => void
}) {
  const { success, error } = useToast()
  const { runSensitive, verificationDialog } = useSensitiveAction()
  const [newEmail, setNewEmail] = useState('')
  const [challenge, setChallenge] = useState<ChallengeState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const close = () => {
    setChallenge(null)
    setNewEmail('')
    setFormError(null)
    onClose()
  }

  const start = async () => {
    const value = newEmail.trim()
    if (!value || !value.includes('@')) {
      setFormError('Enter a valid email address.')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      await runSensitive('changing your email', async () => {
        const status = await startEmailChange(value)
        // The email-change OTP proves the NEW email — email is the ONLY
        // transport. The backend never offers WhatsApp here (the
        // purpose-aware delivery rule), but pin the single allowed
        // channel explicitly so the form never renders an alternate-method
        // button even if a future status shape omits channels.
        setChallenge({
          channel: status.channel ?? 'email',
          destinationMask: status.destinationMask ?? value,
          channels: ['email'],
          resendAvailableAt: status.resendAvailableAt,
        })
      })
    } catch (err) {
      error('Could Not Start', authErrorCopy(err))
    } finally {
      setBusy(false)
    }
  }

  const confirm = async (code: string) => {
    await confirmEmailChange(code)
    success('Email Changed', 'Your email was updated and verified.')
    close()
    onContactsChanged()
  }

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={close}
        title={challenge ? 'Confirm your new email' : 'Change email'}
        className="max-w-md"
      >
        {challenge ? (
          <ChallengeStage challenge={challenge} onVerify={confirm} verifyLabel="Confirm Change" purpose="email_change" />
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-slate-500">
              We will send a verification code to the new address. Your current email stays active
              until the new one is verified.
            </p>
            <Input
              type="email"
              placeholder="new@example.com"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              autoFocus
              aria-invalid={formError != null}
            />
            {formError && (
              <p className="text-xs text-red-600" role="alert">
                {formError}
              </p>
            )}
            <Button className="w-full h-10" onClick={() => void start()} disabled={busy}>
              Send verification code
            </Button>
          </div>
        )}
      </Modal>
      {verificationDialog}
    </>
  )
}

/** ── WhatsApp number — add/change (OTP to the NEW number) and remove
 * (fresh-proof gated, no OTP to the number being removed). */
export function PhoneDialog({
  isOpen,
  onClose,
  contacts,
  onContactsChanged,
}: {
  isOpen: boolean
  onClose: () => void
  contacts: ContactState | undefined
  onContactsChanged: () => void
}) {
  const { success, error } = useToast()
  const { runSensitive, verificationDialog } = useSensitiveAction()
  const [newPhone, setNewPhone] = useState('')
  const [challenge, setChallenge] = useState<ChallengeState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const hasPhone = !!contacts?.phoneNumber
  const close = () => {
    setChallenge(null)
    setNewPhone('')
    setFormError(null)
    onClose()
  }

  const start = async () => {
    const value = newPhone.trim()
    if (!value || value.replace(/\D/g, '').length < 10) {
      setFormError('Enter a valid phone number (for example +919876543210).')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      await runSensitive(hasPhone ? 'changing your WhatsApp number' : 'adding a WhatsApp number', async () => {
        const status = await startPhoneChange(value)
        // The phone-change OTP proves the NEW phone — WhatsApp is the
        // ONLY transport. Pin it so the form never renders a "Send code to
        // email" button (the backend enforces it too, but the UI must not
        // even offer the invalid choice).
        setChallenge({
          channel: status.channel ?? 'whatsapp',
          destinationMask: status.destinationMask ?? value,
          channels: ['whatsapp'],
          resendAvailableAt: status.resendAvailableAt,
        })
      })
    } catch (err) {
      error('Could Not Start', authErrorCopy(err))
    } finally {
      setBusy(false)
    }
  }

  const confirm = async (code: string) => {
    await confirmPhoneChange(code)
    success('WhatsApp Number Verified', 'Your number was updated and verified.')
    close()
    onContactsChanged()
  }

  const remove = async () => {
    try {
      await runSensitive('removing your WhatsApp number', async () => {
        await removePhone()
        success('Number Removed', 'Verification codes will prefer email.')
        close()
        onContactsChanged()
      })
    } catch (err) {
      error('Could Not Remove', authErrorCopy(err))
    }
  }

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={close}
        title={challenge ? 'Confirm your new number' : hasPhone ? 'Change WhatsApp number' : 'Add WhatsApp number'}
        className="max-w-md"
      >
        {challenge ? (
          <ChallengeStage challenge={challenge} onVerify={confirm} verifyLabel="Confirm Change" purpose="phone_change" />
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-slate-500">
              We will send a WhatsApp verification code to the new number.{' '}
              {hasPhone
                ? 'Your current number stays active until the new one is verified.'
                : 'A verified number lets you receive verification codes on WhatsApp.'}
            </p>
            <Input
              type="tel"
              placeholder="+919876543210"
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              autoFocus
              aria-invalid={formError != null}
            />
            {formError && (
              <p className="text-xs text-red-600" role="alert">
                {formError}
              </p>
            )}
            <Button className="w-full h-10" onClick={() => void start()} disabled={busy}>
              Send verification code
            </Button>
            {hasPhone && (
              <div className="border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => void remove()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 hover:text-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove number
                </button>
                <p className="mt-1 text-[11px] text-slate-400">
                  Removing the number also switches your verification method back to email.
                </p>
              </div>
            )}
          </div>
        )}
      </Modal>
      {verificationDialog}
    </>
  )
}

/** ── Change password — a deliberate dialog (never permanent fields):
 * fresh proof + current password + new password; other sessions revoke. */
export function ChangePasswordDialog({
  isOpen,
  onClose,
}: {
  isOpen: boolean
  onClose: () => void
}) {
  const { success } = useToast()
  const { runSensitive, verificationDialog } = useSensitiveAction()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmValue, setConfirmValue] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const close = () => {
    setCurrentPassword('')
    setNewPassword('')
    setConfirmValue('')
    setFormError(null)
    onClose()
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (newPassword.length < 10 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      setFormError('Use at least 10 characters with upper case, lower case and a number.')
      return
    }
    if (newPassword !== confirmValue) {
      setFormError('The new passwords do not match.')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      await runSensitive('changing your password', async () => {
        await changePassword(currentPassword, newPassword)
        success('Password Changed', 'Other devices were signed out.')
        close()
      })
    } catch (err) {
      setFormError(authErrorCopy(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Modal isOpen={isOpen} onClose={close} title="Change password" className="max-w-sm">
        <form onSubmit={submit} className="space-y-3">
          <PasswordInput
            placeholder="Current password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
            autoComplete="current-password"
            autoFocus
          />
          <PasswordInput
            placeholder="New password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            autoComplete="new-password"
          />
          <PasswordInput
            placeholder="Confirm new password"
            value={confirmValue}
            onChange={(e) => setConfirmValue(e.target.value)}
            required
            autoComplete="new-password"
          />
          {formError && (
            <p className="text-xs text-red-600" role="alert">
              {formError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" className="text-xs h-8" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" size="sm" className="text-xs h-8" isLoading={busy} disabled={busy}>
              Change password
            </Button>
          </div>
        </form>
      </Modal>
      {verificationDialog}
    </>
  )
}

function relativeTime(iso: string | null): string {
  if (!iso) return 'recently'
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return new Date(iso).toLocaleDateString()
}

/** ── Signed-in devices — the session list + one-click revocation (the
 * current session is signed out through Sign out, never here). */
export function SessionsDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const queryClient = useQueryClient()
  const { success, error } = useToast()
  const { data, isLoading } = useQuery({
    queryKey: ['auth', 'sessions'],
    queryFn: fetchSessions,
    enabled: isOpen,
  })
  const [revoking, setRevoking] = useState<string | null>(null)

  const handleRevoke = async (session: SessionView) => {
    setRevoking(session.id)
    try {
      await revokeSession(session.id)
      success('Device Signed Out', 'That device can no longer access your account.')
      queryClient.invalidateQueries({ queryKey: ['auth', 'sessions'] })
    } catch (err) {
      error('Could Not Sign Out', authErrorCopy(err))
    } finally {
      setRevoking(null)
    }
  }

  const sessions = data?.sessions ?? []

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Signed-in devices" className="max-w-lg">
      {isLoading ? (
        <p className="py-6 text-center text-sm text-slate-400">Loading devices…</p>
      ) : sessions.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400">No active sessions.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {sessions.map((session) => (
            <li key={session.id} className="flex flex-wrap items-center gap-3 py-3" data-testid="session-row">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800">
                  {session.userAgent ?? 'Unknown device'}
                  {session.current && (
                    <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">
                      This device
                    </span>
                  )}
                </p>
                <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-slate-400">
                  <span>{session.ip ?? '—'}</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" aria-hidden />
                    active {relativeTime(session.lastSeenAt ?? session.createdAt)}
                  </span>
                  <span>{`password + ${channelLabel(session.mfaChannel ?? 'email')} code`}</span>
                </p>
              </div>
              {!session.current && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-8 px-2 text-rose-600 hover:bg-rose-50"
                  onClick={() => void handleRevoke(session)}
                  disabled={revoking === session.id}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

/** ── The preferred verification method — a compact inline segmented
 * control. It is sized to sit ON the Verification-method row (the
 * trailing slot, beside its text — never a full-width block stacked
 * above/below it). WhatsApp is selectable only with a verified number;
 * a preference change is persisted server-side. */
export function PreferenceToggle({
  contacts,
  onChanged,
}: {
  contacts: ContactState | undefined
  onChanged: () => void
}) {
  const { success, error } = useToast()
  const mutation = useMutation({
    mutationFn: (channel: AuthChannel) => setPreferredMfaChannel(channel),
    onSuccess: (_data, channel) => {
      success('Preference Saved', `Verification codes will prefer ${channelLabel(channel)}.`)
      onChanged()
    },
    onError: (err) => error('Could Not Save', authErrorCopy(err)),
  })

  const current: AuthChannel = contacts?.preferredMfaChannel ?? 'email'
  const whatsappAvailable = !!contacts?.phoneNumber && contacts.phoneVerified

  return (
    <div
      role="radiogroup"
      aria-label="Preferred verification method"
      className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-slate-100 p-0.5"
      data-testid="mfa-preference"
    >
      {(['email', 'whatsapp'] as const).map((channel) => {
        const selected = current === channel
        const disabled = channel === 'whatsapp' && !whatsappAvailable
        return (
          <button
            key={channel}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled || mutation.isPending}
            onClick={() => {
              if (!selected) mutation.mutate(channel)
            }}
            className={cn(
              'flex h-6 items-center justify-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold transition-colors',
              selected ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700',
              disabled && 'cursor-not-allowed opacity-40',
            )}
            title={disabled ? 'Verify a WhatsApp number first' : undefined}
          >
            {channel === 'email' ? (
              <Mail className="h-3 w-3" aria-hidden />
            ) : (
              <MessageCircle className="h-3 w-3" aria-hidden />
            )}
            {channelLabel(channel)}
          </button>
        )
      })}
    </div>
  )
}
