// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The application group layout — THE SHELL FRAME (unified-application
 * §36–§42): AppHeader on top, the expo-router Tabs navigator with its
 * custom BottomNav tab bar and the CreateFab overlay, the CreateSheet,
 * over the slate page background.
 *
 * NAVIGATION ARCHITECTURE (the documented choice): expo-router TABS with
 * a custom tab bar + overlay FAB. ONE Tabs navigator owns every route of
 * the group: the four tab screens (home, sales, inventory, more) plus the
 * pushed surfaces (the More workspace placeholders, the editor routes of
 * the next batches, the messages/alerts destinations) as HIDDEN navigator
 * routes — real, URL-addressable routes that own no slot in the bar and
 * no chrome. The full rationale (the FAB/nav visual unit, the
 * hidden-in-editors contract, the back/deep-link semantics and the
 * editor-stack seam) lives in components/shell.ts.
 *
 * COMPOSITION:
 *   - The BottomNav IS the navigator's tab bar (the `tabBar` render prop):
 *     the five-slot composition Home | Sales | [FAB slot] | Inventory |
 *     More, where the middle slot is RESERVED SPACE for the overlay FAB
 *     and never a navigation destination. It renders ONLY while a tab
 *     screen is focused (the shell-visibility contract); a hidden route
 *     renders NO bar — its surface is full-bleed.
 *   - The AppHeader and the CreateFab are overlays the layout positions
 *     around the navigator: the fixed header row above, the FAB protruding
 *     16dp above the bar's top edge (the theme/layout math). They render
 *     only on tab routes, so pushed surfaces never show the shell.
 *   - The CreateSheet is the RN Modal the FAB opens — a pure overlay; the
 *     navigation state is never touched while it opens or closes.
 *   - backBehavior="history": hardware back (and router.back()) returns to
 *     the previously visited route — tab switches and hidden-surface
 *     visits cycle the actual navigation history exactly once.
 *
 * The tab screens pad their content around the overlay chrome via
 * useShellContentInsets (the documented contract of this shell — see
 * components/shell.ts).
 */
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { Redirect, Tabs, useSegments } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { AppHeader } from '@/components/AppHeader'
import { BottomNav } from '@/components/BottomNav'
import { CreateFab } from '@/components/CreateFab'
import { CreateSheet } from '@/components/CreateSheet'
import { fabBottomOffset, isShellRoute } from '@/components/shell'
import { useAccessRoute } from '@/platform/access'
import { SURFACE_BACKGROUND } from '@/theme/tokens'
import { StartupPending } from '@/features/startup/StartupSurfaces'

export default function AppLayout() {
  // HOOKS-FIRST DISCIPLINE (the gate contract, platform/access.ts): every
  // hook below runs unconditionally BEFORE the access gate's early
  // returns — the gate state can flip mid-flight (a 401 on any screen
  // re-resolves access), and the hook order must be identical on every
  // frame whatever the state becomes. The interrupted first attempt broke
  // exactly this rule; this order is part of the fixed contract.
  const insets = useSafeAreaInsets()
  const segments = useSegments()
  // The shell-visibility contract (§36): a route renders the chrome IFF it
  // is a direct tab screen of this group. Editors and other pushed
  // surfaces declare themselves by route shape — one level deeper.
  const shellVisible = isShellRoute(segments)
  const { state, profileComplete, destination } = useAccessRoute()
  const [createOpen, setCreateOpen] = useState(false)
  const openCreate = () => setCreateOpen(true)
  const closeCreate = () => setCreateOpen(false)

  // THE ACCESS GATE (§33 — the mobile mirror of the web's RequireAppAccess,
  // the defect fix this layout was missing): the protected group mounts
  // ONLY for a READY, profile-complete session. Everything else routes by
  // the one destination table — so:
  //   - a deep link straight into ANY group route (a saved /sales, a
  //     shared /parties/… URL) resolves the same gate — a saved profile
  //     NEVER establishes authentication, and no protected screen mounts
  //     for one frame without a live authorized session;
  //   - an EXPIRED or REVOKED session (a mid-flight 401 anywhere publishes
  //     session-expired; the provider re-resolves access, coalesced to ONE
  //     recheck) lands at /login from wherever it died — and because the
  //     group unmounts, the protected navigator state (the Tabs history)
  //     is destroyed too, never resurrected for the next session;
  //   - an authorized user missing their display_name completes their
  //     profile FIRST (/profile-setup precedes the store wizard and every
  //     application route — the web's post-auth gate order).
  // LOADING renders the honest pending surface (never a null frame under
  // an already-dismissed splash — a cold deep link enters exactly here;
  // the independent review's A-1 correction): the single session
  // resolution must settle before any protected surface decides anything
  // (no flash, no loop).
  if (state === 'LOADING') return <StartupPending />
  if (!(state === 'READY' && profileComplete)) {
    // destination is never null here: LOADING already returned and the
    // one owning state (READY + profileComplete) failed — the fallback is
    // type-narrowing only, unreachable by the table's construction.
    return <Redirect href={destination ?? '/login'} />
  }


  return (
    <View style={styles.frame}>
      <Tabs
        backBehavior="history"
        screenOptions={{
          headerShown: false,
          sceneStyle: { backgroundColor: SURFACE_BACKGROUND },
        }}
        // The custom tab bar — the BottomNav five-slot composition (the
        // FAB slot is reserved space, never a destination). Hidden routes
        // render NO bar: their surfaces are full-bleed (the
        // shell-visibility contract in components/shell.ts).
        tabBar={() => (shellVisible ? <BottomNav /> : null)}
      >
        {/* The four tab screens — the visible slots of the bar. */}
        <Tabs.Screen name="home" />
        <Tabs.Screen name="sales" />
        <Tabs.Screen name="inventory" />
        <Tabs.Screen name="more" />
        {/* Hidden routes — real, URL-addressable surfaces of the group
            that own no bar slot and no chrome (full-bleed, own headers).
            The sale-detail route joined the representative slice's batch
            (the register rows + the dashboard activity rows push here);
            the purchases/parties batch adds their registers, details and
            the purchase editor (reached from More → Purchases /
            More → Parties and the Create sheet's Create Purchase); the
            payments/accounts/exchange/proformas batch adds the money
            register, the balances workspace + its per-account ledger, the
            trade-in register, and the quotation register/detail/editors/
            conversion (reached from More → their rows); the analytics/
            financial-year batch adds the five-tab analytics workspace and
            the FY lifecycle management screen (More → Management). */}
        <Tabs.Screen name="more/[slug]" />
        <Tabs.Screen name="inventory/new" />
        <Tabs.Screen name="sales/new" />
        <Tabs.Screen name="sales/[id]" />
        {/* The invoice detail's Edit action target (the canonical atomic
            edit — prices, date, discount over the sale edit view). */}
        <Tabs.Screen name="sales/[id]/edit" />
        <Tabs.Screen name="purchases" />
        <Tabs.Screen name="purchases/new" />
        <Tabs.Screen name="purchases/[id]" />
        <Tabs.Screen name="parties" />
        <Tabs.Screen name="parties/[id]" />
        <Tabs.Screen name="payments" />
        <Tabs.Screen name="exchange" />
        <Tabs.Screen name="accounts" />
        <Tabs.Screen name="accounts/[id]" />
        <Tabs.Screen name="proformas" />
        <Tabs.Screen name="proformas/new" />
        <Tabs.Screen name="proformas/[id]/index" />
        <Tabs.Screen name="proformas/[id]/edit" />
        <Tabs.Screen name="proformas/[id]/convert" />
        <Tabs.Screen name="messages" />
        <Tabs.Screen name="alerts" />
        <Tabs.Screen name="analytics" />
        <Tabs.Screen name="financial-year" />
        {/* The final business-parity batch adds the real Settings, Users
            administration and Profile surfaces (More → Settings / Users /
            Profile — full-bleed, own headers). */}
        <Tabs.Screen name="settings" />
        <Tabs.Screen name="settings/users" />
        <Tabs.Screen name="profile" />
      </Tabs>

      {shellVisible ? (
        <>
          {/* The chrome overlays — later siblings paint above the navigator. */}
          <View pointerEvents="box-none" style={styles.chromeTop}>
            <AppHeader />
          </View>
          {/* The FAB overlay: touch-transparent except on the FAB itself;
              its bottom offset holds the sun-half protrusion above the
              tab bar's top edge (theme/layout math). */}
          <View
            pointerEvents="box-none"
            style={[styles.fabAnchor, { bottom: fabBottomOffset(insets.bottom) }]}
          >
            <CreateFab onPress={openCreate} />
          </View>
        </>
      ) : null}

      <CreateSheet visible={createOpen} onClose={closeCreate} />
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
  },
  chromeTop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  fabAnchor: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
})
