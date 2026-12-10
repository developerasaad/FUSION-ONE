// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /profile-setup — personal profile completion (§33's post-auth gate), the
 * mobile mirror of the web's ProfileSetupPage + RequireProfileSetup.
 *
 * A proper standalone pre-app surface (NOT a dialog, NOT inside the
 * application shell: no AppHeader, no bottom navigation, no business
 * provider mounts — the root Stack renders it directly, outside both
 * groups). It uses the NORMAL application authentication session and
 * NEVER touches an email token.
 *
 * Reachable ONLY through its guard: an authenticated, ACTIVE owner/user
 * whose display_name is missing (the ONE derivation profileComplete —
 * never a stored flag). Every other state routes by the one destination
 * table, so the guard itself is also the post-completion navigation:
 * on confirmed server success the session is refreshed, the principal
 * arrives with the new display_name, and the guard routes to the access
 * state's destination — /home for a READY user, /setup-store for the
 * owner still onboarding (the mobile handover contract lands at the
 * state destination, like the (auth) watcher; the web's returnTo
 * target has no mobile counterpart yet).
 *
 * On Continue: trim → validate (the same rules the server enforces) →
 * submit ONLY displayName through the self-scoped profile endpoint →
 * wait for confirmed server success → refresh the session. Never
 * navigates before the server succeeds; a failure keeps the previous
 * value untouched and retry is safe.
 */
import { useState } from 'react'
import { Image, StyleSheet, Text, View } from 'react-native'
import { Redirect } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { User } from 'lucide-react-native'

import { useAccessRoute } from '@/platform/access'
import { useSession } from '@/platform/session'
import { updateOwnProfile, validateDisplayName } from '@/features/profile/api'
import { Button } from '@/ui/Button'
import { Card } from '@/ui/Card'
import { Field } from '@/ui/Field'
import { KeyboardAvoid } from '@/ui/KeyboardAvoid'
import { AUTH_CARD_MAX_WIDTH, BRAND_LOGO_SIZE, ICON_SIZE } from '@/theme/layout'
import {
  BORDER,
  FONT,
  RADIUS,
  SPACE,
  SURFACE_BACKGROUND,
  TEXT_DISABLED,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '@/theme/tokens'
import { StartupPending } from '@/features/startup/StartupSurfaces'

/** The brand mark (the Expo-managed asset — the same logo the app icon uses). */
const LOGO = require('../../assets/images/logo.png')

export default function ProfileSetupScreen() {
  const { state, profileComplete, authorized, destination } = useAccessRoute()
  const { refreshAccess } = useSession()
  const insets = useSafeAreaInsets()

  // Transient, page-local form state (never application auth state).
  const [name, setName] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // The guard (RequireProfileSetup, mirrored): the form exists ONLY for an
  // authorized user missing their display_name; every other decided state
  // routes by the one destination table — which is also the success path
  // (the refreshed session flips profileComplete and THIS guard routes to
  // /home or /setup-store). LOADING renders the pending surface (no form
  // flash, no app flash). All hooks run before these returns (the gate
  // contract).
  const owns = authorized && !profileComplete
  // LOADING renders the honest pending surface (never a null frame under
  // an already-dismissed splash — the independent review's A-1 correction).
  if (state === 'LOADING') return <StartupPending />
  if (!owns) return <Redirect href={destination ?? '/home'} />

  const submit = async () => {
    // Prevent duplicate submission (the button is disabled while busy).
    if (busy) return
    const validation = validateDisplayName(name)
    if (!validation.valid) {
      setFormError(validation.message)
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      const result = await updateOwnProfile({ displayName: name })
      if (!result.ok) {
        // The stored value is untouched — retry is safe.
        setFormError(result.message)
        return
      }
      // Confirmed server success. Refresh the session so the gate
      // immediately sees the completed profile (the display_name travels
      // on the session principal — no flag is stored); the guard above
      // performs the navigation on the next resolved frame.
      await refreshAccess()
    } finally {
      setBusy(false)
    }
  }

  return (
    <View
      style={[
        styles.frame,
        {
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <KeyboardAvoid style={styles.center}>
        <View style={styles.column}>
          {/* The branding block (the auth surfaces' shared language). */}
          <View style={styles.branding}>
            <Image source={LOGO} style={styles.logo} accessibilityLabel="FUSION ONE logo" />
            <Text style={styles.productName}>FUSION ONE</Text>
          </View>

          <Card style={styles.card}>
            <View style={styles.iconWrap}>
              <View style={styles.iconBadge}>
                <User size={ICON_SIZE.md} color={TEXT_SECONDARY} />
              </View>
            </View>

            <Text accessibilityRole="header" style={styles.title}>
              Complete your profile
            </Text>
            <Text style={styles.description}>Let&apos;s get your account ready.</Text>

            <View style={styles.form}>
              <Field
                label="Your name"
                value={name}
                onChangeText={(text) => {
                  setName(text)
                  if (formError != null) setFormError(null)
                }}
                error={formError}
                required
                placeholder="e.g. Wamiq Khan"
                autoComplete="name"
                textContentType="name"
                returnKeyType="done"
                onSubmitEditing={() => void submit()}
                autoFocus
              />

              <Button
                title="Continue"
                onPress={() => void submit()}
                loading={busy}
                disabled={busy}
                fullWidth
                accessibilityHint="Saves your name and continues"
              />
              <Text style={styles.footer}>You can change this later from Profile.</Text>
            </View>
          </Card>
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
  card: {
    gap: SPACE.md,
  },
  iconWrap: {
    alignItems: 'center',
  },
  iconBadge: {
    width: 48,
    height: 48,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: BORDER,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    textAlign: 'center',
    color: TEXT_PRIMARY,
  },
  description: {
    fontSize: FONT.body,
    textAlign: 'center',
    color: TEXT_SECONDARY,
  },
  form: {
    gap: SPACE.md,
  },
  footer: {
    fontSize: FONT.caption,
    textAlign: 'center',
    color: TEXT_DISABLED,
  },
})
