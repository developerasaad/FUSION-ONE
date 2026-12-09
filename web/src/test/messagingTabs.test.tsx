// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MessagingPage — the tabless operational design contract:
 *
 *   - the Messaging page has NO tab navigation (no Overview / Automation /
 *     Payment details / History tabs) — it is one continuous page;
 *   - Automation and Payment details are ABSENT from the Messaging page
 *     (they moved to /settings);
 *   - the page renders Overview metrics, Delivery health, and Message
 *     history together in one vertical flow;
 *   - the "Show failed messages" attention action (when messages need
 *     attention) seeds the history's status filter to "Failed".
 *
 * Data: the ONE overview read (GET /api/message/overview) drives the
 * metrics + the delivery-health card; the history uses its own keyset-
 * paginated read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import MessagingPage from '@/pages/messages/MessagingPage'

// ── Mocks ──────────────────────────────────────────────────────────────────

const sessionMock = vi.hoisted(() => ({ isOwner: true }))
const overviewMock = vi.hoisted(() => ({ data: null as unknown, isLoading: false }))
const syncMutateMock = vi.hoisted(() => vi.fn())
const toastMock = vi.hoisted(() => ({
  toast: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => sessionMock,
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => toastMock,
}))

vi.mock('@/features/messaging/queries', () => ({
  useMessagingOverview: () => overviewMock,
  useSyncIntegration: () => ({ mutate: syncMutateMock, isPending: false }),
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

// The HistorySection is the real component — no mock (we assert it renders
// in the page flow). Its query hook is mocked above.

function renderPage(initialEntry = '/messages') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <MessagingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const HEALTHY_OVERVIEW = {
  meta: {
    configured: true,
    missingConfiguration: [],
    capabilities: { send: true, webhook: true },
    wabaId: '1023456789',
    phoneNumberId: 'PNID123',
    displayPhone: '+91 98765 43210',
    isOnBizApp: false,
    platformType: 'cloud_api',
    accountStatus: 'CONNECTED',
    lastWebhookAt: '2099-01-01T10:00:00Z',
    lastSuccessfulSendAt: '2099-01-01T11:00:00Z',
    lastHealthCheckAt: '2099-01-01T12:00:00Z',
  },
  jobs: {
    pending: 0, processing: 0, awaitingDelivery: 0, succeeded: 4, failed: 0,
    ambiguous: 0, oldestPendingAgeSeconds: 0, sentToday: 2,
  },
}

const ATTENTION_OVERVIEW = {
  ...HEALTHY_OVERVIEW,
  jobs: { ...HEALTHY_OVERVIEW.jobs, failed: 3 },
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionMock.isOwner = true
  overviewMock.data = HEALTHY_OVERVIEW
  overviewMock.isLoading = false
})

// ─── MessagingPage — no tabs ─────────────────────────────────────────────────

describe('MessagingPage — tabless operational design', () => {
  it('renders NO tab navigation (no Overview/Automation/Payment details/History tabs)', () => {
    renderPage()
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.queryByText('Automation')).toBeNull()
    expect(screen.queryByText('Payment details')).toBeNull()
  })

  it('renders Overview, Delivery health, and Message history together in one page', () => {
    renderPage()
    // The three section headings all render at once (no tab switching).
    // Each is an <h2> (SectionHeading renders one); use role+name for
    // exactness (the HistorySection also has an "Message history" heading
    // — both render, proving the sections coexist).
    const headings = screen.getAllByRole('heading', { level: 2 })
    const headingTexts = headings.map((h) => h.textContent)
    expect(headingTexts).toContain('Overview')
    expect(headingTexts.filter((t) => t === 'Delivery health').length).toBeGreaterThanOrEqual(1)
    expect(headingTexts.filter((t) => t === 'Message history').length).toBeGreaterThanOrEqual(1)
  })

  it('the overview metrics render from the ONE overview read (no invented metrics)', () => {
    renderPage()
    // Sent today / Failed today / Awaiting delivery — the four compact
    // tiles, all from the real overview jobs model. ("Pending" and
    // "Awaiting delivery" also match history filter chip labels, so
    // assert the labels that are unique to the overview + the count for
    // the shared ones.)
    expect(screen.getByText('Sent today')).toBeTruthy()
    expect(screen.getByText('Failed today')).toBeTruthy()
    expect(screen.getAllByText('Pending').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Awaiting delivery').length).toBeGreaterThanOrEqual(1)
  })

  it('the delivery-health card stays quiet when healthy (no attention state)', () => {
    renderPage()
    // The "Connected" status badge renders in the delivery-health header.
    expect(screen.getAllByText('Connected').length).toBeGreaterThanOrEqual(1)
    // No attention banner when failed === 0.
    expect(screen.queryByText(/messages need attention/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Show failed messages/ })).toBeNull()
  })

  it('the delivery-health card shows an attention state and the "Show failed messages" action when messages need it', () => {
    overviewMock.data = ATTENTION_OVERVIEW
    renderPage()
    expect(screen.getByText('3 messages need attention')).toBeTruthy()
    const showFailed = screen.getByRole('button', { name: /Show failed messages/ })
    expect(showFailed).toBeTruthy()
    // Clicking it seeds the history's status filter (the Failed chip
    // becomes the active filter).
    fireEvent.click(showFailed)
    expect(screen.getByRole('button', { name: 'Failed' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('the owner sees the Sync action in the delivery-health card; a regular user does not', () => {
    const { unmount } = renderPage()
    expect(screen.getByRole('button', { name: /Sync/ })).toBeTruthy()
    unmount()

    sessionMock.isOwner = false
    renderPage()
    expect(screen.queryByRole('button', { name: /Sync/ })).toBeNull()
  })
})
