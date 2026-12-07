// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { ApiError } from '@/platform/api/client'
import {
  forgotPasswordStart,
  fetchPreauthStatus,
  resetPasswordWithOtp,
  sendCurrentCode,
  isPreauthInvalid,
  isOtpInvalid,
  type AuthChannel,
  type PreauthStatus,
} from '@/features/auth/api'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { OtpChallengeForm, type ChallengeState } from '@/features/auth/OtpChallengeForm'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PasswordInput } from '@/components/ui/PasswordInput'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/Card'
import { useToast } from '@/components/ui/Toast'
import { Mail, ArrowLeft, KeyRound } from 'lucide-react'

/**
 * The password reset: EMAIL (the only account identity) → OTP to the
 * VERIFIED stored contact → new password. There is NO reset link and NO
 * token in any URL — the flow rides the preauth HttpOnly cookie like
 * every other security operation. A successful reset revokes ALL
 * sessions.
 */

type Stage = 'identifier' | 'otp' | 'new-password' | 'done'

/** Local password policy mirror (the server re-validates). */
function validateNewPassword(pw: string): string | null {
  if (pw.length < 10) return 'Use at least 10 characters.'
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw)) return 'Mix upper and lower case letters.'
  if (!/\d/.test(pw)) return 'Include at least one number.'
  return null
}

export default function ForgotPasswordPage() {
  const [stage, setStage] = useState<Stage>('identifier')
  const [email, setEmail] = useState('')
  const [challenge, setChallenge] = useState<ChallengeState | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { error, success } = useToast()
  const navigate = useNavigate()

  // Stage 1: the start is enumeration-resistant — the server answers
  // uniformly whether the identifier resolved; the real gate is the OTP
  // only the account's VERIFIED contact receives.
  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim()) {
      setFormError('Enter your email address.')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      await forgotPasswordStart(email.trim())
      // Resolve the challenge state from the preauth cookie (invalid for
      // unknown identifiers — the honest UI offers a fresh start).
      try {
        const status: PreauthStatus = await fetchPreauthStatus()
        if (status.purpose === 'password_reset' && status.stage === 'otp') {
          setChallenge({
            channel: status.channel!,
            destinationMask: status.destinationMask!,
            channels: status.channels,
            deliveredTo: status.deliveredTo,
            resendAvailableAt: status.resendAvailableAt,
          })
          setStage('otp')
          return
        }
      } catch {
        // No usable preauth (unknown identifier / rate limited) — the
        // uniform message keeps the flow non-disclosing.
      }
      setStage('done')
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        error('Too Many Attempts', authErrorCopy(err))
      } else {
        error('Could Not Start', authErrorCopy(err))
      }
    } finally {
      setBusy(false)
    }
  }

  // Stage 2 → 3: the OTP verified — collect the new password.
  const handleVerify = async () => {
    setStage('new-password')
  }

  // Stage 3: submit code + new password (the code the user entered is
  // retained by OtpChallengeForm? No — re-ask for it here is hostile; the
  // backend verifies code+password TOGETHER, so we capture the code at
  // stage 2 via the challenge form's onVerify.
  const [verifiedCode, setVerifiedCode] = useState('')

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault()
    const policy = validateNewPassword(newPassword)
    if (policy) {
      setFormError(policy)
      return
    }
    if (newPassword !== confirmPassword) {
      setFormError('The passwords do not match.')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      await resetPasswordWithOtp(verifiedCode, newPassword)
      success('Password Reset', 'Your password was changed and every session was signed out.')
      navigate('/login', { replace: true })
    } catch (err) {
      if (isPreauthInvalid(err)) {
        error('Expired', 'This reset expired. Start again.')
        setStage('identifier')
        setChallenge(null)
        return
      }
      if (isOtpInvalid(err)) {
        error('Incorrect Code', 'That code is incorrect or has expired. Enter a new one.')
        setStage('otp')
        return
      }
      error('Reset Failed', authErrorCopy(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-dvh bg-slate-50 flex items-center justify-center p-4 relative overflow-hidden font-sans">
      <div className="absolute top-[-10rem] left-[-10rem] w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none"></div>
      <div className="absolute bottom-[-10rem] right-[-10rem] w-96 h-96 bg-violet-500/10 rounded-full blur-3xl pointer-events-none"></div>

      <Card className="w-full max-w-md relative z-10 p-2 shadow-xl border-slate-100">
        <CardHeader className="text-center pb-2">
          <CardTitle className="text-2xl font-bold bg-gradient-to-r from-indigo-600 to-violet-600 bg-clip-text text-transparent tracking-tight">
            Reset your password
          </CardTitle>
          <CardDescription className="text-slate-500 text-sm mt-2">
            {stage === 'identifier' && 'We will send a verification code to your saved contact.'}
            {stage === 'otp' && 'Enter the code we sent.'}
            {stage === 'new-password' && 'Choose a new password.'}
            {stage === 'done' && 'Check your messages.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {stage === 'identifier' && (
            <form onSubmit={handleStart} className="space-y-4 pt-4">
              <div className="space-y-1">
                <label htmlFor="forgot-email" className="text-xs font-semibold text-slate-600 uppercase tracking-wider pl-1">
                  Email
                </label>
                <Input
                  id="forgot-email"
                  type="email"
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="username"
                  icon={<Mail className="h-4 w-4" />}
                  className="h-11"
                  autoFocus
                />
                {formError && <p className="pl-1 text-xs text-red-600">{formError}</p>}
              </div>
              <Button
                type="submit"
                className="w-full h-11 text-base shadow-indigo-600/20 shadow-lg hover:shadow-indigo-600/30 transition-colors mt-6"
                isLoading={busy}
              >
                Send Verification Code
              </Button>
            </form>
          )}

          {stage === 'otp' && challenge && (
            <div className="space-y-4 pt-4">
              <button
                type="button"
                onClick={() => setStage('identifier')}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Use a different account
              </button>
              <OtpChallengeForm
                challenge={challenge}
                onVerify={async (code) => {
                  // The code is verified TOGETHER with the new password in
                  // one request — capture it and continue.
                  setVerifiedCode(code)
                  await handleVerify()
                }}
                onSend={async (channel?: AuthChannel) => sendCurrentCode(channel)}
                verifyLabel="Continue"
                prompt="Enter the code to reset your password."
              />
            </div>
          )}

          {stage === 'new-password' && (
            <form onSubmit={handleReset} className="space-y-4 pt-4">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider pl-1">
                  New Password
                </label>
                <PasswordInput
                  placeholder="••••••••"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  icon={<KeyRound className="h-4 w-4" />}
                  className="h-11"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider pl-1">
                  Confirm New Password
                </label>
                <PasswordInput
                  placeholder="••••••••"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  icon={<KeyRound className="h-4 w-4" />}
                  className="h-11"
                />
                {formError && <p className="pl-1 text-xs text-red-600">{formError}</p>}
              </div>
              <Button
                type="submit"
                className="w-full h-11 text-base shadow-indigo-600/20 shadow-lg hover:shadow-indigo-600/30 transition-colors mt-6"
                isLoading={busy}
              >
                Reset Password
              </Button>
            </form>
          )}

          {stage === 'done' && (
            <div className="space-y-4 pt-4 text-center">
              <p className="text-sm text-slate-600">
                If an account exists for that email, a verification code is on its way to the
                saved contact. Check your email or WhatsApp, then continue.
              </p>
              <Button variant="outline" className="w-full h-11" onClick={() => setStage('identifier')}>
                Back
              </Button>
            </div>
          )}

          <Link
            to="/login"
            className="block text-center text-xs font-medium text-slate-500 hover:text-indigo-600 mt-4"
          >
            Back to sign in
          </Link>
        </CardContent>
      </Card>
    </div>
  )
}
