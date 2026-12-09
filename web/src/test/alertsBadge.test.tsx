// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Alerts badge tests — the positioning correction contract (defect: the
 * count badge was anchored to a small wrapper around the bell icon and
 * partially covered it):
 *
 *   - the badge is a DIRECT child of the Alerts BUTTON (the complete 36px
 *     control is the positioning context — the button carries `relative`);
 *   - the bell icon remains a centered, badge-free sibling (its silhouette
 *     is never the badge's positioning context);
 *   - zero alerts render NO badge;
 *   - the existing count-formatting convention (exact numbers, capped 99+),
 *     severity-dependent colors, accessible label and panel open/close are
 *     preserved;
 *   - the button dimensions stay identical to the Messages control (h-9
 *     w-9 rounded-lg bordered icon button).
 *
 * The rendered corner geometry is validated in the browser; these tests pin
 * the source-level anchoring contract.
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
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))

import AlertsMenu from '@/features/alerts/AlertsMenu'

function summary(count: number, severity: string | null) {
  return { count, unreadCount: count, highestSeverity: severity }
}

function groupsResponse() {
  return { groups: [] }
}

function renderAlerts(_count: number, _severity: string | null = 'warning') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AlertsMenu open={false} onToggle={() => {}} onClose={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function alertsButton(): HTMLElement {
  return screen.getByRole('button', { name: /^Alerts/ }) as HTMLElement
}

beforeEach(() => {
  vi.clearAllMocks()
  apiMock.fetch.mockImplementation(async (path: string) => {
    if (path === '/api/alerts/summary') return summary(0, null)
    return groupsResponse()
  })
})

describe('the badge anchoring (the complete button is the positioning context)', () => {
  it('the count badge is a direct child of the relative button, never wrapped around the bell', async () => {
    apiMock.fetch.mockImplementation(async (path: string) =>
      path === '/api/alerts/summary' ? summary(13, 'warning') : groupsResponse(),
    )
    renderAlerts(13)
    const button = await waitFor(() => alertsButton())
    const badge = await waitFor(() => {
      const el = button.querySelector('span.absolute') as HTMLElement | null
      expect(el).toBeTruthy()
      return el
    })
    // Anchored to the BUTTON (its direct child), not to an icon wrapper.
    expect(badge!.parentElement).toBe(button)
    expect(button.className).toContain('relative')
    // The bell renders as a plain centered sibling — no extra wrapper span.
    const bell = button.querySelector('svg.lucide-bell') as Element | null
    expect(bell).toBeTruthy()
    expect(bell!.parentElement).toBe(button)
    // Corner anchoring classes (upper-right of the button).
    expect(badge!.className).toContain('-top-1')
    expect(badge!.className).toContain('-right-1')
    // The white ring separates the badge from the button border beneath it.
    expect(badge!.className).toContain('border-white')
  })

  it('keeps the button dimensions identical to the Messages control', async () => {
    apiMock.fetch.mockImplementation(async (path: string) =>
      path === '/api/alerts/summary' ? summary(3, 'warning') : groupsResponse(),
    )
    renderAlerts(3)
    const button = await waitFor(() => alertsButton())
    expect(button.className).toContain('h-9')
    expect(button.className).toContain('w-9')
    expect(button.className).toContain('rounded-lg')
    expect(button.className).toContain('border')
  })
})

describe('the count presentation', () => {
  it.each([
    [1, '1'],
    [9, '9'],
    [10, '10'],
    [15, '15'],
  ])('renders the exact count for %i', async (count, label) => {
    apiMock.fetch.mockImplementation(async (path: string) =>
      path === '/api/alerts/summary' ? summary(count, 'warning') : groupsResponse(),
    )
    renderAlerts(count)
    await waitFor(() => expect(screen.getByText(label)).toBeTruthy())
    expect(screen.getByText(label).className).toContain('rounded-full')
  })

  it('caps the display at 99+ above the centrally defined cap', async () => {
    apiMock.fetch.mockImplementation(async (path: string) =>
      path === '/api/alerts/summary' ? summary(250, 'warning') : groupsResponse(),
    )
    renderAlerts(250)
    await waitFor(() => expect(screen.getByText('99+')).toBeTruthy())
    expect(screen.queryByText('250')).toBeNull()
  })

  it('zero alerts render NO badge at all', async () => {
    renderAlerts(0)
    const button = await waitFor(() => alertsButton())
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe('Alerts'))
    expect(button.querySelector('span.absolute')).toBeNull()
  })

  it.each([
    ['critical', 'bg-rose-100', 'text-rose-700'],
    ['warning', 'bg-amber-100', 'text-amber-700'],
  ])('keeps the severity-dependent styling (%s)', async (severity, bg, text) => {
    apiMock.fetch.mockImplementation(async (path: string) =>
      path === '/api/alerts/summary' ? summary(5, severity) : groupsResponse(),
    )
    renderAlerts(5)
    const button = await waitFor(() => alertsButton())
    const badge = await waitFor(() => {
      const el = button.querySelector('span.absolute') as HTMLElement | null
      if (!el) throw new Error('badge not rendered')
      return el
    })
    expect(badge.className).toContain(bg)
    expect(badge.className).toContain(text)
  })
})

describe('the button semantics are unchanged', () => {
  it('the accessible label carries the count; the panel opens and closes through the parent contract', async () => {
    apiMock.fetch.mockImplementation(async (path: string) =>
      path === '/api/alerts/summary' ? summary(7, 'critical') : groupsResponse(),
    )
    let toggles = 0
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AlertsMenu open={false} onToggle={() => (toggles += 1)} onClose={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const button = await waitFor(() => {
      const el = screen.getByRole('button', { name: 'Alerts, 7 active' }) as HTMLElement
      expect(el.getAttribute('aria-expanded')).toBe('false')
      return el
    })
    fireEvent.click(button)
    expect(toggles).toBe(1)
    // The open panel renders through the same parent-owned state.
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AlertsMenu open onToggle={() => {}} onClose={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(screen.getByText('All clear')).toBeTruthy())
  })
})
