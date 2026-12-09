// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useEffect, useState } from 'react'

/**
 * useMediaQuery — the app's ONE viewport-media-query hook (used where the
 * layout's responsive behavior is decided in JS rather than by Tailwind
 * classes: the header's operational-action consolidation, the Sidebar's
 * icon-rail tooltip policy).
 *
 * SSR/test-safe: before hydration the initial value is `false` and the real
 * match is read in an effect, so a jsdom environment without a real layout
 * simply reports `false` (never throws).
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false)

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])

  return matches
}
