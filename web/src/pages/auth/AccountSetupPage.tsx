// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  onboardingStart,
  onboardingVerify,
  onboardingSetPassword,
  sendCurrentCode,
  fetchPreauthStatus,
  isPreauthInvalid,
  type PreauthStatus,
} from '@/features/auth/api'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { OtpChallengeForm, type ChallengeState } from '@/features/auth/OtpChallengeForm'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PasswordInput } from '@/components/ui/PasswordInput'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/Card'
import { useToast } from '@/components/ui/Toast'
import { Mail, KeyRound, CheckCircle2 } from 'lucide-react'

/**
 * /account-setup — the onboarding surface (a STATIC route: no
 * token, no query secret — the preauth HttpOnly cookie the server set is
 * the only state). The email-only flow:
 *
 *   identify by EMAIL (the provisioned account's mandatory identity) →
 *   verify the email by OTP → create the first password → done →
 *   normal sign-in with MFA.
 *
 * The password step renders ONLY when the trusted transaction authorizes
 * it (the preauth status's nextStep === 'create_password') — never on an
 * account-level state alone. Every step resumes after a refresh through
 * GET /api/auth/preauth; a nextStep of 'no_access' routes to /no-access.
 */

type Stage =
  | 'loading' // resolving an existing preauth after refresh
  | 'identify' // no preauth: ask for the identifier
  | 'sending' // onboarding transaction live, no challenge yet: deliver the email code
  | 'otp' // a challenge is active: enter the code
  | 'password' // email ownership proven (nextStep 'create_password'): create the first password
  | 'complete' // onboarding finished → go sign in

function validateNewPassword(pw: string): string | null {
  if (pw.length < 10) return 'Use at least 10 characters.'
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw)) return 'Mix upper and lower case letters.'
  if (!/\d/.test(pw)) return 'Include at least one number.'
  return null
}

export default function AccountSetupPage() {
  const [stage, setStage] = useState<Stage>('loading')
  const [email, setEmail] = useState('')
  const [challenge, setChallenge] = useState<ChallengeState | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { error, success } = useToast()
  const navigate = useNavigate()
  const resumed = useRef(false)
  /** Guards the automatic first-code delivery: one send per transaction. */
  const codeRequested = useRef(false)

  // Map the preauth status onto the local stage machine. The password
  // stage is entered ONLY on nextStep 'create_password' — the trusted
  // transaction's own authorization.
  const applyStatus = useCallback(
    (status: PreauthStatus) => {
      if (status.purpose !== 'onboarding') {
        setStage('identify')
        return
      }
      if (status.nextStep === 'no_access') {
        navigate('/no-access', { replace: true })
        return
      }
      if (status.stage === 'otp' && status.destinationMask) {
        setChallenge({
          destinationMask: status.destinationMask,
          challengeExpiresAt: status.challengeExpiresAt,
          resendAvailableAt: status.resendAvailableAt,
        })
        setStage('otp')
        return
      }
      setChallenge(null)
      // No active challenge: the next action depends on the transaction.
      switch (status.nextStep) {
        case 'verify_email':
          // Transaction live, code not yet delivered — send it (once per
          // transaction; a resend inside the OTP stage is the user's).
          if (codeRequested.current) {
            setStage('identify')
            return
          }
          codeRequested.current = true
          setStage('sending')
          sendCurrentCode()
            .then((s) => applyStatus(s))
            .catch((err) => {
              codeRequested.current = false
              error('Could Not Send', authErrorCopy(err))
              setStage('identify')
            })
          break
        case 'create_password':
          setStage('password')
          break
        default:
          setStage('complete')
      }
    },
    [error, navigate],
  )

  // Resume after a refresh (or a direct visit with a live preauth cookie).
  useEffect(() => {
    if (resumed.current) return
    resumed.current = true
    ;(async () => {
      try {
        applyStatus(await fetchPreauthStatus())
      } catch {
        setStage('identify')
      }
    })()
  }, [applyStatus])

  // Identify: open the onboarding flow (the server sends nothing yet —
  // the email code comes next; unknown identifiers get the uniform
  // {ok:true} + decoy cookie, the honest gate is the OTP itself).
  const handleIdentify = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim()) {
      setFormError('Enter your email address.')
      return
    }
    setFormError(null)
    setBusy(true)
    codeRequested.current = false
    try {
      await onboardingStart(email.trim())
      try {
        applyStatus(await fetchPreauthStatus())
      } catch {
        // Unknown identifier (decoy cookie) — the status probe fails
        // closed; treat as a dead end with a fresh start.
        setFormError('We could not start setup for that email. Check it and try again.')
      }
    } catch (err) {
      if (err instanceof Error && /too many/i.test(err.message)) {
        error('Too Many Attempts', err.message)
      } else {
        error('Could Not Start', err instanceof Error ? err.message : 'Please try again.')
      }
    } finally {
      setBusy(false)
    }
  }

  // Verify the code → email ownership is proven. The SAME transaction
  // continues (the response is the fresh preauth status whose nextStep
  // becomes 'create_password').
  const handleVerify = async (code: string) => {
    applyStatus(await onboardingVerify(code))
  }

  // Create the first password (only reachable when the trusted
  // transaction authorized it — nextStep 'create_password').
  const handlePassword = async (e: React.FormEvent) => {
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
      const status = await onboardingSetPassword(newPassword)
      applyStatus(status)
      if (status.nextStep === 'complete') {
        success('Password Created', 'Your password is set.')
      }
    } catch (err) {
      error('Could Not Set Password', err instanceof Error ? err.message : 'Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const restart = () => {
    codeRequested.current = false
    setStage('identify')
    setChallenge(null)
    setNewPassword('')
    setConfirmPassword('')
    setFormError(null)
  }

  return (
    <div className="min-h-dvh bg-slate-50 flex items-center justify-center p-4 relative overflow-hidden font-sans">
      <div className="absolute top-[-10rem] left-[-10rem] w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none"></div>
      <div className="absolute bottom-[-10rem] right-[-10rem] w-96 h-96 bg-violet-500/10 rounded-full blur-3xl pointer-events-none"></div>

      <Card className="w-full max-w-md relative z-10 p-2 shadow-xl border-slate-100">
        <CardHeader className="text-center pb-2">
          <div className="mx-auto w-14 h-14 mb-3 relative">
            <img
              src="/Logo_Rounded.png"
              alt="FUSION ONE Logo"
              width={56}
              height={56}
              className="w-14 h-14 rounded-xl object-contain shadow-md"
            />
          </div>
          <CardTitle className="text-2xl font-bold bg-gradient-to-r from-indigo-600 to-violet-600 bg-clip-text text-transparent tracking-tight">
            Account Setup
          </CardTitle>
          <CardDescription className="text-slate-500 text-sm mt-2">
            {stage === 'identify' && 'Identify your account by email, then create your password.'}
            {stage === 'sending' && 'Sending your verification code…'}
            {stage === 'otp' && 'Enter the code we sent.'}
            {stage === 'password' && 'Create your password.'}
            {stage === 'complete' && 'Setup complete.'}
            {stage === 'loading' && 'Resuming…'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {stage === 'loading' && (
            <div className="py-10 text-center text-sm text-slate-400">Checking your setup state…</div>
          )}

          {stage === 'identify' && (
            <form onSubmit={handleIdentify} className="space-y-4 pt-4">
              <div className="space-y-1">
                <label htmlFor="setup-email" className="text-xs font-semibold text-slate-600 uppercase tracking-wider pl-1">
                  Email
                </label>
                <Input
                  id="setup-email"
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
                Start Setup
              </Button>
              <Link
                to="/login"
                className="block text-center text-xs font-medium text-slate-500 hover:text-indigo-600 mt-4"
              >
                Back to sign in
              </Link>
            </form>
          )}

          {stage === 'sending' && (
            <div className="py-10 text-center text-sm text-slate-400" role="status">
              Sending a verification code to your email…
            </div>
          )}

          {stage === 'otp' && challenge && (
            <div className="space-y-4 pt-4">
              <OtpChallengeForm
                challenge={challenge}
                onVerify={handleVerify}
                onSend={async () => {
                  try {
                    return await sendCurrentCode()
                  } catch (err) {
                    if (isPreauthInvalid(err)) restart()
                    throw err
                  }
                }}
                verifyLabel="Verify"
                prompt="Enter the code to verify your email."
              />
            </div>
          )}

          {stage === 'password' && (
            <form onSubmit={handlePassword} className="space-y-4 pt-4">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider pl-1">
                  Create Password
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
                  Confirm Password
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
                Create Password
              </Button>
              <p className="text-center text-xs text-slate-400">
                A verified email is required before a password can be created.
              </p>
            </form>
          )}

          {stage === 'complete' && (
            <div className="space-y-4 pt-4 text-center">
              <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
              <p className="text-sm text-slate-600">
                Your account is set up. Sign in with your email and password — a
                verification code will complete the sign-in.
              </p>
              <Button
                className="w-full h-11 shadow-indigo-600/20 shadow-lg hover:shadow-indigo-600/30 transition-colors"
                onClick={() => navigate('/login')}
              >
                Go to Sign In
              </Button>
            </div>
          )}

          {stage !== 'identify' && stage !== 'loading' && stage !== 'complete' && (
            <p className="text-center text-xs text-slate-400 pt-2">
              Setup resumes automatically if you refresh this page.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
