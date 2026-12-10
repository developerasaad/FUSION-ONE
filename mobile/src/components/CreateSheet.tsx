// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * CreateSheet — the central Create control's modal bottom sheet (§39).
 *
 * Pressing the CreateFab opens this sheet: a modal bottom sheet built
 * with the React Native Modal primitive (slide animation, NO external
 * library) — a token-derived scrim backdrop that dismisses on press, a
 * white sheet surface with rounded top corners, the fixed copy (title
 * "Create", supporting text "What would you like to do?") and the three
 * business actions with icon + title + concise explanation:
 *
 *   Create Sale      — shopping-cart icon  → /sales/new
 *   Create Purchase  — package icon        → /purchases/new
 *   Add Item         — plus-circle icon    → /inventory/new (the inventory
 *                      creation form route, DIRECTLY — not the list)
 *
 * ACTION ENABLEMENT (the current auth semantics): the only frontend
 * creation gate on the web target is the explicit historical financial-year
 * context (web OperationalActions — actions disable while deliberately
 * browsing a closed year); ROLE does not gate creation (owner AND user
 * create — the backend remains the enforcement boundary). This sheet wires
 * the same semantics to the session context (useSession) and the landed
 * mobile historical-FY context (useFyReadOnly — the Financial Year
 * screen's Browse history enters it; the closed-year explanation renders in
 * the disabled note).
 */
import { Package, PlusCircle, ShoppingCart } from 'lucide-react-native'
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { LucideIcon } from 'lucide-react-native'

import { useSession } from '@/platform/session'
import { useFyReadOnly } from '@/features/fy-read-only'
import {
  BORDER,
  DANGER,
  FONT,
  RADIUS,
  SPACE,
  SURFACE_CARD,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '@/theme/tokens'
import { ListRow } from '@/ui/ListRow'
import { withAlpha } from '@/ui/color'

/** One Create action (§39). */
interface CreateAction {
  key: string
  title: string
  explanation: string
  icon: LucideIcon
  /** The editor/form route the action opens. */
  href: string
}

const ACTIONS: readonly CreateAction[] = [
  {
    key: 'create-sale',
    title: 'Create Sale',
    explanation: 'Record a new sale for a customer',
    icon: ShoppingCart,
    href: '/sales/new',
  },
  {
    key: 'create-purchase',
    title: 'Create Purchase',
    explanation: 'Record a new purchase from a supplier',
    icon: Package,
    href: '/purchases/new',
  },
  {
    key: 'add-item',
    title: 'Add Item',
    explanation: 'Add a device to your inventory',
    icon: PlusCircle,
    href: '/inventory/new',
  },
] as const

export interface CreateSheetProps {
  visible: boolean
  onClose: () => void
}

export function CreateSheet({ visible, onClose }: CreateSheetProps) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { state } = useSession()

  // ── The FY read-only gate (the seam, WIRED) ───────────────────────────
  // The mobile historical-FY context has landed (features/fy/fy-context —
  // the Financial Year screen's Browse history enters it, Return to current
  // FY leaves it) and flows through the ONE useFyReadOnly seam this sheet —
  // and the editors — consume: creation actions disable while the user
  // deliberately browses a closed financial year, with the documented
  // explanation below. Normal operation keeps them open (the backend
  // resolves the open year; the backend re-validates every write).
  const fyReadOnly = useFyReadOnly()

  const actionsEnabled = state === 'READY' && !fyReadOnly

  const runAction = (action: CreateAction) => {
    if (!actionsEnabled) return
    onClose()
    // The editors land with their business batches; the routes exist and
    // state their batch honestly until then.
    router.push(action.href)
  }

  return (
    <Modal
      animationType="slide"
      transparent
      visible={visible}
      onRequestClose={onClose}
      accessibilityViewIsModal
    >
      <View style={styles.backdrop}>
        {/* The scrim: press anywhere outside the sheet to dismiss. */}
        <Pressable
          accessibilityLabel="Close create actions"
          accessibilityRole="button"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />

        <View
          style={[styles.sheet, { paddingBottom: insets.bottom > 0 ? insets.bottom : SPACE.lg }]}
        >
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>
              Create
            </Text>
            <Text style={styles.supporting}>What would you like to do?</Text>
          </View>

          <View style={styles.actions}>
            {ACTIONS.map((action) => (
              <ListRow
                key={action.key}
                title={action.title}
                description={action.explanation}
                icon={action.icon}
                onPress={() => runAction(action)}
                disabled={!actionsEnabled}
                hideChevron
                accessibilityHint={actionsEnabled ? undefined : 'Unavailable right now'}
              />
            ))}
          </View>

          {!actionsEnabled ? (
            <Text style={styles.disabledNote}>
              {fyReadOnly
                ? 'Creation is disabled while viewing a closed financial year.'
                : 'Creation is unavailable for this account.'}
            </Text>
          ) : null}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    // The token-derived scrim (TEXT_PRIMARY at 40% — the darkened slate of
    // the design language; no color outside tokens.ts enters here).
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.4),
  },
  sheet: {
    backgroundColor: SURFACE_CARD,
    borderTopLeftRadius: RADIUS.lg,
    borderTopRightRadius: RADIUS.lg,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: BORDER,
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.lg,
    gap: SPACE.md,
  },
  header: {
    alignItems: 'center',
    gap: SPACE.xs,
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  supporting: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  actions: {
    gap: SPACE.sm,
  },
  disabledNote: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
    paddingBottom: SPACE.sm,
  },
})
