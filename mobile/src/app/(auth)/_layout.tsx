// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The authentication group layout (unified-application §31, §36): the
 * pre-app surfaces — /login and /otp — rendered WITHOUT the application
 * shell (no header, no bottom navigation).
 *
 * The frame is the ONE branding surface of the mobile application (§36):
 * the slate page background with the centered column — the FUSION ONE
 * logo and the product name render HERE ONLY; every authenticated surface
 * shows the configured STORE NAME instead (see AppHeader).
 *
 * ACCESS-STATE ROUTING (§33): this layout is the post-auth handover owner
 * of the auth group — a session that resolves READY or
 * OWNER_SETUP_REQUIRED while an auth screen is focused routes to the
 * application (the mobile mirror of the web's RedirectIfAuthed + the
 * post-verify handover: the OTP screen publishes the freshly issued
 * principal, the session provider resolves the access state, and THIS
 * watcher navigates by the ONE destination table — an authorized user
 * missing their display_name completes their profile FIRST, before /home
 * and before the store wizard). While the session is still resolving, the
 * neutral loading surface renders — never a flash of the form.
 */
import { useEffect } from 'react'
import { Image, StyleSheet, Text, View } from 'react-native'
import { Stack, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { useAccessRoute } from '@/platform/access'
import { useSession } from '@/platform/session'
import { AUTH_CARD_MAX_WIDTH, BRAND_LOGO_SIZE } from '@/theme/layout'
import { FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY } from '@/theme/tokens'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { LoadingIndicator } from '@/ui/LoadingIndicator'

/** The brand mark (the Expo-managed asset — the same logo the app icon uses). */
const LOGO = require('../../../assets/images/logo.png')

export default function AuthLayout() {
  const router = useRouter()
  const { state } = useSession()
  const { destination } = useAccessRoute()
  const insets = useSafeAreaInsets()

  // The post-auth handover: route by the ONE destination table (the
  // profile-completion gate precedes every other authorized destination —
  // the web's RedirectIfAuthed order; the OTP screen never navigates
  // itself — see the header comment). LOADING and UNAUTHENTICATED stay on
  // the form: nothing is decided yet, and the unauthenticated user IS
  // this group's owner.
  useEffect(() => {
    if (state === 'LOADING' || state === 'UNAUTHENTICATED') return
    router.replace(destination ?? '/home')
  }, [state, destination, router])

  // The neutral pre-app loading surface: no form flash while the session
  // resolves (the web guards' NeutralLoader behavior).
  if (state === 'LOADING') return <LoadingIndicator fullscreen label="Loading" />

  return (
    <View style={[styles.frame, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <KeyboardAvoid style={styles.center}>
        <View style={styles.column}>
          {/* The branding block (§36 — the auth surfaces only). */}
          <View style={styles.branding}>
            <Image
              source={LOGO}
              style={styles.logo}
              accessibilityLabel="FUSION ONE logo"
            />
            <Text accessibilityRole="header" style={styles.productName}>
              FUSION ONE
            </Text>
          </View>

          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: 'transparent' },
            }}
          >
            <Stack.Screen name="login" />
            <Stack.Screen name="otp" />
          </Stack>
        </View>
      </KeyboardAvoid>
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  column: {
    width: '100%',
    maxWidth: AUTH_CARD_MAX_WIDTH,
    flex: 1,
  },
  branding: {
    alignItems: 'center',
    gap: SPACE.md,
    paddingVertical: SPACE.xl,
  },
  logo: {
    width: BRAND_LOGO_SIZE,
    height: BRAND_LOGO_SIZE,
    borderRadius: RADIUS.md,
  },
  productName: {
    fontSize: FONT.title,
    fontWeight: '700',
    letterSpacing: 1,
    color: TEXT_PRIMARY,
  },
})
