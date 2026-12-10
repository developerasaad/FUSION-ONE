// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MessagingPage — the contextual Back navigation contract (§ the messaging
 * back integration): the standard PageHeader pattern with the plain "Back"
 * label (Messaging is reachable from many destinations — never "Back to
 * Dashboard"), browser-history back returning to the actual origin, and
 * the /home fallback on direct entry.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import MessagingPage from '@/pages/messages/MessagingPage'

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => ({ isOwner: true, user: { email: 'owner@example.test' }, appUser: null, signOut: vi.fn() }),
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}))

vi.mock('@/features/messaging/queries', () => ({
  useMessagingOverview: () => ({
    data: { jobs: { sentToday: 3, pending: 1, failed: 0, awaitingDelivery: 1 }, meta: { configured: true, lastSuccessfulSendAt: null } },
    isLoading: false,
    isError: false,
  }),
  useSyncIntegration: () => ({ mutate: vi.fn(), isPending: false }),
  useMessageJobs: () => ({
    data: { pages: [{ jobs: [] }] },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useMessageJob: () => ({ data: null, isPending: false }),
  useRetryMessageJob: () => ({ mutate: vi.fn(), isPending: false }),
  useCancelMessageJob: () => ({ mutate: vi.fn(), isPending: false }),
}))

/** An origin page whose mount is recorded — proves Back returns to it. */
let salesPageMounts = 0
function SalesPage() {
  salesPageMounts += 1
  return <p>Sales list</p>
}

/** A tiny location echo — proves the live route after Back. */
function RouteEcho({ onRoute }: { onRoute: (p: string) => void }) {
  const { pathname, search } = useLocation()
  onRoute(pathname + search)
  return null
}

function renderApp(initialEntries: string[]) {
  const routes: string[] = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <RouteEcho onRoute={(p) => routes.push(p)} />
        <Routes>
          <Route path="/home" element={<p>Dashboard</p>} />
          <Route path="/sales" element={<SalesPage />} />
          <Route path="/messages" element={<MessagingPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { routes }
}

beforeEach(() => {
  salesPageMounts = 0
})

/**
 * useAppBack reads the BROWSER history entry's idx (window.history.state)
 * to decide whether real in-app history exists — the router's memory
 * history does not touch window.history, so tests that simulate the
 * in-app-navigation case seed it explicitly (the direct-entry case resets
 * it to the stateless initial entry).
 */
function seedInAppHistory() {
  window.history.pushState({ idx: 1 }, '', '/')
}

function resetDirectEntry() {
  window.history.replaceState(null, '', '/')
}

describe('MessagingPage — the contextual Back button', () => {
  it('renders the standard PageHeader with the plain Back label and the subtitle', async () => {
    renderApp(['/messages'])
    expect(screen.getByRole('heading', { level: 1, name: 'Messaging' })).toBeTruthy()
    expect(screen.getByText('WhatsApp messaging — delivery activity and history')).toBeTruthy()
    // The Back button — labeled "Back", never "Back to Dashboard".
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back to Dashboard' })).toBeNull()
  })

  it('Back from Messaging returns to the previous page (Dashboard origin)', async () => {
    const { routes } = renderApp(['/home', '/messages'])
    await screen.findByText('Messaging')
    seedInAppHistory()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(routes[routes.length - 1]).toBe('/home'))
  })

  it('Back preserves the origin page and its query parameters (Sales with filters)', async () => {
    const { routes } = renderApp(['/sales?q=status', '/messages'])
    await screen.findByText('Messaging')
    const mountsBeforeBack = salesPageMounts
    seedInAppHistory()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(routes[routes.length - 1]).toBe('/sales?q=status'))
    // The origin PAGE actually remounts (the mount recorder's proof — Back
    // returns to the real surface, not a bare URL change).
    await waitFor(() => expect(salesPageMounts).toBeGreaterThan(mountsBeforeBack))
  })

  it('Back returns to a previous page in the history stack (historical FY origin)', async () => {
    // The historical FY context (?fy=) on the origin route — Back preserves
    // the exact previous location including its query parameters.
    const { routes } = renderApp(['/home?fy=fy-0', '/messages'])
    await screen.findByText('Messaging')
    seedInAppHistory()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(routes[routes.length - 1]).toBe('/home?fy=fy-0'))
  })

  it('direct entry falls back to the Dashboard route /home (never /dashboard)', async () => {
    resetDirectEntry()
    const { routes } = renderApp(['/messages'])
    await screen.findByText('Messaging')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(routes[routes.length - 1]).toBe('/home'))
    expect(routes).not.toContain('/dashboard')
  })
})
