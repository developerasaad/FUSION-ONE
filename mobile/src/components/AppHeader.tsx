// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AppHeader — the authenticated application header (unified-application
 * §36).
 *
 * Left: the CONFIGURED STORE NAME from the single cached store query
 * (['store','current'] — the same identity the web header/sidebar reads).
 * The name falls back to 'FUSION ONE' only while the store row is absent
 * or unconfigured (the server's zero record); the repeated product branding
 * lives on the AUTH surfaces only (§36 — login is the branding surface).
 * Long names: ONE line with a tail ellipsis and flexShrink on the name
 * area inside the fixed-height row — the name never displaces or overlaps
 * the right-side controls, and the FULL name stays the accessibility label.
 *
 * Right: the two icon-only communication/notification controls (the same
 * pair as the web header, §40): Messages and Alerts. Count badges anchor
 * to the button's UPPER-RIGHT corner — outside the centered glyph box, so
 * the silhouette is never covered; zero counts render no badge. The Alerts
 * badge renders the real summary count (useAlertsSummary — the mobile
 * binding of the web alerts summary); the Messages control renders NO
 * count badge this batch because no genuine unread-count query exists yet
 * (§40: "Do not invent unread message counts").
 */
import { Bell, MessageCircle } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { useAlertsSummary, alertBadgeLabel } from '@/features/alerts/use-alerts'
import { useStore } from '@/features/store/use-store'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_CARD, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN, WARNING } from '@/theme/tokens'
import { HEADER_ROW_HEIGHT, ICON_SIZE } from '@/theme/layout'
import { withAlpha } from '@/ui/color'

/** The fallback name while no configured store row exists (§36). */
const FALLBACK_STORE_NAME = 'FUSION ONE'

export function AppHeader() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { store } = useStore()
  const alerts = useAlertsSummary()

  const storeName = store?.name != null && store.name.trim().length > 0 ? store.name.trim() : FALLBACK_STORE_NAME

  const goMessages = () => router.push('/messages')
  const goAlerts = () => router.push('/alerts')

  return (
    <View style={[styles.frame, { paddingTop: insets.top }]} accessibilityRole="header">
      <View style={styles.row}>
        {/* The configured store name — full name as the accessibility label. */}
        <Text
          accessibilityLabel={storeName}
          numberOfLines={1}
          ellipsizeMode="tail"
          style={styles.storeName}
        >
          {storeName}
        </Text>

        <View style={styles.controls}>
          {/* Messages — icon-only. NO badge this batch: no genuine unread
              count query exists (§40). */}
          <HeaderIconButton
            icon={MessageCircle}
            label="Messages"
            onPress={goMessages}
            badge={null}
            badgeTone="warning"
          />
          {/* Alerts — the real summary count; zero renders no badge. */}
          <HeaderIconButton
            icon={Bell}
            label={`Alerts${alerts.count > 0 ? `, ${alerts.count} active` : ''}`}
            onPress={goAlerts}
            badge={alerts.count > 0 ? alertBadgeLabel(alerts.count) : null}
            badgeTone={alerts.highestSeverity === 'critical' ? 'critical' : 'warning'}
          />
        </View>
      </View>
    </View>
  )
}

interface HeaderIconButtonProps {
  icon: typeof Bell
  label: string
  onPress: () => void
  /** The count label; null renders no badge (§40). */
  badge: string | null
  badgeTone: 'critical' | 'warning'
}

/**
 * One icon-only header control with its optional count badge anchored to
 * the button's upper-right corner — outside the 20dp centered glyph box,
 * never covering the icon (the same geometry as the web bell badge).
 */
function HeaderIconButton({ icon: Icon, label, onPress, badge, badgeTone }: HeaderIconButtonProps) {
  const badgeColors = badgeTone === 'critical' ? DANGER : WARNING
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={SPACE.xs}
      style={styles.button}
    >
      <Icon size={ICON_SIZE.md} color={TEXT_SECONDARY} />
      {badge != null ? (
        <View
          style={[
            styles.badge,
            {
              backgroundColor: withAlpha(badgeColors, 0.16),
              borderColor: SURFACE_CARD,
            },
          ]}
        >
          <Text style={[styles.badgeText, { color: badgeColors }]}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  frame: {
    alignSelf: 'stretch',
    backgroundColor: SURFACE_CARD,
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
  },
  row: {
    height: HEADER_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    paddingHorizontal: SPACE.lg,
  },
  storeName: {
    flexShrink: 1,
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexShrink: 0,
  },
  button: {
    width: TOUCH_TARGET_MIN,
    height: TOUCH_TARGET_MIN,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RADIUS.sm,
  },
  badge: {
    position: 'absolute',
    top: SPACE.xs,
    right: SPACE.xs,
    minWidth: ICON_SIZE.xs,
    height: ICON_SIZE.xs,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: {
    fontSize: 9,
    fontWeight: '700',
    includeFontPadding: false,
  },
})
