// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * OtpChallengeSheet — the shared OTP challenge surface of the Profile flows
 * (the mobile counterpart of the web target's OtpChallengeForm, presented
 * as the kit's bottom sheet): the masked email destination banner, the
 * six-cell kit control (ui/OtpInput), the expiry countdown (the server's
 * challengeExpiresAt) and the resend cooldown (the server's
 * resendAvailableAt — the SAME still-usable code is re-delivered).
 *
 * There is no channel selection anywhere — the code always rides email, so
 * the ONE resend action is the only delivery control. The parent supplies
 * the challenge state and the verify/send callbacks; errors from onVerify
 * land in the reserved error line (the parent decides whether a flow
 * restarts).
 */
import { useEffect, useRef, useState } from 'react'
import { Mail } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import { Button, ModalSheet, OtpInput } from '@/ui'
import { authErrorCopy } from '@/features/auth/error-copy'
import { cooldownSeconds } from './api'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'

/** The challenge display state every verification flow carries. */
export interface ChallengeState {
  destinationMask?: string
  challengeExpiresAt?: string
  resendAvailableAt?: string
}

export interface OtpChallengeSheetProps {
  visible: boolean
  onClose: () => void
  /** The sheet title (flow-specific). */
  title: string
  /** The human prompt naming what is being verified and where the code went. */
  prompt: string
  challenge: ChallengeState
  /** Verify the entered code. Resolve → flow continues; reject → error line. */
  onVerify: (code: string) => Promise<void>
  /** Send the CURRENT code to email again; resolves the refreshed windows. */
  onSend: () => Promise<ChallengeState>
  /** Verify-button label (flow-specific). */
  verifyLabel?: string
  /** Disabled while the parent owns an outer busy state. */
  disabled?: boolean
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

export function OtpChallengeSheet({
  visible,
  onClose,
  title,
  prompt,
  challenge,
  onVerify,
  onSend,
  verifyLabel = 'Verify',
  disabled = false,
}: OtpChallengeSheetProps) {
  const [code, setCode] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [sending, setSending] = useState(false)

  const [challengeState, setChallengeState] = useState<ChallengeState>(challenge)
  useEffect(() => setChallengeState(challenge), [challenge])

  // The resend cooldown ticks from the server-provided window.
  const [remaining, setRemaining] = useState(() => cooldownSeconds(challengeState.resendAvailableAt))
  useEffect(() => {
    setRemaining(cooldownSeconds(challengeState.resendAvailableAt))
  }, [challengeState])
  useEffect(() => {
    if (remaining <= 0) return
    const t = setTimeout(() => setRemaining((r) => Math.max(0, r - 1)), 1000)
    return () => clearTimeout(t)
  }, [remaining])

  // The expiry countdown ticks from the server-provided challenge window.
  const [expiresIn, setExpiresIn] = useState<number | null>(() =>
    expirySeconds(challengeState.challengeExpiresAt),
  )
  useEffect(() => {
    setExpiresIn(expirySeconds(challengeState.challengeExpiresAt))
  }, [challengeState])
  useEffect(() => {
    if (expiresIn === null || expiresIn <= 0) return
    const t = setTimeout(() => setExpiresIn((s) => (s === null ? null : s - 1)), 1000)
    return () => clearTimeout(t)
  }, [expiresIn])

  const lastAttemptRef = useRef<string | null>(null)

  const handleVerify = async (codeArg?: string) => {
    const trimmed = (codeArg ?? code).replace(/\D/g, '')
    if (!/^\d{6}$/.test(trimmed)) {
      setFormError('Enter the 6-digit code.')
      return
    }
    if (verifying || sending || disabled) return
    setFormError(null)
    setVerifying(true)
    try {
      await onVerify(trimmed)
    } catch (err) {
      setFormError(authErrorCopy(err))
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

  const handleResend = async () => {
    if (sending || verifying || remaining > 0 || disabled) return
    setSending(true)
    setFormError(null)
    try {
      const next = await onSend()
      setChallengeState(next)
      // The code field is deliberately NOT cleared: the same still-active
      // code was re-delivered.
    } catch (err) {
      setFormError(authErrorCopy(err))
    } finally {
      setSending(false)
    }
  }

  const busy = verifying || sending || disabled

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>

      {/* Where the code went — the masked email destination only. */}
      <View style={styles.banner}>
        <Text style={styles.prompt}>{prompt}</Text>
        <View style={styles.destinationRow}>
          <View style={styles.destinationIcon}>
            <Mail size={ICON_SIZE.sm} color={TEXT_SECONDARY} />
          </View>
          <Text style={styles.destinationText}>
            Email{' '}
            {challengeState.destinationMask != null && challengeState.destinationMask.length > 0 ? (
              <Text style={styles.destinationMask}>{challengeState.destinationMask}</Text>
            ) : null}
          </Text>
        </View>
        <Text style={styles.expiry}>
          {expiresIn != null && expiresIn > 0
            ? `The code expires in ${formatMmss(expiresIn)}.`
            : 'The code expires a few minutes after it was sent.'}
        </Text>
      </View>

      <OtpInput
        value={code}
        onChange={(next) => {
          setCode(next)
          if (formError != null) setFormError(null)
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
      </View>

      <Button
        title={verifyLabel}
        onPress={() => void handleVerify()}
        loading={verifying}
        disabled={code.replace(/\D/g, '').length !== 6 || busy}
        fullWidth
      />

      {/* Resend — the live cooldown countdown decides its state. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={remaining > 0 ? `Resend code in ${remaining} seconds` : 'Resend code'}
        disabled={busy || remaining > 0}
        onPress={() => void handleResend()}
        style={styles.resendRow}
      >
        <Text style={[styles.resendLabel, (busy || remaining > 0) && styles.resendDisabled]}>
          {remaining > 0 ? `Resend code in ${remaining}s` : sending ? 'Sending…' : 'Resend code'}
        </Text>
      </Pressable>
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  banner: {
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
  formErrorRow: {
    minHeight: FONT.caption + SPACE.sm,
    justifyContent: 'center',
  },
  formError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  resendRow: {
    alignSelf: 'center',
    marginTop: SPACE.sm,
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
