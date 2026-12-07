// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState, useRef, useEffect, useCallback } from 'react'
import { Link, useLocation } from 'react-router'
import { MessageCircle } from 'lucide-react'
import AlertsMenu from '@/features/alerts/AlertsMenu'
import { cn } from '@/components/ui/utils'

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

/**
 * The application header — branding + Messages + Alerts.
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
  const { pathname } = useLocation()

  // The Alerts panel state (the header owns dismissal uniformly: the
  // AlertsMenu registers its container ref for the shared listener).
  const [alertsOpen, setAlertsOpen] = useState(false)
  const openAlerts = useCallback(() => setAlertsOpen((v) => !v), [])
  const closeAlerts = useCallback(() => setAlertsOpen(false), [])
  const alertsDismissRef = useMenuDismiss(alertsOpen, closeAlerts)

  return (
    <div className="flex flex-col shrink-0 z-20 w-full">
      <header className="h-14 bg-white border-b border-slate-200 flex items-center justify-between px-4 sm:px-6">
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

        <div className="flex items-center gap-2 sm:gap-3">
          {/* Messages — the user-facing view over the durable message
              system (its own destination, deliberately separate from the
              notifications dropdown). */}
          <Link
            to="/messages"
            aria-label="Messages"
            className={cn(
              'flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors select-none shrink-0',
              pathname.startsWith('/messages')
                ? 'bg-indigo-50 border-indigo-100 text-indigo-700 hover:bg-indigo-100 hover:border-indigo-200'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900',
            )}
          >
            <MessageCircle className="h-3.5 w-3.5 shrink-0" />
            Messages
          </Link>

          {/* Alerts — the canonical operational alert system: grouped,
              server-prepared, flash-free (AlertsMenu owns the panel). */}
          <div ref={alertsDismissRef} className="relative">
            <AlertsMenu open={alertsOpen} onToggle={openAlerts} onClose={closeAlerts} />
          </div>
        </div>
      </header>
    </div>
  )
}
