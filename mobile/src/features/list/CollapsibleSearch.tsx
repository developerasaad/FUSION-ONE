// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * CollapsibleSearch — the ONE shared scroll-synchronized collapse/reveal
 * region for the searchable mobile registers (§8.3 of the stabilization
 * mandate):
 *
 *   - the search stays in its normal position at the top of the register;
 *   - it COLLAPSES naturally as the user scrolls DOWN through records;
 *   - it becomes accessible again the moment the user REVERSES the scroll
 *     direction — no need to return to the beginning of the register;
 *   - the movement is coordinated with the list: the region lives inside
 *     the FlatList's list-header area, so the records scroll up beneath
 *     the collapsing field and the transition is continuous.
 *
 * Mechanics (the existing scroll position is the ONLY controlling input —
 * no second scrolling framework, no competing animation system):
 *
 *   - the collapse state flips only through the HYSTERESIS thresholds
 *     (a downward movement of COLLAPSE_DELTA past the anchored offset,
 *     only below the TOP_ZONE; any upward movement of REVEAL_DELTA, or
 *     arriving at the top zone, reveals) — rapid direction changes inside
 *     the dead zone toggle nothing;
 *   - React state updates happen ONLY on an actual toggle (never on every
 *     scroll event; the per-event work is a few arithmetic comparisons);
 *   - the transition itself is one Animated.timing over a single progress
 *     value (height + opacity interpolated from it, ~200ms) — the JS
 *     driver, because height cannot run natively;
 *   - an ACTIVE typing session never collapses its own field away (focus
 *     suppresses collapse); the query text and filters are NEVER reset by
 *     a collapse or reveal — the input stays mounted and keeps its state;
 *   - a hidden region cannot intercept touches (pointerEvents none while
 *     fully collapsed) and hides from accessibility traversal;
 *   - pull-to-refresh (content offset ≤ 0), pagination, short/empty lists
 *     (no scroll events at all → the field simply stays) and safe-area
 *     insets (the region is inside the content insets) need no special
 *     cases — they fall out of the scroll-position contract.
 *
 * Usage inside a register screen:
 *
 *   const searchCollapse = useCollapsibleSearch()
 *   <FlatList
 *     onScroll={searchCollapse.onScroll}
 *     scrollEventThrottle={searchCollapse.scrollEventThrottle}
 *     ListHeaderComponent={<>
 *       <View style={styles.header}>…title block…</View>
 *       <CollapsibleSearchRegion collapse={searchCollapse}>
 *         <View style={styles.searchBox} onLayout={searchCollapse.measure}>
 *           …search field (attach setFocused to its TextInput)…
 *         </View>
 *       </CollapsibleSearchRegion>
 *     </>}
 *   />
 */
import { useCallback, useRef, useState } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import { Animated, StyleSheet } from 'react-native'

/** Downward movement (from the anchored offset, below the top zone) needed
 *  to collapse — the hysteresis that keeps rapid reversals from toggling. */
const COLLAPSE_DELTA = 24
/** Upward movement needed to reveal again (smaller: revealing is cheap). */
const REVEAL_DELTA = 12
/** The near-top zone where the field is always expanded (pull-to-refresh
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
  /** Attach to the search box's onLayout — measures the natural height the
   *  region animates between. (A structural event type: the exact RN
   *  synthetic-event generic varies across the workspace's RN type
   *  surfaces; the structural contract is the stable one.) */
  measure: (event: { nativeEvent: { layout: { height: number } } }) => void
  /** Attach to the search TextInput's onFocus/onBlur — an active typing
   *  session never collapses its own field away. */
  setFocused: (focused: boolean) => void
  /** Whether the region is currently collapsed (drives pointerEvents and
   *  the accessibility hiding of the hidden field). */
  isCollapsed: boolean
  /** The single progress value the region interpolates from. */
  progress: Animated.Value
  /** The measured natural height of the wrapped search box. */
  naturalHeight: number
}

export function useCollapsibleSearch(): CollapsibleSearchController {
  const [isCollapsed, setIsCollapsed] = useState(false)
  const collapsedRef = useRef(false)
  const focusedRef = useRef(false)
  const lastYRef = useRef<number | null>(null)
  const sinceRef = useRef(0)
  const progressRef = useRef(new Animated.Value(0))
  const [naturalHeight, setNaturalHeight] = useState(MIN_REGION)

  const setFocused = useCallback((focused: boolean) => {
    focusedRef.current = focused
  }, [])

  const measure = useCallback(
    (event: { nativeEvent: { layout: { height: number } } }) => {
      const height = event.nativeEvent.layout.height
      if (height > 0) setNaturalHeight(height)
    },
    [],
  )

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = event.nativeEvent.contentOffset.y
    const last = lastYRef.current
    lastYRef.current = y
    if (last == null) return
    if (focusedRef.current) return // an active typing session stays in place
    const since = sinceRef.current
    if (!collapsedRef.current) {
      if (y > TOP_ZONE && y - since > COLLAPSE_DELTA) {
        collapsedRef.current = true
        sinceRef.current = y
        setIsCollapsed(true)
        Animated.timing(progressRef.current, {
          toValue: 1,
          duration: COLLAPSE_MS,
          useNativeDriver: false, // height cannot run on the native driver
        }).start()
      }
    } else if (y <= TOP_ZONE || since - y > REVEAL_DELTA) {
      collapsedRef.current = false
      sinceRef.current = y
      setIsCollapsed(false)
      Animated.timing(progressRef.current, {
        toValue: 0,
        duration: COLLAPSE_MS,
        useNativeDriver: false,
      }).start()
    }
  }, [])

  return {
    onScroll,
    scrollEventThrottle: 16,
    measure,
    setFocused,
    isCollapsed,
    progress: progressRef.current,
    naturalHeight,
  }
}

/** The animated region that wraps the register's search box. The height
 *  and opacity interpolate from the single progress value; the content
 *  clips inside (overflow hidden), a fully hidden region stops
 *  intercepting touches and hides from accessibility traversal. */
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
    // No margins of its own: the region replaces the search box IN PLACE
    // inside the register's existing list-header layout (the surrounding
    // header's gap and margins keep applying, so the expanded geometry is
    // byte-identical to the unwrapped field).
    overflow: 'hidden',
  },
})
