// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /otp — the EMAIL OTP challenge screen (§32): stage 2 of the sign-in.
 *
 * The preauth HttpOnly cookie the server set at stage 1 owns the active
 * challenge identity — this screen carries ONLY the display state it
 * received from /login (the masked destination, the server-provided
 * challenge/expiry/resend windows) and never a token.
 *
 * The surface (the behavioral reference is the web OtpChallengeForm):
 *   - the masked email destination banner (where the code went);
 *   - the six-cell OTP control (auto-advance, intelligent Backspace,
 *     full-code paste distribution, the 7th-digit overflow guard — a full
 *     value never clears or resets, exactly like the web control);
 *   - the expiry countdown driven by the server's challengeExpiresAt;
 *   - the resend action with a LIVE cooldown countdown driven by the
 *     server's resendAvailableAt — a successful resend does NOT clear the
 *     code field (the SAME still-usable code is re-delivered);
 *   - verification fires on completion (and via the primary button);
 *   - the reserved error line renders the deliberate copy (authErrorCopy)
 *     without shifting layout;
 *   - "Back to sign in" returns to the stage-1 form (its state is intact —
 *     the login screen stayed mounted under the push).
 *
 * On verification success this screen only publishes the freshly issued
 * principal (publishSessionEstablished); the (auth) layout's access-state
 * watcher performs the post-auth routing (READY → /home,
 * OWNER_SETUP_REQUIRED → /setup-store) — one navigation owner.
 */
import { useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type { ComponentRef } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'

import { publishSessionEstablished } from '@/platform/api/client'
import { cooldownSeconds, isPreauthInvalid, resendOtp, verifyOtp } from '@/features/auth/api'
import { authErrorCopy, authErrorDiagnostics } from '@/features/auth/error-copy'
import { Button } from '@/ui/Button'
import { Card } from '@/ui/Card'
import {
  BORDER,
  DANGER,
  FONT,
  RADIUS,
  SPACE,
  SURFACE_BACKGROUND,
  SURFACE_CARD,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '@/theme/tokens'
import { ChevronLeft, Mail } from 'lucide-react-native'
import { ICON_SIZE } from '@/theme/layout'
import { withAlpha } from '@/ui/color'

const OTP_LENGTH = 6

/** useLocalSearchParams values may arrive as arrays; normalize to string. */
function toText(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0]
  return value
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

export default function OtpScreen() {
  const router = useRouter()
  const params = useLocalSearchParams()

  // ── The challenge display state (from /login, updated by resends) ───────
  const [destinationMask, setDestinationMask] = useState<string | undefined>(() =>
    toText(params.destinationMask),
  )
  const [challengeExpiresAt, setChallengeExpiresAt] = useState<string | undefined>(() =>
    toText(params.challengeExpiresAt),
  )
  const [resendAvailableAt, setResendAvailableAt] = useState<string | undefined>(() =>
    toText(params.resendAvailableAt),
  )

  const [code, setCode] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  // The safe diagnostic line (HTTP status · code · request id) captured
  // beside the deliberate copy — never request material (error-copy.ts).
  const [formDiagnostics, setFormDiagnostics] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [sending, setSending] = useState(false)

  // The resend cooldown ticks from the server-provided window (the web
  // target's per-tick timeout — re-armed each second, stopped at zero).
  const [remaining, setRemaining] = useState(() => cooldownSeconds(resendAvailableAt))
  useEffect(() => {
    setRemaining(cooldownSeconds(resendAvailableAt))
  }, [resendAvailableAt])
  useEffect(() => {
    if (remaining <= 0) return
    const t = setTimeout(() => setRemaining((r) => Math.max(0, r - 1)), 1000)
    return () => clearTimeout(t)
  }, [remaining])

  // The expiry countdown ticks from the server-provided challenge window.
  const [expiresIn, setExpiresIn] = useState<number | null>(() =>
    expirySeconds(challengeExpiresAt),
  )
  useEffect(() => {
    setExpiresIn(expirySeconds(challengeExpiresAt))
  }, [challengeExpiresAt])
  useEffect(() => {
    if (expiresIn === null || expiresIn <= 0) return
    const t = setTimeout(() => setExpiresIn((s) => (s === null ? null : s - 1)), 1000)
    return () => clearTimeout(t)
  }, [expiresIn])

  // ── Verification (on completion and via the button) ────────────────────
  const lastAttemptRef = useRef<string | null>(null)

  const handleVerify = async (codeArg?: string) => {
    const trimmed = (codeArg ?? code).replace(/\D/g, '')
    if (!/^\d{6}$/.test(trimmed)) {
      setFormError('Enter the 6-digit code.')
      return
    }
    if (verifying || sending) return
    setFormError(null)
    setFormDiagnostics(null)
    setVerifying(true)
    try {
      const body = await verifyOtp(trimmed)
      // Session established: hand the principal to the session provider.
      // The (auth) layout watcher routes by the resolved access state.
      publishSessionEstablished(body.user)
    } catch (err) {
      setFormError(authErrorCopy(err))
      setFormDiagnostics(authErrorDiagnostics(err))
    } finally {
      setVerifying(false)
    }
  }

  // Verification fires the moment the six digits are complete — and again
  // only after the code CHANGES past a failure (a corrected digit retries;
  // a repeated failure never loops).
  useEffect(() => {
    if (!/^\d{6}$/.test(code)) return
    if (lastAttemptRef.current === code) return
    lastAttemptRef.current = code
    void handleVerify(code)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code])

  // ── Resend (the CURRENT code, re-delivered to email) ────────────────────
  const handleResend = async () => {
    if (sending || verifying || remaining > 0) return
    setSending(true)
    setFormError(null)
    setFormDiagnostics(null)
    try {
      const status = await resendOtp()
      setDestinationMask(status.destinationMask ?? destinationMask)
      setChallengeExpiresAt(status.challengeExpiresAt ?? challengeExpiresAt)
      setResendAvailableAt(status.resendAvailableAt)
      // The code field is deliberately NOT cleared: the same still-active
      // code was re-delivered (mandate); a genuinely new challenge carries
      // new windows and the user edits the code themselves.
    } catch (err) {
      if (isPreauthInvalid(err)) {
        // The preauth window expired — restart the sign-in (web parity).
        if (router.canGoBack()) router.back()
        else router.replace('/login')
        return
      }
      setFormError(authErrorCopy(err))
      setFormDiagnostics(authErrorDiagnostics(err))
    } finally {
      setSending(false)
    }
  }

  const busy = verifying || sending

  return (
    <View style={styles.screen}>
      <Card>
        {/* Back to the stage-1 form (its typed state is intact). */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to sign in"
          onPress={() => {
            if (router.canGoBack()) router.back()
            else router.replace('/login')
          }}
          style={styles.backRow}
        >
          <ChevronLeft size={ICON_SIZE.sm} color={TEXT_SECONDARY} />
          <Text style={styles.backLabel}>Back to sign in</Text>
        </Pressable>

        {/* Where the code went — the masked email destination only. */}
        <View style={styles.destinationBanner}>
          <Text style={styles.prompt}>Enter the code to finish signing in.</Text>
          <View style={styles.destinationRow}>
            <View style={styles.destinationIcon}>
              <Mail size={ICON_SIZE.sm} color={TEXT_SECONDARY} />
            </View>
            <Text style={styles.destinationText}>
              Email{' '}
              {destinationMask != null && destinationMask.length > 0 ? (
                <Text style={styles.destinationMask}>{destinationMask}</Text>
              ) : null}
            </Text>
          </View>
          <Text style={styles.expiry}>
            {expiresIn !== null && expiresIn > 0
              ? `The code expires in ${formatMmss(expiresIn)}.`
              : 'The code expires a few minutes after it was sent.'}
          </Text>
        </View>

        <OtpBoxes
          value={code}
          onChange={(next) => {
            setCode(next)
            if (formError != null) setFormError(null)
            if (formDiagnostics != null) setFormDiagnostics(null)
          }}
          invalid={formError != null}
          disabled={busy}
        />

        {/* The reserved error line — never a layout shift. */}
        <View style={styles.formErrorRow}>
          {formError != null ? (
            <Text accessibilityRole="alert" style={styles.formError}>
              {formError}
            </Text>
          ) : null}
          {formError != null && formDiagnostics != null ? (
            <Text style={styles.formDiagnostics}>{formDiagnostics}</Text>
          ) : null}
        </View>

        <Button
          title="Sign In"
          onPress={() => void handleVerify()}
          loading={verifying}
          disabled={code.replace(/\D/g, '').length !== OTP_LENGTH || busy}
          fullWidth
        />

        {/* Resend — the live cooldown countdown decides its state. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            remaining > 0 ? `Resend code in ${remaining} seconds` : 'Resend code'
          }
          disabled={busy || remaining > 0}
          onPress={() => void handleResend()}
          style={styles.resendRow}
        >
          <Text
            style={[
              styles.resendLabel,
              (busy || remaining > 0) && styles.resendDisabled,
            ]}
          >
            {remaining > 0
              ? `Resend code in ${remaining}s`
              : sending
                ? 'Sending…'
                : 'Resend code'}
          </Text>
        </Pressable>
      </Card>
    </View>
  )
}

// ── The six-cell OTP control ───────────────────────────────────────────────

interface OtpBoxesProps {
  value: string
  onChange: (value: string) => void
  invalid?: boolean
  disabled?: boolean
}

/**
 * The six-cell code control: six TextInputs behaving as one logical input.
 * Mirrors the web OtpInput's semantics — typing places a digit and
 * advances; Backspace on a filled cell clears it, on an empty cell clears
 * the PREVIOUS one and moves back; a multi-digit paste distributes the
 * first six digits; a 7th digit on a full value is IGNORED (never clears,
 * never resets). The value is fully controlled by the parent (an invalid
 * verification never auto-clears it).
 */
function OtpBoxes({ value, onChange, invalid = false, disabled = false }: OtpBoxesProps) {
  const cellsRef = useRef<Array<ComponentRef<typeof TextInput> | null>>([])
  const digits = value.slice(0, OTP_LENGTH).split('')
  while (digits.length < OTP_LENGTH) digits.push('')
  const full = value.replace(/\D/g, '').length >= OTP_LENGTH

  const focusCell = (index: number) => {
    const clamped = Math.max(0, Math.min(OTP_LENGTH - 1, index))
    cellsRef.current[clamped]?.focus()
  }

  const handleCellChange = (index: number) => (raw: string) => {
    const cleaned = raw.replace(/\D/g, '')
    if (cleaned === '') {
      // The cell's own digit was removed (Backspace on a filled cell).
      if (digits[index] !== '') {
        const next = digits.slice()
        next[index] = ''
        onChange(next.join(''))
      }
      return
    }
    if (cleaned.length > 1) {
      // A multi-digit paste: replace the whole value, keep the first six,
      // focus the cell after the last pasted one.
      onChange(cleaned.slice(0, OTP_LENGTH))
      focusCell(Math.min(cleaned.length, OTP_LENGTH) - 1)
      return
    }
    if (full) return // the 7th typed digit on a full value is ignored
    const next = digits.slice()
    next[index] = cleaned
    onChange(next.join(''))
    if (index < OTP_LENGTH - 1) focusCell(index + 1)
  }

  const handleCellKeyPress = (index: number) => (key: string) => {
    if (key !== 'Backspace') return
    if (digits[index] !== '') return // handled by the change handler
    if (index > 0) {
      const next = digits.slice()
      next[index - 1] = ''
      onChange(next.join(''))
      focusCell(index - 1)
    }
  }

  return (
    <View style={styles.boxesRow} accessibilityLabel="Verification code">
      {digits.map((digit, index) => (
        <TextInput
          key={index}
          ref={(el) => {
            cellsRef.current[index] = el
          }}
          accessibilityLabel={`Digit ${index + 1} of ${OTP_LENGTH}`}
          value={digit}
          editable={!disabled}
          onChangeText={handleCellChange(index)}
          onKeyPress={({ nativeEvent }) => handleCellKeyPress(index)(nativeEvent.key)}
          keyboardType="number-pad"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete={index === 0 ? 'one-time-code' : 'off'}
          textContentType={index === 0 ? 'oneTimeCode' : 'none'}
          maxLength={OTP_LENGTH}
          autoFocus={index === 0}
          style={[
            styles.box,
            digit !== '' && styles.boxFilled,
            invalid && styles.boxInvalid,
            disabled && styles.boxDisabled,
          ]}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingHorizontal: SPACE.lg,
    paddingBottom: SPACE.xl,
  },
  backRow: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    paddingVertical: SPACE.xs,
    marginBottom: SPACE.md,
    minHeight: 32,
  },
  backLabel: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_SECONDARY,
  },
  destinationBanner: {
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE_BACKGROUND,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
  prompt: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  destinationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  destinationIcon: {
    width: ICON_SIZE.md + 4,
    height: ICON_SIZE.md + 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: SURFACE_CARD,
    alignItems: 'center',
    justifyContent: 'center',
  },
  destinationText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  destinationMask: {
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  expiry: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  boxesRow: {
    flexDirection: 'row',
    gap: SPACE.sm,
    marginTop: SPACE.lg,
  },
  box: {
    // The tall code cell of the web control (h-12/h-14) expressed once.
    flex: 1,
    height: 56,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    textAlign: 'center',
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  boxFilled: {
    // The filled-cell emphasis — the primary text at 40% (the web
    // control's border-slate-900/40), derived from the token.
    borderColor: withAlpha(TEXT_PRIMARY, 0.4),
  },
  boxInvalid: {
    borderColor: DANGER,
  },
  boxDisabled: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  formErrorRow: {
    minHeight: FONT.caption + SPACE.sm,
    justifyContent: 'center',
    marginTop: SPACE.sm,
  },
  formError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  formDiagnostics: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginTop: SPACE.xs,
  },
  resendRow: {
    alignSelf: 'center',
    marginTop: SPACE.lg,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.md,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resendLabel: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  resendDisabled: {
    color: TEXT_SECONDARY,
  },
})
