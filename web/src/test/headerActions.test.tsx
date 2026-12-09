// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The global application header contract (§ the header redesign):
 *
 *   - the three relocated business actions (New Sale primary, New Purchase
 *     and Add Stock outlined) with their existing destinations;
 *   - the narrow-width "New ▾" consolidation over the SAME action
 *     definitions (a viewport media query selects the presentation);
 *   - the Dashboard renders NO duplicate action buttons;
 *   - Messages and Alerts are icon-only with tooltips and preserved
 *     accessible names; the alert badge semantics are unchanged;
 *   - the historical `?fy=` context disables the actions; the backend
 *     remains the final enforcement boundary (no frontend fetch of
 *     dashboard metrics to decide availability);
 *   - repeated clicks on the already-active editor/message control create
 *     no duplicate history entries;
 *   - no Dashboard financial queries are issued by the header.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MessagesControl } from '@/components/OperationalActions'
import Header from '@/components/Header'

const fetchMock = vi.hoisted(() => vi.fn())

vi.mock('@/platform/api/client', () => ({
  apiFetch: (url: string) => fetchMock(url),
}))

// The alerts data layer (the badge summary only).
vi.mock('@/features/alerts/useAlerts', () => ({
  useAlertsSummary: () => ({ count: 9, unreadCount: 3, highestSeverity: 'critical', isLoading: false, isError: false }),
  useAlertsGroups: () => ({ groups: [], isLoading: false, isError: false, isRefreshing: false, refetch: vi.fn() }),
  useAlertGroupItems: () => ({
    items: [], isLoading: false, isError: false, hasNextPage: false,
    isFetchingNextPage: false, fetchNextPage: vi.fn(),
  }),
  useAcknowledgeAlert: () => ({ mutate: vi.fn(), isPending: false }),
  useDismissAlert: () => ({ mutate: vi.fn(), isPending: false }),
  useMarkGroupRead: () => ({ mutate: vi.fn(), isPending: false }),
  alertBadgeLabel: (n: number) => (n > 99 ? '99+' : String(n)),
  ALERT_ITEMS_PAGE_SIZE: 20,
}))

// The media query hook is overridable per test (viewport presentation).
const mediaQueryMock = vi.hoisted(() => vi.fn((_query: string) => true))
vi.mock('@/components/ui/use-media-query', () => ({
  useMediaQuery: (query: string) => mediaQueryMock(query),
}))

/**
 * A location echo mounted inside the router: records the live pathname and
 * counts renders — a re-render happens for every location change, so a
 * NO-OP guarded navigation (the active-route duplicate-entry guard) leaves
 * both the pathname and the render count untouched.
 */
let currentPath = ''
let echoRenders = 0
function PathEcho() {
  const { pathname } = useLocation()
  currentPath = pathname
  echoRenders += 1
  return null
}

function renderTree(initialEntry = '/home') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <PathEcho />
        <Header />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return utils
}

beforeEach(() => {
  fetchMock.mockClear()
  fetchMock.mockImplementation(() => Promise.resolve({}))
  mediaQueryMock.mockReturnValue(true)
  currentPath = ''
  echoRenders = 0
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('OperationalActions — the three business actions', () => {
  it('wide viewport: renders the three labeled actions with the existing destinations', () => {
    renderTree()
    expect(screen.getByRole('button', { name: /New Sale/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /New Purchase/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Add Stock/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /New Sale/ }))
    expect(currentPath).toBe('/sales/new')
    fireEvent.click(screen.getByRole('button', { name: /New Purchase/ }))
    expect(currentPath).toBe('/purchases/new')
    fireEvent.click(screen.getByRole('button', { name: /Add Stock/ }))
    expect(currentPath).toBe('/inventory')
  })

  it('narrow viewport: the consolidated New menu carries the same three actions', async () => {
    mediaQueryMock.mockReturnValue(false)
    renderTree()
    const trigger = screen.getByRole('button', { name: 'Create new records' })
    expect(trigger).toBeTruthy()
    // The three labeled buttons do not render in the narrow presentation.
    expect(screen.queryByRole('button', { name: /New Sale/ })).toBeNull()
    fireEvent.click(trigger)
    await waitFor(() => expect(screen.getByRole('menu')).toBeTruthy())
    // The same action list, in order.
    expect(screen.getByRole('menuitem', { name: 'New Sale' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'New Purchase' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Add Stock' })).toBeTruthy()
  })

  it('the narrow menu navigates and closes on selection', async () => {
    mediaQueryMock.mockReturnValue(false)
    renderTree()
    fireEvent.click(screen.getByRole('button', { name: 'Create new records' }))
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'New Sale' })).toBeTruthy())
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Sale' }))
    await waitFor(() => expect(currentPath).toBe('/sales/new'))
    // Selecting an action closed the menu.
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it('the historical ?fy= context disables the actions (no mutation entry points in read-only browse)', () => {
    renderTree('/home?fy=fy-0')
    for (const name of [/New Sale/, /New Purchase/, /Add Stock/]) {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement
      expect(button.disabled).toBe(true)
    }
    // The header issued NO dashboard-metric fetch to decide this — the
    // gate is the URL-derived historical context alone.
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('repeated clicks on the already-active editor perform no navigation (no duplicate history, no form reset)', async () => {
    renderTree('/sales/new')
    await waitFor(() => expect(currentPath).toBe('/sales/new'))
    const rendersBefore = echoRenders
    fireEvent.click(screen.getByRole('button', { name: /New Sale/ }))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    // No navigation occurred AT ALL — no duplicate history entry, and the
    // mounted editor's state cannot have been reset by a remount.
    expect(echoRenders).toBe(rendersBefore)
    expect(currentPath).toBe('/sales/new')
  })

  it('the header renders no Dashboard financial queries of its own', () => {
    renderTree()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('MessagesControl — the icon-only control', () => {
  it('renders icon-only with the preserved accessible name', () => {
    const queryClient = new QueryClient()
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/home']}>
          <MessagesControl />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const button = screen.getByRole('button', { name: 'Messages' })
    expect(button).toBeTruthy()
    // Icon-only: no visible "Messages" text label node.
    expect(button.textContent).toBe('')
  })

  it('navigates to /messages; repeated clicks on the active control add no duplicate history entries', async () => {
    const queryClient = new QueryClient()
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/home']}>
          <PathEcho />
          <MessagesControl />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Messages' }))
    await waitFor(() => expect(currentPath).toBe('/messages'))
    const rendersBefore = echoRenders
    fireEvent.click(screen.getByRole('button', { name: 'Messages' }))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(echoRenders).toBe(rendersBefore)
    expect(currentPath).toBe('/messages')
  })
})

describe('Header — composition', () => {
  it('renders the branding, the three actions, the separator, and the icon-only Messages + Alerts controls', () => {
    const { container } = renderTree()
    expect(screen.getByAltText('FUSION ONE Logo')).toBeTruthy()
    expect(screen.getByText('FUSION ONE')).toBeTruthy()
    // The separator between the operational and communication controls.
    expect(container.querySelector('.h-5.w-px.bg-slate-200')).toBeTruthy()
    // Alerts remains the canonical menu with its badge semantics intact.
    expect(screen.getByRole('button', { name: 'Alerts, 9 active' })).toBeTruthy()
    expect(screen.getByText('9')).toBeTruthy()
  })
})
