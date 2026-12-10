// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /setup-store — the OWNER_SETUP_REQUIRED surface of the mobile slice (§34).
 *
 * An HONEST surface this milestone — NOT a fake wizard: initial setup —
 * the store profile, the first bank account and payment modes, the first
 * financial year — is a single transactional desktop operation today (the
 * web target's /setup-store wizard), and the mobile onboarding flow is
 * deliberate functional-parity work of the business batches (the mandate's
 * §34 note). This screen explains exactly that, and offers Sign out.
 *
 * Access semantics (mirroring the web's RequireOwnerSetup guard, adapted
 * to this slice): an owner whose store is configured (READY) is routed to
 * the application; the unauthenticated visitor arriving from the login
 * stage-1 onboarding answer may also land here (§34's routing instruction)
 * and can reach the sign-in screen via Sign out. While the session is
 * resolving, nothing renders (no flash of the wrong surface).
 */
import { StyleSheet, Text, View } from 'react-native'
import { Redirect } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Store } from 'lucide-react-native'

import { useSession } from '@/platform/session'
import { Button } from '@/ui/Button'
import { Card } from '@/ui/Card'
import { AUTH_CARD_MAX_WIDTH, ICON_SIZE } from '@/theme/layout'
import {
  BORDER,
  FONT,
  RADIUS,
  SPACE,
  SURFACE_BACKGROUND,
  SURFACE_CARD,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '@/theme/tokens'

export default function SetupStoreScreen() {
  const { state, signOut } = useSession()
  const insets = useSafeAreaInsets()

  // A configured store means the application: never keep the setup
  // surface reachable for a READY session.
  if (state === 'READY') return <Redirect href="/home" />
  // While resolving: no flash of either surface.
  if (state === 'LOADING') return null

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
      <View style={styles.center}>
        <Card style={styles.card}>
          <View style={styles.iconWrap}>
            <View style={styles.iconBadge}>
              <Store size={ICON_SIZE.lg} color={TEXT_SECONDARY} />
            </View>
          </View>

          <Text accessibilityRole="header" style={styles.title}>
            Business setup
          </Text>
          <Text style={styles.body}>
            Initial setup happens once from the FUSION ONE desktop application —
            there you create your store profile, your first bank account and
            your first financial year.
          </Text>
          <Text style={styles.body}>
            This screen stays until your store is configured. Mobile onboarding
            arrives with a later release.
          </Text>

          <Button
            title="Sign out"
            variant="destructive"
            onPress={() => void signOut()}
            fullWidth
            accessibilityHint="Returns to the sign-in screen"
          />
        </Card>
      </View>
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
    paddingHorizontal: SPACE.lg,
  },
  card: {
    alignSelf: 'stretch' as const,
    maxWidth: AUTH_CARD_MAX_WIDTH,
    gap: SPACE.md,
  },
  iconWrap: {
    alignItems: 'center',
    marginBottom: SPACE.sm,
  },
  iconBadge: {
    width: ICON_SIZE.lg + SPACE.lg,
    height: ICON_SIZE.lg + SPACE.lg,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: SURFACE_CARD,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    textAlign: 'center',
    color: TEXT_PRIMARY,
  },
  body: {
    fontSize: FONT.body,
    textAlign: 'center',
    color: TEXT_SECONDARY,
    lineHeight: FONT.body + 8,
  },
})
