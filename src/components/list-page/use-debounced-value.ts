// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useDebouncedValue — returns a value that only updates after `delay` ms of
 * no changes. Used to debounce server-side search input so each keystroke
 * does not fire a fresh paginated request.
 */
import { useEffect, useState } from 'react'

export function useDebouncedValue<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(handle)
  }, [value, delay])
  return debounced
}
