// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /login — the sign-in screen (§31–32): EMAIL (the only account identity)
 * + password → a mandatory EMAIL OTP second factor → session. A correct
 * password alone NEVER establishes a session: stage 1 answers the MFA
 * challenge state (the first code already went to the account's email),
 * stage 2 (the preauth HttpOnly cookie the server set) verifies the code on
 * the /otp screen. The behavioral reference is the web LoginPage
 * (web/src/pages/auth/LoginPage.tsx).
 *
 * Stage-1 outcomes (the exact wire contract — see features/auth/api.ts):
 *   • mfaRequired: true  → /otp carrying the challenge (destinationMask,
 *     challengeExpiresAt, resendAvailableAt).
 *   • mfaRequired: false → the account is incomplete (onboarding routing):
 *     the account-setup AND store-setup lifecycles are performed once from
 *     the desktop application this milestone — the surface that explains
 *     that honestly is /setup-store (§34's routing instruction).
 *
 * ERROR COPY: every user-visible failure flows through authErrorCopy (the
 * deliberate product copy of the shared error-copy model). The web's
 * ACCOUNT_BLOCKED / APP_ACCESS_REQUIRED terminal pages are web surfaces;
 * on mobile those codes' deliberate copy renders inline this batch (the
 * copy states plainly that the account is blocked / has no app access).
 */
import { useRef, useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import type { ComponentRef } from 'react'
import { useRouter } from 'expo-router'

import { validateEmail } from '@fusion-one/core'
import { login } from '@/features/auth/api'
import { authErrorCopy, authErrorDiagnostics } from '@/features/auth/error-copy'
import { Button } from '@/ui/Button'
import { Card } from '@/ui/Card'
import { Field } from '@/ui/Field'
import { DANGER, FONT, SPACE, TEXT_SECONDARY } from '@/theme/tokens'

/** Required-field copy (client validation, mirroring the web's required
 *  fields) plus the shared core's email-format copy. */
const EMAIL_REQUIRED = 'Enter your email address.'
const PASSWORD_REQUIRED = 'Enter your password.'

export default function LoginScreen() {
  const router = useRouter()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  // The safe diagnostic line (HTTP status · code · request id) captured
  // beside the deliberate copy — never request material (see
  // error-copy.ts). Cleared with the copy on every new attempt.
  const [formDiagnostics, setFormDiagnostics] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const passwordRef = useRef<ComponentRef<typeof TextInput> | null>(null)

  // Client validation on submit (the web form's `required` semantics).
  const validate = (): boolean => {
    const trimmed = email.trim()
    let ok = true
    if (trimmed === '') {
      setEmailError(EMAIL_REQUIRED)
      ok = false
    } else {
      const formatError = validateEmail(trimmed)
      setEmailError(formatError)
      if (formatError != null) ok = false
    }
    if (password === '') {
      setPasswordError(PASSWORD_REQUIRED)
      ok = false
    } else {
      setPasswordError(null)
    }
    return ok
  }

  const handleContinue = async () => {
    if (isLoading) return
    setFormError(null)
    setFormDiagnostics(null)
    if (!validate()) return

    setIsLoading(true)
    try {
      const body = await login(email.trim(), password)
      if (body.mfaRequired) {
        // Stage 2: the OTP challenge (the preauth cookie the server just
        // set owns the challenge identity — only the display state travels
        // to the next screen; no tokens exist in application JavaScript).
        router.push({
          pathname: '/otp',
          params: {
            destinationMask: body.destinationMask,
            challengeExpiresAt: body.challengeExpiresAt,
            ...(body.resendAvailableAt != null
              ? { resendAvailableAt: body.resendAvailableAt }
              : {}),
          },
        })
        return
      }
      // Incomplete account: the setup lifecycles are desktop-first this
      // milestone — the honest surface explains it (§34).
      router.replace('/setup-store')
    } catch (err) {
      // The deliberate product copy for the stable machine code (blocked /
      // no-access / invalid credentials / rate limits …) — never internals —
      // with the SAFE diagnostic line beneath it for support correlation.
      setFormError(authErrorCopy(err))
      setFormDiagnostics(authErrorDiagnostics(err))
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <View style={styles.screen}>
      <Card>
        <Text style={styles.description}>Sign in to access your business.</Text>

        <View style={styles.form}>
          <Field
            label="Email"
            value={email}
            onChangeText={(text) => {
              setEmail(text)
              if (emailError != null) setEmailError(null)
            }}
            error={emailError}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
            returnKeyType="next"
            onSubmitEditing={() => passwordRef.current?.focus()}
            autoFocus
            placeholder="you@company.com"
          />
          <Field
            label="Password"
            value={password}
            onChangeText={(text) => {
              setPassword(text)
              if (passwordError != null) setPasswordError(null)
            }}
            error={passwordError}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="password"
            textContentType="password"
            returnKeyType="done"
            onSubmitEditing={() => void handleContinue()}
            placeholder="••••••••"
            inputRef={passwordRef}
          />

          {/* The reserved form-level error line (never a layout shift). */}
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
            title="Continue"
            onPress={() => void handleContinue()}
            loading={isLoading}
            fullWidth
          />
        </View>
      </Card>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingHorizontal: SPACE.lg,
    paddingBottom: SPACE.xl,
  },
  description: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: SPACE.lg,
  },
  form: {
    gap: SPACE.sm,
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
  formDiagnostics: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginTop: SPACE.xs,
  },
})
