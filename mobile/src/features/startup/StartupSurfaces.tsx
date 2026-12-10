// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * THE application startup surfaces (the native startup-defect correction,
 * unified-application §87 runtime verification): the root gate
 * (app/index.tsx) renders one of these while the mandatory session probe
 * resolves — a REAL, visible surface under the (now deterministic)
 * native splash, never a null render.
 *
 *   StartupPending  — the white surface with the original FUSION ONE
 *                     logo and a plain activity indicator: the honest
 *                     bounded wait while GET /api/auth/session resolves
 *                     (the transport's own per-method timeout bounds it).
 *                     It visually CONTINUES the pure-white splash, so the
 *                     transition is seamless.
 *   StartupFailure  — the RECOVERABLE error surface for a probe that
 *                     failed on the transport path (unreachable backend,
 *                     offline device, timeout): the canonical error copy,
 *                     Try Again (re-run the probe) and Go to Sign In (the
 *                     probe failure does not decide the session — the
 *                     sign-in surface owns its own honest errors).
 *   StartupMisconfigured — the terminal build-configuration surface (a
 *                     missing/invalid EXPO_PUBLIC_API_BASE_URL): the
 *                     core's loud validation message with NO wrong-origin
 *                     risk (every request keeps failing loudly).
 *
 * None of these is a timeout hack or a forced splash dismissal: the
 * application reaches a real screen by construction, and every failure
 * path is OBSERVABLE and recoverable instead of a permanent splash.
 */
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native'

import { FONT, INDIGO, SPACE, DANGER, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { Button } from '@/ui/Button'

/** The brand mark (the Expo-managed asset — the same logo the app icon and
 *  the pure-white splash use). */
const LOGO = require('../../../assets/images/logo.png')

/**
 * The bounded wait surface — pure white (the splash background), the
 * original logo centered at the SPLASH'S OWN size (imageWidth 200 — the
 * same rendering width the native splash uses, so the dismissed splash
 * and this surface are one continuous visual), a plain indicator. No
 * fabricated content, no artificial animation.
 */
export function StartupPending() {
  return (
    <View style={styles.screen} accessibilityRole="progressbar" accessible>
      <Image source={LOGO} style={styles.logo} resizeMode="contain" />
      <ActivityIndicator color={INDIGO} size="small" />
    </View>
  )
}

export interface StartupFailureProps {
  /** The canonical error copy (the probe's classified message). */
  message: string
  /** Re-run the session probe (the provider's refreshAccess). */
  onRetry: () => void
  /** Route to the sign-in surface (its own errors are honest). */
  onGoToSignIn: () => void
  /** True while the retry probe is in flight. */
  isRetrying?: boolean
}

/**
 * The RECOVERABLE transport-failure surface. The user is never stranded:
 * both actions are always available.
 */
export function StartupFailure({ message, onRetry, onGoToSignIn, isRetrying = false }: StartupFailureProps) {
  return (
    <View style={styles.screen} accessible>
      <View style={styles.block}>
        <Text style={styles.title}>Cannot reach FUSION ONE</Text>
        <Text style={styles.message}>{message}</Text>
        <View style={styles.actions}>
          <Button title="Try Again" onPress={onRetry} loading={isRetrying} fullWidth />
          <Button title="Go to Sign In" variant="outline" onPress={onGoToSignIn} disabled={isRetrying} fullWidth />
        </View>
      </View>
    </View>
  )
}

/**
 * The terminal build-configuration surface (a broken build must be
 * rebuilt/reinstalled — shown plainly, never a dead splash). No actions:
 * nothing on-device can repair a build-time constant.
 */
export function StartupMisconfigured({ message }: { message: string }) {
  return (
    <View style={styles.screen} accessible>
      <View style={styles.block}>
        <Text style={styles.title}>This build is not configured</Text>
        <Text style={styles.message}>{message}</Text>
        <Text style={styles.note}>
          Reinstall the application or contact your administrator. The application cannot connect anywhere until it
          is rebuilt with its server address.
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    // The SAME pure white as the native splash background — the dismissed
    // splash and this surface are one continuous white frame in both
    // light and dark system modes.
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACE.xl,
    gap: SPACE.lg,
  },
  logo: {
    // imageWidth parity with the native splash configuration (app.json):
    // the SAME logo at the SAME rendered size — the visual continuation of
    // the dismissed splash.
    width: 200,
    height: 200,
  },
  block: {
    width: '100%',
    maxWidth: 400,
    gap: SPACE.md,
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    textAlign: 'center',
  },
  message: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  note: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  actions: {
    gap: SPACE.sm,
    marginTop: SPACE.sm,
  },
})
