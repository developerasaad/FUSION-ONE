// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * CreateSheet — the central Create control's modal bottom sheet (§39),
 * composed on the kit's canonical ModalSheet (the stationary-backdrop
 * primitive — the §6.3 architecture: the scrim never moves, only the
 * sheet translates).
 *
 * Pressing the CreateFab opens this sheet: a compact, professional
 * creation surface — the simple "Create" heading with an explicit close,
 * and the FOUR business actions with icon + title + concise explanation:
 *
 *   Create Sale      — shopping-cart icon  → /sales/new
 *   Create Purchase  — package icon        → /purchases/new
 *   Create Proforma  — clipboard icon      → /proformas/new (the
 *                      quotation editor directly — not the register)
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
 * screen's Browse history enters it; the closed-year explanation renders
 * in the disabled note).
 */
import { ClipboardList, Package, PlusCircle, ShoppingCart, X } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'

import { useSession } from '@/platform/session'
import { useFyReadOnly } from '@/features/fy-read-only'
import { DANGER, FONT, SPACE, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { ListRow } from '@/ui/ListRow'
import { ModalSheet } from '@/ui/ModalSheet'
import type { LucideIcon } from 'lucide-react-native'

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
    key: 'create-proforma',
    title: 'Create Proforma',
    explanation: 'Prepare a new quotation for a customer',
    icon: ClipboardList,
    href: '/proformas/new',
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
    router.push(action.href)
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Create
        </Text>
        <Pressable
          accessibilityLabel="Close create actions"
          accessibilityRole="button"
          onPress={onClose}
          hitSlop={SPACE.sm}
          style={styles.closeButton}
        >
          <X size={18} color={TEXT_SECONDARY} />
        </Pressable>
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
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -SPACE.lg,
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
