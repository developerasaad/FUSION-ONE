// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * useRouteNavigate — the application's guarded forward navigation.
 *
 * The complement of useAppBack: a route link that must never create
 * DUPLICATE history entries when its target is already the active route.
 * Clicking a control that targets the page you are already on (the header's
 * New Sale while the sale editor is open, the Messages icon on /messages)
 * must not push a new entry — which would both pollute browser history and
 * remount/reset the active page's state (an editor's entered form data).
 *
 * The guard compares the target pathname with the CURRENT pathname: an
 * exact match performs no navigation at all; every other target navigates
 * normally (a new history entry, like any link).
 */
import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'

export function useRouteNavigate(): (to: string) => void {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  return useCallback(
    (to: string) => {
      if (pathname === to) return
      navigate(to)
    },
    [navigate, pathname],
  )
}
