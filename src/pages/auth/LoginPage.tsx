// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ApiError } from '@/platform/api/client'
import { publishSessionEstablished } from '@/components/providers/SessionProvider'
import { safeReturnTo } from '@/components/guards'
import {
  loginStage1,
  verifyMfa,
  sendCurrentCode,
  isPreauthInvalid,
  type LoginMfaResponse,
} from '@/features/auth/api'
import { authErrorCopy } from '@/features/auth/errorCopy'
import { OtpChallengeForm, type ChallengeState } from '@/features/auth/OtpChallengeForm'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PasswordInput } from '@/components/ui/PasswordInput'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/Card'
import { useToast } from '@/components/ui/Toast'
import { Mail, Lock, ArrowLeft } from 'lucide-react'

/**
 * The sign-in: EMAIL (the only account identity) + password → a mandatory
 * OTP second factor → session. A correct password alone NEVER establishes
 * a session — stage 1 answers the MFA challenge state (the first code
 * already went through the preferred verified transport), stage 2 (the
 * preauth HttpOnly cookie the server set) verifies the code.
 */
export default function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  /** Stage-2 state: the MFA challenge to complete (null = stage 1). */
  const [mfa, setMfa] = useState<LoginMfaResponse | null>(null)
  const { error } = useToast()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  // Stage 1: email + password. The answer is either the MFA challenge
  // (session pending the code) or onboarding routing for an incomplete
  // account (no OTP sent — the account-setup flow owns verification).
  const handleStage1 = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsLoading(true)
    try {
      const body = await loginStage1(email, password)
      if (body.mfaRequired) {
        setMfa(body)
        return
      }
      // Incomplete account: the server opened an onboarding preauth
      // transaction (its cookie is set) — the account-setup page resumes
      // from it.
      navigate('/account-setup', { replace: true })
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'ACCOUNT_BLOCKED') {
          navigate('/blocked')
          return
        }
        if (err.code === 'APP_ACCESS_REQUIRED') {
          navigate('/no-access')
          return
        }
      }
      error('Sign In Failed', authErrorCopy(err))
    } finally {
      setIsLoading(false)
    }
  }

  // Stage 2: the OTP completes the sign-in. On success the server cleared
  // the preauth cookie and set the session cookie — hand the principal to
  // the session provider and route by access state.
  const handleVerify = async (code: string) => {
    const body = await verifyMfa(code)
    publishSessionEstablished(body.user)
    navigate(safeReturnTo(searchParams.get('redirect')) ?? '/home')
  }

  const handleSend = async (channel?: Parameters<typeof sendCurrentCode>[0]): Promise<ChallengeState> => {
    try {
      return await sendCurrentCode(channel)
    } catch (err) {
      if (isPreauthInvalid(err)) {
        // The preauth window expired — restart the sign-in.
        setMfa(null)
      }
      throw err
    }
  }

  return (
    <div className="min-h-dvh bg-slate-50 flex items-center justify-center p-4 relative overflow-hidden font-sans">
      {/* Decorative background elements */}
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
            FUSION ONE
          </CardTitle>
          <CardDescription className="text-slate-500 text-sm mt-2">
            {mfa ? 'Two-factor verification' : 'Sign in to access your business.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {mfa ? (
            <div className="space-y-4 pt-4">
              <button
                type="button"
                onClick={() => setMfa(null)}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to sign in
              </button>
              <OtpChallengeForm
                challenge={mfa}
                onVerify={handleVerify}
                onSend={handleSend}
                verifyLabel="Sign In"
                prompt="Enter the code to finish signing in."
              />
            </div>
          ) : (
            <form onSubmit={handleStage1} className="space-y-4 pt-4">
              <div className="space-y-1">
                <label htmlFor="login-email" className="text-xs font-semibold text-slate-600 uppercase tracking-wider pl-1">
                  Email
                </label>
                <Input
                  id="login-email"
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
              </div>

              <div className="space-y-1">
                <label htmlFor="login-password" className="text-xs font-semibold text-slate-600 uppercase tracking-wider pl-1">
                  Password
                </label>
                <PasswordInput
                  id="login-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  icon={<Lock className="h-4 w-4" />}
                  className="h-11"
                />
              </div>

              <Button
                type="submit"
                className="w-full h-11 text-base shadow-indigo-600/20 shadow-lg hover:shadow-indigo-600/30 transition-colors mt-6"
                isLoading={isLoading}
              >
                Continue
              </Button>

              <div className="flex items-center justify-between mt-4">
                <Link
                  to="/forgot-password"
                  className="text-xs font-medium text-slate-500 hover:text-indigo-600"
                >
                  Forgot password?
                </Link>
                <Link
                  to="/account-setup"
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600"
                >
                  <Mail className="h-3.5 w-3.5" />
                  Account setup
                </Link>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
