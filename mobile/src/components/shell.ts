// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The application shell contract (unified-application §36–§42) — the shared
 * constants, the tab registry and the shell-visibility predicate every
 * shell piece composes against.
 *
 * NAVIGATION ARCHITECTURE (the choice, documented per the mandate): the
 * shell is the expo-router TABS composition with a CUSTOM TAB BAR and an
 * OVERLAY FAB.
 *
 *   src/app/(app)/_layout.tsx renders ONE Expo Router Tabs navigator that
 *   owns every route of the group: the four tab screens (home, sales,
 *   inventory, more) plus the pushed surfaces (the More workspace
 *   placeholders, the editor routes of the next batches, the
 *   messages/alerts destinations) as HIDDEN navigator routes — real,
 *   URL-addressable routes that own no slot in the bar. The BottomNav IS
 *   the navigator's tab bar (the `tabBar` render prop): the five-slot
 *   composition Home | Sales | [FAB slot] | Inventory | More; the
 *   CreateFab overlay is anchored by the layout so it protrudes 16dp
 *   above the bar's top edge (§38), and the CreateSheet is the RN Modal
 *   the FAB opens.
 *
 * Why this composition:
 *   - The tab bar and the raised FAB are one visual unit (§38: the
 *     sun-half look), and the FAB must NEVER be a navigation destination.
 *     With the custom tab bar the middle slot is RESERVED SPACE —
 *     pointer-dead, never a route — and the overlay FAB centers over it.
 *     No phantom tab route exists anywhere.
 *   - The shell must be hidden inside focused surfaces (§36). The custom
 *     tab bar renders ONLY while a tab screen is focused (the
 *     shell-visibility contract below); hidden routes render NO bar, and
 *     the layout's header/FAB overlays are not rendered either — pushed
 *     surfaces are naturally full-bleed, with no per-screen chrome flags
 *     to thread.
 *   - Hardware back + deep links keep working exactly as the platform
 *     intends: every surface is a real route of the ONE navigator —
 *     /home, /sales, /more/purchases, /inventory/new are all
 *     URL-addressable, and backBehavior="history" makes hardware back
 *     (and router.back()) return to the previously visited route — tab
 *     switches and hidden-surface visits cycle the actual navigation
 *     history exactly once, then leave the application.
 *
 * SEAM (the editors of the next batches): hidden routes FOCUS like tabs,
 *   so a visited editor's screen state persists until the navigator is
 *   rebuilt (tab semantics). When the real editors land, nest a Stack
 *   under their tab (e.g. sales/_layout.tsx over index + new — the hrefs
 *   stay unchanged) to restore fresh-push editor semantics; the flat
 *   hidden routes of THIS batch are the honest placeholders that keep
 *   that migration mechanical.
 *
 * SHELL-VISIBILITY CONTRACT (documented; editors land in the next batch):
 *   A route renders the shell chrome IFF it is a DIRECT tab screen of the
 *   (app) group — useSegments() === ['(app)', <one of the tab segments>].
 *   Any deeper route (more/purchases, inventory/new, messages …) is a
 *   focused/pushed surface: full-bleed, own header, no chrome. Editors of
 *   the next batches declare themselves the same way — BY ROUTE SHAPE,
 *   one level deeper than their tab. (A context flag was considered; the
 *   route shape is the flag — it survives deep links, refreshes and
 *   restores, where transient context does not.)
 */
import { Home, MoreHorizontal, Package, ShoppingCart } from 'lucide-react-native'
import type { LucideIcon } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import {
  FAB_PROTRUSION,
  FAB_SIZE,
  HEADER_ROW_HEIGHT,
  NAV_ROW_HEIGHT,
  fabBottomOffset,
  navBarBottomPad,
} from '@/theme/layout'

export {
  FAB_PROTRUSION,
  FAB_SIZE,
  HEADER_ROW_HEIGHT,
  NAV_ROW_HEIGHT,
  fabBottomOffset,
  navBarBottomPad,
}

/** One tab of the bottom navigation (§37). */
export interface ShellTab {
  /** The URL path (the route's href). */
  path: string
  /** The route segment under the (app) group. */
  segment: string
  /** The bar label (≤ 11 characters per §37). */
  label: string
  icon: LucideIcon
}

/** The four tabs (§37). The middle slot of the bar is the FAB — NOT a
 *  navigation destination, never selectable, never in this registry. */
export const SHELL_TABS: readonly ShellTab[] = [
  { path: '/home', segment: 'home', label: 'Home', icon: Home },
  { path: '/sales', segment: 'sales', label: 'Sales', icon: ShoppingCart },
  { path: '/inventory', segment: 'inventory', label: 'Inventory', icon: Package },
  { path: '/more', segment: 'more', label: 'More', icon: MoreHorizontal },
] as const

const TAB_SEGMENTS = new Set(SHELL_TABS.map((tab) => tab.segment))

/**
 * True when the route the user is focused on is a direct tab screen of the
 * (app) group — the routes that render the shell chrome (see the
 * shell-visibility contract in the header comment).
 */
export function isShellRoute(segments: readonly string[]): boolean {
  return segments.length === 2 && segments[0] === '(app)' && TAB_SEGMENTS.has(segments[1] ?? '')
}

/** The tab whose path the given pathname belongs to (null off the tabs). */
export function tabForPathname(pathname: string): ShellTab | null {
  for (const tab of SHELL_TABS) {
    if (pathname === tab.path) return tab
  }
  return null
}

/**
 * The content insets a TAB SCREEN pads its scrollable content with: the
 * safe-area insets plus the overlay chrome (the fixed header row above,
 * the nav row + FAB clearance below). Pushed surfaces are full-bleed and
 * never use this — they render their own headers.
 */
export function useShellContentInsets(): { top: number; bottom: number } {
  const insets = useSafeAreaInsets()
  return {
    top: insets.top + HEADER_ROW_HEIGHT,
    bottom: navBarBottomPad(insets.bottom) + NAV_ROW_HEIGHT,
  }
}
