// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useSectionInView — the ONE reusable visibility-loading mechanism for
 * the dashboard's progressive sections.
 *
 * A native IntersectionObserver rooted at the application's actual scroll
 * container (AppShell's <main>), with a root margin so sections load
 * while APPROACHING view. Returns the ref to attach to the section card
 * and whether it is currently in view (or approaching). When
 * IntersectionObserver is unavailable (old runtime / test environment
 * without the stub) the hook degrades to "visible" — progressive loading
 * degrades to immediate loading, never to never-loading.
 */
import { useEffect, useRef, useState } from 'react'

export function useSectionInView(rootMargin = '250px') {
  const ref = useRef<HTMLDivElement | null>(null)
  const [inView, setInView] = useState(false)

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const el = ref.current
    if (!el) return
    const scrollRoot = document.querySelector('main')
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setInView(entry.isIntersecting)
      },
      {
        root: scrollRoot instanceof HTMLElement ? scrollRoot : null,
        rootMargin,
      },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [rootMargin])

  return [ref, inView] as const
}
