// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState, useRef, useEffect, useCallback } from 'react'
import AlertsMenu from '@/features/alerts/AlertsMenu'
import { MessagesControl, OperationalActions } from '@/components/OperationalActions'

/**
 * The application header — branding, the three relocated operational
 * actions (New Sale / New Purchase / Add Stock — see OperationalActions),
 * a subtle separator, then the compact communication/notification controls
 * (Messages icon-only control + the Alerts bell with its count badge).
 *
 * Architecture (the backend-authoritative data architecture): there is NO
 * global financial-year selector here. The header does not control the
 * application-wide data scope — normal pages carry no FY at all (Go resolves
 * the open year), and deliberate historical browsing is the explicit
 * `?fy=<id>` URL context shown by the persistent HistoricalFYBanner (rendered
 * by the AppShell under the header, on FY-scoped routes only). The Financial
 * Year page owns lifecycle management and the historical-entry point.
 */
export default function Header() {
  // The Alerts panel state (the header owns dismissal uniformly: the
  // AlertsMenu registers its container ref for the shared listener).
  const [alertsOpen, setAlertsOpen] = useState(false)
  const openAlerts = useCallback(() => setAlertsOpen((v) => !v), [])
  const closeAlerts = useCallback(() => setAlertsOpen(false), [])
  const alertsDismissRef = useMenuDismiss(alertsOpen, closeAlerts)

  return (
    <div className="flex flex-col shrink-0 z-20 w-full">
      <header className="h-14 bg-white border-b border-slate-200 flex items-center justify-between gap-3 px-4 sm:px-6">
        {/* Branding */}
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/Logo_Rounded.png"
            alt="FUSION ONE Logo"
            width={32}
            height={32}
            className="w-8 h-8 rounded-lg shrink-0 object-contain"
          />
          <span className="hidden sm:inline font-bold text-base text-slate-900 tracking-tight truncate">
            FUSION ONE
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          {/* The relocated business actions (wide: three labeled buttons;
              narrow: the consolidated New ▾ menu — one action list). */}
          <OperationalActions />

          {/* A subtle separator between the operational actions and the
              communication/notification controls. */}
          <div className="h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />

          {/* Messages — icon-only (the user-facing view over the durable
              message system; its own destination, deliberately separate
              from the notifications dropdown). */}
          <MessagesControl />

          {/* Alerts — the canonical operational alert system: grouped,
              server-prepared, flash-free (AlertsMenu owns the panel). */}
          <div ref={alertsDismissRef} className="relative shrink-0">
            <AlertsMenu open={alertsOpen} onToggle={openAlerts} onClose={closeAlerts} />
          </div>
        </div>
      </header>
    </div>
  )
}

// pathname is NOT read here: the active-route treatments live inside the
// controls themselves (MessagesControl) — the header shell stays static.

/**
 * The ONE dismissal behavior of the header's dropdown menus (alerts):
 * close on any outside pointer press and on Escape — listeners exist only
 * while the menu is open. Returns the container ref the caller spreads over
 * its menu wrapper.
 */
function useMenuDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open, onClose])

  return ref
}
