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
import { Tabs, useSegments } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { AppHeader } from '@/components/AppHeader'
import { BottomNav } from '@/components/BottomNav'
import { CreateFab } from '@/components/CreateFab'
import { CreateSheet } from '@/components/CreateSheet'
import { fabBottomOffset, isShellRoute } from '@/components/shell'
import { SURFACE_BACKGROUND } from '@/theme/tokens'

export default function AppLayout() {
  const insets = useSafeAreaInsets()
  const segments = useSegments()
  // The shell-visibility contract (§36): a route renders the chrome IFF it
  // is a direct tab screen of this group. Editors and other pushed
  // surfaces declare themselves by route shape — one level deeper.
  const shellVisible = isShellRoute(segments)

  const [createOpen, setCreateOpen] = useState(false)
  const openCreate = () => setCreateOpen(true)
  const closeCreate = () => setCreateOpen(false)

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
