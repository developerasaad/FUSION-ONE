// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useDebouncedValue — the mobile debounce hook (the cadence reference is
 * the web target's list-page/use-debounced-value + use-debounced-value:
 * the input is immediate, the QUERY receives the debounced value — one
 * paginated request per pause, not per keystroke). Every mobile screen
 * with server-side search composes THIS hook; there is no second
 * implementation.
 */
import { useEffect, useRef, useState } from 'react'

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (timerRef.current != null) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      setDebounced(value)
      timerRef.current = null
    }, delayMs)
    return () => {
      if (timerRef.current != null) clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [value, delayMs])

  return debounced
}
