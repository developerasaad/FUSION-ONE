// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * CollapsibleSearch — the ONE shared scroll-synchronized collapse/reveal
 * region for the searchable mobile registers (§8.3 of the stabilization
 * mandate):
 *
 *   - the register's header block (the title row + the search field) is a
 *     FIXED region of the screen's column layout — it lives OUTSIDE the
 *     scrolling list, directly above it;
 *   - it COLLAPSES naturally as the user browses deeper into the records;
 *   - it becomes visible and reachable again the moment the user REVERSES
 *     the scroll direction — REGARDLESS of how far down the list has been
 *     scrolled (the previous in-list header expanded far above the
 *     viewport, where the user could neither see nor touch it);
 *   - the header region and the scrollable content operate as one
 *     coordinated interaction: the same scroll controller drives the one
 *     region, there are no disconnected overlays, no duplicate search
 *     controls, and no second list framework.
 *
 * ANIMATION-FEEDBACK-FREE BY CONSTRUCTION: the region is outside the list
 * content, so its height animation produces NO scroll-content changes and
 * therefore no scroll events — the direction detection can never see the
 * animation's own layout work and oscillate. (The list's own height
 * change as the region collapses does not move the scroll offset.)
 *
 * Direction tracking (the actual-movement contract):
 *
 *   - the controller tracks the EXTREME offset reached since the last
 *     toggle — the anchor. While expanded the anchor is the HIGHEST offset
 *     reached (it follows any upward movement); collapse requires net
 *     DOWNWARD movement of COLLAPSE_DELTA from that anchor, below the top
 *     zone. While collapsed the anchor is the DEEPEST offset reached (it
 *     follows any further downward movement); reveal requires net UPWARD
 *     movement of REVEAL_DELTA from that anchor, or arriving at the top
 *     zone (pull-to-refresh offsets are negative — they reveal too).
 *     Rapid reversals inside the deltas toggle nothing (hysteresis); the
 *     detector reads ACTUAL directional movement, never a comparison of
 *     the current offset against a stored transition position.
 *   - React state updates happen ONLY on an actual toggle (never per
 *     scroll event; the per-event work is a few arithmetic comparisons).
 *   - an ACTIVE typing session never collapses its own field away (focus
 *     reveals and suppresses collapse); the query text and filters are
 *     NEVER reset by a collapse or reveal — the input stays mounted and
 *     keeps its state;
 *   - a hidden region cannot intercept touches (pointerEvents none while
 *     fully collapsed) and hides from accessibility traversal;
 *   - pagination, short/empty lists (no scroll events — the region simply
 *     stays) and safe-area insets need no special cases.
 *
 * Usage inside a register screen:
 *
 *   const searchCollapse = useCollapsibleSearch()
 *   <View style={styles.screen}>
 *     <CollapsibleSearchRegion collapse={searchCollapse}>
 *       <View style={styles.headerBlock} onLayout={searchCollapse.measure}>
 *         …title row…
 *         …search field (attach setFocused to its TextInput)…
 *       </View>
 *     </CollapsibleSearchRegion>
 *     <FlatList
 *       onScroll={searchCollapse.onScroll}
 *       scrollEventThrottle={searchCollapse.scrollEventThrottle}
 *       …records…
 *     />
 *   </View>
 */
import { useCallback, useRef, useState } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import { Animated, StyleSheet } from 'react-native'

/** Net downward movement (from the expanded extreme, below the top zone)
 *  needed to collapse — the hysteresis that keeps rapid reversals from
 *  toggling. */
const COLLAPSE_DELTA = 24
/** Net upward movement (from the collapsed extreme) needed to reveal
 *  again (smaller: revealing is cheap). */
const REVEAL_DELTA = 12
/** The near-top zone where the region is always expanded (pull-to-refresh
 *  pulls the offset negative — that reveals too). */
const TOP_ZONE = 48
/** The transition duration. */
const COLLAPSE_MS = 200
/** The measured-height floor while the first layout hasn't arrived (the
 *  app's established minimum touch target for the search boxes). */
const MIN_REGION = 44

export interface CollapsibleSearchController {
  /** Attach to the scrolling list's onScroll. */
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  /** The throttle to use with onScroll (bounded JS-thread frequency). */
  scrollEventThrottle: 16
  /** Attach to the header block's onLayout — measures the natural height
   *  the region animates between. (A structural event type: the exact RN
   *  synthetic-event generic varies across the workspace's RN type
   *  surfaces; the structural contract is the stable one.) */
  measure: (event: { nativeEvent: { layout: { height: number } } }) => void
  /** Attach to the search TextInput's onFocus/onBlur — an active typing
   *  session never collapses its own field away (focus also REVEALS the
   *  region if it was collapsed). */
  setFocused: (focused: boolean) => void
  /** Force the region open (programmatic uses: focusing through the
   *  keyboard restore, an external search affordance). */
  reveal: () => void
  /** Whether the region is currently collapsed (drives pointerEvents and
   *  the accessibility hiding of the hidden field). */
  isCollapsed: boolean
  /** The single progress value the region interpolates from. */
  progress: Animated.Value
  /** The measured natural height of the wrapped header block. */
  naturalHeight: number
}

export function useCollapsibleSearch(): CollapsibleSearchController {
  const [isCollapsed, setIsCollapsed] = useState(false)
  const collapsedRef = useRef(false)
  const focusedRef = useRef(false)
  const lastYRef = useRef<number | null>(null)
  /** The extreme offset reached since the last toggle — the ANCHOR the net
   *  directional movement is measured against: the highest offset reached
   *  while expanded (it follows upward movement), the deepest offset
   *  reached while collapsed (it follows downward movement). It is a
   *  MOVEMENT extreme — never a stored transition position. */
  const anchorRef = useRef(0)
  const progressRef = useRef(new Animated.Value(0))
  const [naturalHeight, setNaturalHeight] = useState(MIN_REGION)
  const naturalHeightRef = useRef(MIN_REGION)

  const applyCollapse = useCallback(() => {
    if (collapsedRef.current) return
    collapsedRef.current = true
    setIsCollapsed(true)
    Animated.timing(progressRef.current, {
      toValue: 1,
      duration: COLLAPSE_MS,
      useNativeDriver: false, // height cannot run on the native driver
    }).start()
  }, [])

  const applyReveal = useCallback(() => {
    if (!collapsedRef.current) return
    collapsedRef.current = false
    setIsCollapsed(false)
    Animated.timing(progressRef.current, {
      toValue: 0,
      duration: COLLAPSE_MS,
      useNativeDriver: false,
    }).start()
  }, [])

  const reveal = useCallback(() => {
    anchorRef.current = lastYRef.current ?? anchorRef.current
    applyReveal()
  }, [applyReveal])

  const setFocused = useCallback(
    (focused: boolean) => {
      focusedRef.current = focused
      // A focused search field must be visible and usable — focus reveals
      // the region (and an active typing session never collapses it away).
      if (focused) applyReveal()
    },
    [applyReveal],
  )

  const measure = useCallback(
    (event: { nativeEvent: { layout: { height: number } } }) => {
      const height = event.nativeEvent.layout.height
      // The latch keeps the NATURAL height (the content's own layout): the
      // region's animated clipping never shrinks the content's layout, so
      // the monotonic max is the natural height even mid-animation.
      if (height > naturalHeightRef.current) {
        naturalHeightRef.current = height
        setNaturalHeight(height)
      }
    },
    [],
  )

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = event.nativeEvent.contentOffset.y
      const last = lastYRef.current
      lastYRef.current = y
      if (last == null) return
      if (focusedRef.current) return // an active typing session stays in place

      if (!collapsedRef.current) {
        // EXPANDED — the anchor is the highest offset reached while
        // expanded: it follows any upward movement.
        if (y < anchorRef.current) anchorRef.current = y
        // Collapse on net DOWNWARD movement from that extreme, below the
        // top zone.
        if (y > TOP_ZONE && y - anchorRef.current >= COLLAPSE_DELTA) {
          anchorRef.current = y
          applyCollapse()
        }
      } else {
        // COLLAPSED — the anchor is the deepest offset reached while
        // collapsed: it follows any further downward movement.
        if (y > anchorRef.current) anchorRef.current = y
        // Reveal on net UPWARD movement from that extreme, or on arriving
        // at the genuine top zone (pull-to-refresh included).
        if (y <= TOP_ZONE || anchorRef.current - y >= REVEAL_DELTA) {
          anchorRef.current = y
          applyReveal()
        }
      }
    },
    [applyCollapse, applyReveal],
  )

  return {
    onScroll,
    scrollEventThrottle: 16,
    measure,
    setFocused,
    reveal,
    isCollapsed,
    progress: progressRef.current,
    naturalHeight,
  }
}

/** The animated region that wraps the register's fixed header block (the
 *  title row + the search field — the block the scroll controller
 *  collapses and reveals). The height and opacity interpolate from the
 *  single progress value; the content clips inside (overflow hidden), a
 *  fully hidden region stops intercepting touches and hides from
 *  accessibility traversal. */
export function CollapsibleSearchRegion({
  collapse,
  children,
}: {
  collapse: CollapsibleSearchController
  children: React.ReactNode
}) {
  const { progress, naturalHeight, isCollapsed } = collapse
  const height = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [naturalHeight, 0],
  })
  const opacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0],
  })
  return (
    <Animated.View
      style={[styles.region, { height, opacity }]}
      pointerEvents={isCollapsed ? 'none' : 'auto'}
      importantForAccessibility={isCollapsed ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={isCollapsed}
    >
      {children}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  region: {
    // No margins of its own: the region replaces the header block IN PLACE
    // in the screen's column (the block's own padding and the region's
    // content keep applying, so the expanded geometry is byte-identical to
    // the unwrapped block).
    overflow: 'hidden',
  },
})
