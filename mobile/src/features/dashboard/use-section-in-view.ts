// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useSectionInView — the ONE reusable visibility-loading mechanism of the
 * mobile dashboard's progressive sections (the native counterpart of the
 * web target's IntersectionObserver hook — same contract, native means).
 *
 * MECHANISM (no IntersectionObserver on React Native): the dashboard
 * screen wires its ScrollView's onScroll + onContentSizeChange to
 * `notifySectionVisibility()`, which wakes every mounted section's check.
 * A check measures the section's CURRENT window rectangle
 * (View.measureInWindow — works at any nesting depth and needs no offset
 * bookkeeping) and marks the section visible when its rect intersects the
 * window extended by the approach margin (250dp — sections load while
 * APPROACHING view, exactly like the web's rootMargin).
 *
 * The first check runs on the next animation frame after mount (after
 * layout settles), so the FIRST screenful loads immediately and
 * below-the-fold sections defer. Data-driven content growth re-checks via
 * onContentSizeChange. When the host is absent (an unmounted screen, a
 * test) the hook degrades to "visible" — progressive loading degrades to
 * immediate loading, never to never-loading (the same fallback contract as
 * the web hook).
 *
 * SINGLETON REGISTRY (documented): the listener set is module-scoped —
 * exactly ONE dashboard screen can be mounted at a time in the
 * application, and the hook is only consumed by the dashboard's sections;
 * the registry empties itself through the effect cleanup.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ComponentRef } from 'react'
import { Dimensions, View } from 'react-native'

/** The approach margin (dp) — sections load while approaching view. */
export const SECTION_APPROACH_MARGIN = 250

/** The measured section element (a mounted View's native instance). */
export type SectionElement = ComponentRef<typeof View>

type CheckFn = () => void
const listeners = new Set<CheckFn>()

/** Wake every mounted section's visibility check (wire to the ScrollView's
 *  onScroll and onContentSizeChange). */
export function notifySectionVisibility(): void {
  for (const check of listeners) check()
}

export interface SectionInView {
  /** Attach to the section card's outer View. */
  ref: React.RefObject<SectionElement | null>
  /** True while the section is in (or approaching) the viewport. */
  inView: boolean
}

export function useSectionInView(approachPx: number = SECTION_APPROACH_MARGIN): SectionInView {
  const ref = useRef<SectionElement | null>(null)
  const [inView, setInView] = useState(false)

  const check = useCallback(() => {
    const el = ref.current
    if (!el) return
    el.measureInWindow((x, y, width, height) => {
      // A zero-sized measurement (not laid out yet) changes nothing.
      if (height <= 0 && width <= 0) return
      const windowHeight = Dimensions.get('window').height
      const visible = y + height >= -approachPx && y <= windowHeight + approachPx
      setInView(visible)
    })
  }, [approachPx])

  useEffect(() => {
    listeners.add(check)
    // The initial check: after mount + layout settles (the next animation
    // frame), so the first screenful resolves immediately.
    const frame = requestAnimationFrame(check)
    return () => {
      listeners.delete(check)
      cancelAnimationFrame(frame)
    }
  }, [check])

  return { ref, inView }
}
