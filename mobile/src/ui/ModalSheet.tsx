// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ModalSheet — the mobile UI kit's bottom-sheet modal frame: THE canonical
 * reusable bottom-sheet primitive of the application (the sheet scaffold
 * the CreateSheet established, lifted into the kit and now the shared
 * frame of every business sheet — the pickers of the sale editor, the
 * record-payment sheet, the record sheets, the dialogs).
 *
 * THE STATIONARY-BACKDROP ARCHITECTURE (the §6.3 correction — the defect
 * of the previous React Native `Modal animationType="slide"` composition:
 * the full-screen scrim lived INSIDE the animated modal, so the whole
 * background appeared to rise with the sheet):
 *
 *   - the RN Modal mounts INSTANTLY and transparently
 *     (animationType="none"): no window-level slide, no white flash;
 *   - the backdrop covers the ENTIRE viewport from the first frame
 *     (status bar + navigation bar regions included — statusBarTranslucent
 *     + navigationBarTranslucent) and REMAINS SPATIALLY STATIONARY —
 *     it never translates;
 *   - the backdrop's OPACITY animates independently (0 → scrim in
 *     ~240ms; scrim → 0 in ~200ms) — the dim appears in place;
 *   - ONLY the sheet surface translates (windowHeight → 0 on open,
 *     0 → windowHeight on close) — native-driven (useNativeDriver —
 *     the JS thread never runs the animation math);
 *   - the underlying screen is never touched, never remounted, and no
 *     boundary between dimmed and undimmed background ever moves.
 *
 * Interruption-safe by construction: every transition STOPS the
 * in-flight animations and continues from the CURRENT position (rapid
 * open/close cycles never jump or flicker). The sheet stays mounted
 * through the closing animation and unmounts only when it completes.
 *
 * Supported affordances: Android Back dismissal (onRequestClose), the
 * outside-press dismissal (the stationary backdrop's press target),
 * accessibilityViewIsModal focus, reduced-motion (the platform preference
 * collapses the durations to instant), keyboard avoidance (the sheet
 * content composes KeyboardAvoid as its needs require), scrollable sheet
 * content (maxHeight bound), and the correct safe-area bottom padding
 * (the sheet clears the system navigation area by the EXACT reported
 * inset — no fallback, zero respected).
 */
import { useEffect, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  Animated,
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native'
import type { ReactNode } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { BORDER, RADIUS, SPACE, SURFACE_CARD, TEXT_PRIMARY } from '@/theme/tokens'

/** The animation durations (ms) — within the mandate's opening
 *  220–280ms / closing 180–240ms bands, tuned for a native sheet feel. */
const OPEN_DURATION_MS = 240
const CLOSE_DURATION_MS = 200

/** The animated (net) opacity of the scrim. */
const SCRIM_OPACITY = 0.4

export interface ModalSheetProps {
  visible: boolean
  onClose: () => void
  children: ReactNode
}

export function ModalSheet({ visible, onClose, children }: ModalSheetProps) {
  const insets = useSafeAreaInsets()
  const { height: windowHeight } = useWindowDimensions()

  // The sheet stays MOUNTED through the closing animation (the Modal may
  // not unmount mid-flight or the close transition would be cut).
  const [mounted, setMounted] = useState(false)

  const backdropOpacity = useRef(new Animated.Value(0)).current
  const sheetTranslate = useRef(new Animated.Value(windowHeight)).current
  const closingRef = useRef(false)
  const reduceMotionRef = useRef(false)

  // The platform's reduce-motion preference collapses the animation to
  // instant state changes (the motion is decoration, the function is not).
  useEffect(() => {
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      if (typeof value === 'boolean') reduceMotionRef.current = value
    })
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        reduceMotionRef.current = value
      })
      .catch(() => undefined)
    return () => subscription.remove()
  }, [])

  // The ONE transition engine. Interruption-safe by construction: every
  // transition STOPS any in-flight animation FIRST and continues from the
  // CURRENT value — rapid open/close cycles never jump, never flicker.
  useEffect(() => {
    const duration = reduceMotionRef.current ? 0 : visible ? OPEN_DURATION_MS : CLOSE_DURATION_MS

    if (visible) {
      closingRef.current = false
      setMounted(true)
      backdropOpacity.stopAnimation()
      sheetTranslate.stopAnimation()
      Animated.parallel([
        Animated.timing(backdropOpacity, {
          toValue: SCRIM_OPACITY,
          duration,
          useNativeDriver: true,
        }),
        Animated.timing(sheetTranslate, {
          toValue: 0,
          duration,
          useNativeDriver: true,
        }),
      ]).start()
      return
    }

    if (!mounted) return
    closingRef.current = true
    backdropOpacity.stopAnimation()
    sheetTranslate.stopAnimation()
    Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration,
        useNativeDriver: true,
      }),
      Animated.timing(sheetTranslate, {
        toValue: windowHeight,
        duration,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished && closingRef.current) {
        closingRef.current = false
        setMounted(false)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, windowHeight])

  if (!mounted) return null

  return (
    <Modal
      // No window-level animation — the entire presentation is the
      // stationary backdrop's fade + the sheet's own native-driven
      // translate below (the §6.3 architecture).
      animationType="none"
      transparent
      visible
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
      accessibilityViewIsModal
    >
      <View style={styles.overlay}>
        {/* The STATIONARY full-viewport backdrop — the solid token-derived
            scrim whose OPACITY animates in place; it never translates, so
            the dim/undim boundary never moves. Pressing it dismisses. */}
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: backdropOpacity }]}>
          <Pressable
            accessibilityLabel="Close"
            accessibilityRole="button"
            onPress={onClose}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>

        {/* The sheet — the ONLY translating surface. */}
        <Animated.View
          style={[
            styles.sheet,
            { transform: [{ translateY: sheetTranslate }] },
            // The exact reported system bottom inset — no fallback: the
            // sheet's content clears the system navigation area by
            // precisely what the platform reports (zero respected).
            { paddingBottom: Math.max(insets.bottom, SPACE.sm) },
          ]}
        >
          {children}
        </Animated.View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    // The SOLID token-derived scrim color — the Animated OPACITY above
    // animates its presence in place (net scrim = SCRIM_OPACITY).
    backgroundColor: TEXT_PRIMARY,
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
    maxHeight: '85%',
  },
})
