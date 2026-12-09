// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * HistoricalFYBanner — the persistent, clear historical-mode indicator.
 *
 * Architecture (mandate §7/§8): when the user deliberately browses a closed
 * financial year, the application shows a clear persistent state:
 *
 *   Viewing FY 2025–26 · Read only · Return to current FY
 *
 * The banner is the ONLY surface that fetches the FY LIST during normal use
 * (it resolves the closed year's label), and it does so ONLY while historical
 * mode is active. It is pure PRESENTATION — never a data-fetching prerequisite
 * for any page. The banner renders inside the AppShell header area so it stays
 * visible across FY-scoped navigation; it does NOT appear on non-FY surfaces
 * (Messages, Alerts, Settings, Profile, Users, global Inventory).
 *
 * The backend re-validates `fy` on every request, so a closed year remains
 * read-only regardless of the URL flag.
 */
import { useHistoricalFY, isFYScopedPath } from '@/features/financial-year/useHistoricalFY'
import { useFinancialYears, fyLabel } from '@/features/financial-year/api'
import { useLocation } from 'react-router'
import { ArrowLeft, Lock } from 'lucide-react'

export function HistoricalFYBanner() {
  const { fy, isHistorical, returnToCurrent } = useHistoricalFY()
  const { pathname } = useLocation()
  // The FY list loads ONLY while historical mode is active (it resolves the
  // closed year's label) — never as part of normal application startup.
  const yearsQuery = useFinancialYears(isHistorical)

  // Only render on FY-scoped paths, and only when historical mode is active.
  if (!isHistorical || !isFYScopedPath(pathname)) return null

  const year = yearsQuery.data?.find((y) => y.id === fy)
  const label = year ? fyLabel(year.start_date, year.end_date) : 'Selected FY'

  return (
    <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2 flex items-center gap-2 text-amber-800 text-xs w-full">
      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="font-semibold">Viewing {label}</span>
      <span className="text-amber-400" aria-hidden="true">·</span>
      <span>Read only</span>
      <span className="text-amber-400" aria-hidden="true">·</span>
      <button
        type="button"
        onClick={returnToCurrent}
        className="inline-flex items-center gap-1 font-semibold text-amber-900 hover:text-amber-950 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
      >
        <ArrowLeft className="h-3 w-3" aria-hidden="true" />
        Return to current FY
      </button>
    </div>
  )
}

export default HistoricalFYBanner
