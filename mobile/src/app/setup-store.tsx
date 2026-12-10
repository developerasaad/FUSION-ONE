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
 * Access semantics (the mobile mirror of the web's RequireOwnerSetup
 * guard, with the §34 mobile routing instruction preserved): the wizard's
 * owner stays ONLY with a complete personal profile (OWNER_SETUP_REQUIRED
 * + profileComplete — the profile gate precedes store onboarding exactly
 * as on the web; an owner missing their display_name is routed to
 * /profile-setup first), a configured store (READY) is routed to the
 * application, and the unauthenticated visitor arriving from the login
 * stage-1 onboarding answer may also land here (§34's routing
 * instruction) and can reach the sign-in screen via Sign out. While the
 * session is resolving, nothing renders (no flash of the wrong surface).
 */
import { StyleSheet, Text, View } from 'react-native'
import { Redirect } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Store } from 'lucide-react-native'

import { useAccessRoute } from '@/platform/access'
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
import { StartupPending } from '@/features/startup/StartupSurfaces'

export default function SetupStoreScreen() {
  const { state, profileComplete, destination } = useAccessRoute()
  const { signOut } = useSession()
  const insets = useSafeAreaInsets()

  // While resolving: the honest pending surface (never a null frame under
  // an already-dismissed splash — the independent review's A-1 correction).
  if (state === 'LOADING') return <StartupPending />
  // The wizard's owner stays only with a complete personal profile (the
  // profile gate precedes store onboarding); §34's stage-1 onboarding
  // answer may land an UNAUTHENTICATED visitor here (the honest surface).
  const owns =
    (state === 'OWNER_SETUP_REQUIRED' && profileComplete) || state === 'UNAUTHENTICATED'
  if (!owns) {
    // READY (store configured) and the profile-incomplete owner route by
    // the one destination table (/home and /profile-setup respectively).
    return <Redirect href={destination ?? '/home'} />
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
