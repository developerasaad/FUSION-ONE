// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE mobile structural layout metrics (unified-application §35–76).
 *
 * The DESIGN LANGUAGE (colors, spacing scale, radii, typography, the 44dp
 * touch-target minimum) lives in theme/tokens.ts. THIS module carries the
 * STRUCTURAL measurements of the application shell — the fixed chrome
 * geometry every screen composes against (§36–38): the header row, the
 * bottom navigation row, the Create FAB and its sun-half protrusion, and
 * the content-width bound of the pre-app centered card surfaces.
 *
 * These are measurements, not decoration: every value is declared ONCE here
 * so no screen invents an ad-hoc px value, and the shell chrome (rendered
 * as overlays by the (app) layout) and the screens (which pad their content
 * around that chrome) can never drift apart.
 */

import { SPACE, TOUCH_TARGET_MIN } from './tokens'

/** The fixed AppHeader content row height (§36 — fixed header height). */
export const HEADER_ROW_HEIGHT = 56
/** The fixed BottomNav content row height (§37). */
export const NAV_ROW_HEIGHT = 56
/** The central Create FAB diameter (§38 — circular, 56dp). */
export const FAB_SIZE = 56
/**
 * How far the FAB's top edge protrudes above the nav bar's top edge — the
 * sun-half-rising look (§38: raised so ~16dp protrudes above the bar).
 */
export const FAB_PROTRUSION = 16
/** The max content width of the centered pre-app card surfaces (auth). */
export const AUTH_CARD_MAX_WIDTH = 400
/** The FUSION ONE brand mark size on the branding surfaces (§36: auth only). */
export const BRAND_LOGO_SIZE = 56
/** The shared icon size scale (dp). */
export const ICON_SIZE = {
  xs: 14,
  sm: 16,
  md: 20,
  lg: 24,
} as const

/** The smallest interactive target the chrome may reserve (§76). */
export const MIN_TARGET = TOUCH_TARGET_MIN

/**
 * The nav bar's bottom padding: the safe-area home-indicator inset, or a
 * small breathing room when the device reports none (the Expo web
 * verification target). ONE derivation so the bar, the tab screens'
 * content insets and the FAB offset can never drift apart.
 */
export function navBarBottomPad(safeBottomInset: number): number {
  return safeBottomInset > 0 ? safeBottomInset : SPACE.xs
}

/**
 * The FAB's bottom offset inside the shell frame: positions the circle so
 * its top edge lands exactly FAB_PROTRUSION (16dp) ABOVE the nav bar's
 * visual top edge (the sun-half-rising look — the lower part of the circle
 * rides inside the bar's visual area, the upper part protrudes above it).
 */
export function fabBottomOffset(safeBottomInset: number): number {
  return navBarBottomPad(safeBottomInset) + NAV_ROW_HEIGHT + FAB_PROTRUSION - FAB_SIZE
}
