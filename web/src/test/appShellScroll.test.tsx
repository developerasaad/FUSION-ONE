// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * AppShell — the ONE scroll-ownership contract (route reset, no re-render
 * reset, dialog-open stability).
 *
 * The shell's `<main>` is the single normal-page scroll owner. Two hooks
 * govern it:
 *   - `useMainScrollReset` zeroes `main.scrollTop` on every PUSH navigation
 *     (a genuinely new page), but NOT on POP (back/forward) and NOT on a
 *     same-pathname re-render (a query/filter/dialog change).
 *   - `useMainScrollRestoration` remembers each page's offset and restores
 *     it on POP.
 *
 * These tests exercise the reset half in isolation. The real Modal portals
 * to body, so a true "dialog open" test is brittle in jsdom — instead we
 * simulate the same-shaped child re-render (a state toggle that doesn't
 * change the URL) and assert the scroll position is preserved, which is
 * the exact behavior that prevents dialogs from jumping the page.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

// ── Module mocks: keep AppShell in isolation (no pdfjs worker, no real
//    providers that need a QueryClient, no network-fetched hooks) ─────────

vi.mock('@/components/invoice/InvoicePdfViewer', () => ({
  // Avoid pulling the real pdf.js worker into the test bundle.
  warmInvoicePdfViewer: vi.fn(),
}))

vi.mock('@/features/financial-year/useHistoricalFY', async (importOriginal) => ({
  // Keep the real pure helpers (isFYScopedPath / withHistoricalFY);
  // only the Router-context hook is stubbed (normal operation: no ?fy=).
  ...(await importOriginal<typeof import('@/features/financial-year/useHistoricalFY')>()),
  useHistoricalFY: () => ({
    fy: null,
    isHistorical: false,
    enterHistorical: vi.fn(),
    returnToCurrent: vi.fn(),
  }),
}))

vi.mock('@/features/financial-year/api', () => ({
  // The historical-mode banner is the only FY-list consumer in the shell;
  // in normal mode it fetches nothing visible — stub the query hook so the
  // shell renders without a QueryClient (the banner returns null pre-history).
  useFinancialYears: () => ({ data: [], isLoading: false }),
  fyLabel: (startDate: string, _endDate: string) => {
    const sY = new Date(startDate).getUTCFullYear()
    return `FY ${sY}\u2013${sY + 1}`
  },
}))

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => ({
    user: null,
    appUser: null,
    signOut: vi.fn(),
    isOwner: false,
  }),
}))

vi.mock('@/features/settings/api', () => ({
  useStore: () => ({ data: null }),
}))

vi.mock('@/features/alerts/useAlerts', () => ({
  useAlertsSummary: () => ({ count: 0, unreadCount: 0, highestSeverity: null, isLoading: false, isError: false }),
  useAlertsGroups: () => ({
    groups: [],
    isLoading: false,
    isError: false,
    isRefreshing: false,
    refetch: vi.fn(),
  }),
  alertBadgeLabel: vi.fn(),
}))

import AppShell from '@/components/AppShell'

// ── Test pages ─────────────────────────────────────────────────────────────

/** A tall page so the `<main>` scroller is meaningfully scrollable. The
 *  "Go to" button drives a PUSH navigation between the two routes; the
 *  "Bump" button forces a child re-render WITHOUT changing the URL. */
const TALL_HEIGHT = 2000

function PageA() {
  const navigate = useNavigate()
  return (
    <div>
      <h1>Page A</h1>
      <button onClick={() => navigate('/test-page-b')}>Go to Page B</button>
      <div style={{ height: TALL_HEIGHT }} data-testid="tall-a" />
    </div>
  )
}

function PageB() {
  const navigate = useNavigate()
  return (
    <div>
      <h1>Page B</h1>
      <button onClick={() => navigate('/test-page-a')}>Go to Page A</button>
      <div style={{ height: TALL_HEIGHT }} data-testid="tall-b" />
    </div>
  )
}

/** A page that re-renders itself on demand (the proxy for a dialog open
 *  toggle) without touching the URL. */
function PageWithCounter() {
  const [count, setCount] = useState(0)
  return (
    <div>
      <h1>Counter Page</h1>
      <button onClick={() => setCount((c) => c + 1)}>Bump</button>
      <span data-testid="count">{count}</span>
      <div style={{ height: TALL_HEIGHT }} data-testid="tall-counter" />
    </div>
  )
}

/** The AppShell as a layout route (the real wiring): AppShell stays mounted
 *  across navigations; only the Outlet content swaps. */
function renderShell(initialPath: string, routes: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route element={<AppShell />}>{routes}</Route>
      </Routes>
    </MemoryRouter>,
  )
}

/** Locate the shell's `<main>` scroller (the one normal-page scroll owner). */
function getMain(): HTMLElement {
  const main = document.querySelector('main')
  if (!main) throw new Error('AppShell did not render a <main> element')
  return main as HTMLElement
}

/** Force a non-zero `scrollTop` onto a jsdom element. jsdom does not perform
 *  layout, so a plain `el.scrollTop = N` assignment does not stick — we
 *  install a writable data property so the hook's `main.scrollTop = 0` can
 *  actually overwrite it. */
function forceScroll(el: HTMLElement, value: number) {
  Object.defineProperty(el, 'scrollTop', {
    value,
    writable: true,
    configurable: true,
  })
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe('AppShell — route-navigation scroll reset', () => {
  it('zeroes <main>.scrollTop on a PUSH navigation (Sales→Purchases-style bug)', () => {
    renderShell(
      '/test-page-a',
      <>
        <Route path="/test-page-a" element={<PageA />} />
        <Route path="/test-page-b" element={<PageB />} />
      </>,
    )

    // The initial page is mounted and the shell's <main> is the scroller.
    expect(screen.getByText('Page A')).toBeTruthy()
    const main = getMain()

    // Scroll the leaving page down to a non-zero offset.
    forceScroll(main, 700)
    expect(main.scrollTop).toBe(700)

    // PUSH-navigate to the other page (the hook's pathname dep changes).
    fireEvent.click(screen.getByText('Go to Page B'))

    // The new page is mounted…
    expect(screen.getByText('Page B')).toBeTruthy()
    // …and the shell's <main> scroll position was reset to 0 by
    // useMainScrollReset (the fix for the "Purchases inherits 700" bug).
    expect(main.scrollTop).toBe(0)
  })
})

describe('AppShell — re-render scroll preservation', () => {
  it('does NOT reset <main>.scrollTop when only the page re-renders (same pathname)', () => {
    renderShell(
      '/counter',
      <Route path="/counter" element={<PageWithCounter />} />,
    )

    expect(screen.getByText('Counter Page')).toBeTruthy()
    const main = getMain()

    // Scroll down to a non-zero offset.
    forceScroll(main, 500)
    expect(main.scrollTop).toBe(500)

    // A child re-render (the proxy for a query/filter/dialog state change)
    // does not change the URL — the hook's pathname dep is unchanged, so
    // useMainScrollReset never fires.
    fireEvent.click(screen.getByText('Bump'))
    expect(screen.getByTestId('count').textContent).toBe('1')

    // The scroll position is preserved (no reset).
    expect(main.scrollTop).toBe(500)

    // A second re-render keeps it stable too.
    fireEvent.click(screen.getByText('Bump'))
    expect(screen.getByTestId('count').textContent).toBe('2')
    expect(main.scrollTop).toBe(500)
  })

  it('does NOT move <main>.scrollTop when a child re-renders (dialog-open proxy)', () => {
    // The real Modal portals to body, which is brittle in jsdom; this test
    // asserts the same-shaped invariant the dialog-open path depends on:
    // a child re-render (no URL change) leaves the page scroll untouched.
    renderShell(
      '/counter',
      <Route path="/counter" element={<PageWithCounter />} />,
    )

    const main = getMain()
    forceScroll(main, 320)
    expect(main.scrollTop).toBe(320)

    // Simulate "dialog opens" — child state changes, page re-renders, the
    // URL does not. The shell's scroll reset hook must not fire.
    act(() => {
      fireEvent.click(screen.getByText('Bump'))
    })
    expect(main.scrollTop).toBe(320)

    // Simulate "dialog closes" — same shape, opposite direction.
    act(() => {
      fireEvent.click(screen.getByText('Bump'))
    })
    expect(main.scrollTop).toBe(320)
  })
})
