// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Historical FY context preservation across navigation — the DASH-09 and
 * FY-01 regressions:
 *
 *   - The FY-scoped route prefixes must cover the dashboard's ACTUAL route
 *     (/home), so the historical banner renders on the dashboard and the
 *     sidebar's fy-scoped navigation keeps its context there.
 *   - The Analytics workspace's period navigation must carry an in-flight
 *     `?fy=` forward (replacing the search string would silently revert
 *     the workspace to the open year).
 */
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router'
import { isFYScopedPath, withHistoricalFY, FY_SCOPED_PREFIXES } from '@/features/financial-year/useHistoricalFY'
import AnalyticsLayout from '@/pages/analytics/AnalyticsLayout'
import { ToastProvider } from '@/components/ui/Toast'

describe('FY-scoped routes — the dashboard route is /home (DASH-09)', () => {
  it('marks the dashboard route as FY-scoped', () => {
    expect(isFYScopedPath('/home')).toBe(true)
  })

  it('does not resurrect the dead /dashboard route prefix', () => {
    expect(FY_SCOPED_PREFIXES).not.toContain('/dashboard')
    expect(isFYScopedPath('/dashboard')).toBe(false)
  })

  it('preserves fy on the other FY-scoped surfaces', () => {
    expect(isFYScopedPath('/sales')).toBe(true)
    expect(isFYScopedPath('/purchases/PUR-1')).toBe(true)
    expect(isFYScopedPath('/analytics')).toBe(true)
    expect(isFYScopedPath('/settings')).toBe(false)
  })

  it('carries fy through withHistoricalFY', () => {
    expect(withHistoricalFY('/home', 'fy-0')).toBe('/home?fy=fy-0')
    expect(withHistoricalFY('/sales?tab=all', 'fy-0')).toBe('/sales?tab=all&fy=fy-0')
  })
})

describe('Analytics period navigation — FY context preserved (FY-01)', () => {
  it('changing the period preset keeps the historical fy in the URL', () => {
    let currentSearch = ''
    const Probe = () => {
      const location = useLocation()
      currentSearch = location.search
      return <div>tab stub</div>
    }

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/analytics?fy=fy-0&period=fy']}>
          <Routes>
            <Route path="/analytics" element={<AnalyticsLayout />}>
              <Route index element={<Probe />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ToastProvider>,
    )

    // The historical FY flag is in flight; switch the period preset.
    fireEvent.click(screen.getByRole('tab', { name: /This Month/ }))
    // The replaced search string must still carry the fy flag — the
    // workspace must not silently revert to the open year.
    expect(currentSearch).toContain('fy=fy-0')
    expect(currentSearch).toContain('period=month')
  })
})
