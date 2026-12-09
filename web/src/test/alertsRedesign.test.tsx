// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Alerts redesign tests — the frontend contract of the new system:
 *
 *   - the shell loads ONLY the summary (the badge count + highest
 *     severity) — never alert rows — before the panel opens;
 *   - opening Alerts fetches the GROUPS (the server-prepared overview);
 *   - the badge caps at 99+;
 *   - opening a group fetches its FIRST cursor-paginated items page;
 *   - scrolling near the end fetches the NEXT page;
 *   - group mark-read and dismiss target ONLY the alerts API.
 *
 * These run against the REAL hooks (only the HTTP layer is mocked).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('@/platform/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/api/client')>()),
  apiFetch: apiMock.fetch,
}))

vi.mock('@/components/ui/Toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/Toast')>()),
  // The Toast provider is env-less in jsdom; stub the hook surface the
  // menu's mutation callbacks consume.
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))

import Header from '@/components/Header'
import { ALERT_ITEMS_PAGE_SIZE } from '@/features/alerts/useAlerts'
import type { Alert, AlertGroup } from '@/features/alerts/types'

const GROUP_TITLES: Record<string, string> = {
  'overdue-payables': 'Overdue payables',
  'old-proformas': 'Unconverted quotations',
}

function group(key: string, count: number, severity: AlertGroup['highestSeverity']): AlertGroup {
  return { key, title: GROUP_TITLES[key] ?? key, count, unreadCount: count, highestSeverity: severity }
}

function alertItem(id: string, severity: Alert['severity'], title: string): Alert {
  return {
    id,
    type: 'overdue_payable',
    domain: 'purchases',
    groupKey: 'overdue-payables',
    severity,
    title,
    message: `${title} message`,
    status: 'open',
    occurrence: 1,
    openedAt: '2026-11-08T09:00:00Z',
    read: false,
    acknowledged: false,
    dismissed: false,
    action: { type: 'purchase', id: 'p1', label: 'View bill' },
  }
}

function summaryResponse(count: number, unread: number, highestSeverity: string | null) {
  return { count, unreadCount: unread, highestSeverity }
}

function groupsResponse(groups: AlertGroup[]) {
  return { groups }
}

function itemsResponse(items: Alert[], nextCursor: string | null) {
  return { items, nextCursor }
}

function renderShell() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Header />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function requestedPaths(): string[] {
  return apiMock.fetch.mock.calls.map(([path]) => path as string)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('the alerts shell summary (badge only at startup)', () => {
  it('the shell requests ONLY the summary — never alert rows or groups — before the panel opens', async () => {
    apiMock.fetch.mockResolvedValue(summaryResponse(9, 9, 'critical'))
    renderShell()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Alerts, 9 active' })).toBeTruthy()
    })
    expect(requestedPaths()).toEqual(['/api/alerts/summary'])
    const bell = screen.getByRole('button', { name: 'Alerts, 9 active' })
    expect(bell.querySelector('.bg-rose-100')).toBeTruthy()
  })

  it('the badge caps at 99+ above the centrally defined cap', async () => {
    apiMock.fetch.mockResolvedValue(summaryResponse(150, 150, 'warning'))
    renderShell()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Alerts, 150 active' })).toBeTruthy()
    })
    expect(screen.getByText('99+')).toBeTruthy()
    expect(screen.queryByText('150')).toBeNull()
  })

  it('zero alerts render no badge', async () => {
    apiMock.fetch.mockResolvedValue(summaryResponse(0, 0, null))
    renderShell()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Alerts' })).toBeTruthy()
    })
    expect(requestedPaths()).toEqual(['/api/alerts/summary'])
  })
})

describe('the Alerts panel (lazy groups + flash-free contract)', () => {
  it('opening the panel fetches the GROUPS overview once — and renders them (no notices terminology)', async () => {
    apiMock.fetch.mockImplementation(async (path: string) => {
      if (path === '/api/alerts/summary') return summaryResponse(5, 5, 'critical')
      if (path === '/api/alerts/groups')
        return groupsResponse([group('overdue-payables', 3, 'critical'), group('old-proformas', 2, 'warning')])
      return groupsResponse([])
    })
    renderShell()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Alerts, 5 active' })).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Alerts, 5 active' }))

    await waitFor(() => expect(screen.getByText('Overdue payables')).toBeTruthy())
    expect(screen.getByText('Unconverted quotations')).toBeTruthy()
    const groupCalls = requestedPaths().filter((p) => p === '/api/alerts/groups')
    expect(groupCalls).toEqual(['/api/alerts/groups'])
    // No item pages were fetched for the overview.
    expect(requestedPaths().some((p) => p.includes('/items'))).toBe(false)
  })

  it('the cold-load skeleton is structural (no "Loading notices" text anywhere)', async () => {
    let resolveGroups: (value: unknown) => void = () => {}
    apiMock.fetch.mockImplementation(async (path: string) => {
      if (path === '/api/alerts/summary') return summaryResponse(2, 2, 'warning')
      if (path === '/api/alerts/groups')
        return new Promise((resolve) => {
          resolveGroups = resolve
        })
      return groupsResponse([])
    })
    renderShell()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Alerts, 2 active' })).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Alerts, 2 active' }))
    // While the groups load: no legacy loading TEXT (the skeleton is
    // structural), and the panel header is already there. The trigger is
    // now ICON-ONLY (its accessible name carries the "Alerts" semantics;
    // the visible word lives in the panel header alone).
    expect(screen.queryByText(/Loading notices/i)).toBeNull()
    expect(screen.getAllByText('Alerts').length).toBeGreaterThanOrEqual(1)
    resolveGroups(groupsResponse([group('old-proformas', 1, 'warning')]))
    await waitFor(() => expect(screen.getByText('Unconverted quotations')).toBeTruthy())
  })

  it('opening a group fetches its FIRST items page; Back returns to the overview without refetching groups', async () => {
    apiMock.fetch.mockImplementation(async (path: string) => {
      if (path === '/api/alerts/summary') return summaryResponse(3, 3, 'critical')
      if (path === '/api/alerts/groups')
        return groupsResponse([group('overdue-payables', 3, 'critical')])
      if (path.includes('/api/alerts/groups/overdue-payables/items'))
        return itemsResponse([alertItem('a1', 'critical', 'A'), alertItem('a2', 'warning', 'B')], null)
      return groupsResponse([])
    })
    renderShell()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Alerts, 3 active' })).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Alerts, 3 active' }))
    await waitFor(() => expect(screen.getByText('Overdue payables')).toBeTruthy())

    // Open the group.
    fireEvent.click(screen.getByText('Overdue payables'))
    await waitFor(() => expect(screen.getByText('A message')).toBeTruthy())
    expect(requestedPaths().filter((p) => p.includes('/items'))).toEqual([
      `/api/alerts/groups/overdue-payables/items?limit=${ALERT_ITEMS_PAGE_SIZE}`,
    ])

    // Back: returns to the cached overview instantly (no groups refetch
    // beyond the staleTime — the cached data is served).
    fireEvent.click(screen.getByRole('button', { name: 'Back to alerts' }))
    await waitFor(() => expect(screen.getByText('Overdue payables')).toBeTruthy())
    const groupCalls = requestedPaths().filter((p) => p === '/api/alerts/groups')
    expect(groupCalls).toEqual(['/api/alerts/groups'])
  })

  it('scrolling near the end of a group fetches the NEXT cursor page', async () => {
    apiMock.fetch.mockImplementation(async (path: string) => {
      if (path === '/api/alerts/summary') return summaryResponse(2, 2, 'warning')
      if (path === '/api/alerts/groups') return groupsResponse([group('old-proformas', 2, 'warning')])
      if (path.includes('cursor=next-page-cursor')) {
        return itemsResponse([alertItem('y1', 'warning', 'Y')], null)
      }
      if (path.includes('/items')) return itemsResponse([alertItem('a1', 'warning', 'A')], 'next-page-cursor')
      return groupsResponse([])
    })
    renderShell()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Alerts, 2 active' })).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Alerts, 2 active' }))
    await waitFor(() => expect(screen.getByText('Unconverted quotations')).toBeTruthy())
    fireEvent.click(screen.getByText('Unconverted quotations'))
    await waitFor(() => expect(screen.getByText('A message')).toBeTruthy())

    const scroller = document.querySelector('.overflow-y-auto') as Element
    expect(scroller).toBeTruthy()
    Object.defineProperty(scroller, 'scrollHeight', { value: 600, configurable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 500, configurable: true })
    Object.defineProperty(scroller, 'scrollTop', { value: 100, configurable: true })
    fireEvent.scroll(scroller)

    await waitFor(() => expect(screen.getByText('Y message')).toBeTruthy())
    const itemCalls = requestedPaths().filter((p) => p.includes('/items'))
    expect(itemCalls).toEqual([
      `/api/alerts/groups/old-proformas/items?limit=${ALERT_ITEMS_PAGE_SIZE}`,
      `/api/alerts/groups/old-proformas/items?limit=${ALERT_ITEMS_PAGE_SIZE}&cursor=next-page-cursor`,
    ])
  })

  it('group mark-read and dismiss call ONLY the alerts API', async () => {
    apiMock.fetch.mockImplementation(async (path: string) => {
      if (path === '/api/alerts/summary') return summaryResponse(2, 2, 'warning')
      if (path === '/api/alerts/groups') return groupsResponse([group('old-proformas', 2, 'warning')])
      if (path.includes('/items'))
        return itemsResponse([alertItem('a1', 'warning', 'A')], null)
      return groupsResponse([])
    })
    renderShell()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Alerts, 2 active' })).toBeTruthy(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Alerts, 2 active' }))
    await waitFor(() => expect(screen.getByText('Unconverted quotations')).toBeTruthy())
    fireEvent.click(screen.getByText('Unconverted quotations'))
    await waitFor(() => expect(screen.getByText('A message')).toBeTruthy())

    // Mark all read (server-side group action).
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }))
    await waitFor(() =>
      expect(requestedPaths()).toContain('/api/alerts/groups/old-proformas/read'),
    )

    // Dismiss the individual item.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss for me' }))
    await waitFor(() => expect(requestedPaths()).toContain('/api/alerts/a1/dismiss'))

    // Nothing outside /api/alerts was ever requested.
    expect(requestedPaths().every((p) => p.startsWith('/api/alerts'))).toBe(true)
  })
})
