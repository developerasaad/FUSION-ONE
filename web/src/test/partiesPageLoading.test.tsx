// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartiesPage — the immediate loading surface under the
 * backend-authoritative data architecture.
 *
 * The smallest component actually waiting for data owns the loading state:
 *
 *   - the page shell (title, real Add Party action, real search toolbar)
 *     renders from frame 1 — never a page-level skeleton swap;
 *   - the rows region waits for the GLOBAL DIRECTORY query only
 *     (usePartiesPage(search) — a party is a global entity, no FY scope,
 *     no FY-discovery gate);
 *   - the directory is server-paginated (cursor keyset): accumulated pages
 *     flatten into the rows, so appended pages never move existing rows;
 *   - the FY-scoped ledger is a SEPARATE surface (the detail page's
 *     summary + the /parties/ledger endpoint) — the directory table no
 *     longer folds inline ledger columns (independent cursors would
 *     misalign on scroll).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import PartiesPage from '@/pages/parties/PartiesPage'

// ── Mocks ────────────────────────────────────────────────────────────────────

/** The global directory query (rows owner) — tweaked per case. The page
 *  flattens query.data.pages into rows (server pagination contract).
 *  `pagesOverride` replaces the default single-page projection when a test
 *  needs to pin multi-page accumulation. */
const partiesMock = vi.hoisted(() => ({
  items: [] as any[],
  isLoading: false,
  pagesOverride: undefined as any,
}))

vi.mock('@/features/financial-year/useHistoricalFY', () => ({
  useHistoricalFY: () => ({ fy: null, isHistorical: false, enterHistorical: vi.fn(), returnToCurrent: vi.fn() }),
  withHistoricalFY: (p: string) => p,
  isFYScopedPath: () => false,
}))
vi.mock('@/features/parties/api', () => ({
  usePartiesPage: () => ({
    data: partiesMock.pagesOverride ?? {
      pages: [{ items: partiesMock.items, page: { next_cursor: null, has_more: false } }],
      pageParams: [''],
    },
    isLoading: partiesMock.isLoading,
    isError: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}))
vi.mock('@/features/invalidate', () => ({ invalidateParties: vi.fn() }))
vi.mock('@/components/parties/PartyFormModal', () => ({ PartyFormModal: () => null }))

const PARTY = { id: 'p-1', name: 'Aditya Singh', number: '9876543210', created_at: '2026-05-01T00:00:00Z' }
const PARTY_2 = { id: 'p-2', name: 'Neha Kulkarni', number: '9123456780', created_at: '2026-05-02T00:00:00Z' }

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><PartiesPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  partiesMock.items = []
  partiesMock.isLoading = false
  partiesMock.pagesOverride = undefined
})

describe('PartiesPage — the immediate loading surface', () => {
  it('renders the real header (title + Add Party) and the real toolbar while the directory is pending', () => {
    partiesMock.isLoading = true
    renderPage()

    // Static UI is real from frame 1 — never a page-level skeleton swap.
    expect(screen.getByText('Parties')).toBeTruthy()
    // The action is a REAL button (never a skeleton bar); the directory is
    // global — no working-year prerequisite gates it.
    const addParty = screen.getByRole('button', { name: /Add Party/i }) as HTMLButtonElement
    expect(addParty).toBeTruthy()
    expect(addParty.disabled).toBe(false)
    // The REAL search input renders while loading (not a placeholder bar).
    expect(screen.getByPlaceholderText('Search by name or number…')).toBeTruthy()
    // Only the rows region waits: geometry-matched skeleton rows.
    expect(document.querySelectorAll('tbody tr').length).toBeGreaterThan(0)
    expect(screen.queryByText('Aditya Singh')).toBeNull()
  })

  it('renders the directory rows with no per-row ledger dependency (no skeleton cells once rows land)', () => {
    // The directory is global; the FY-scoped ledger lives on the detail
    // page — the directory table has no inline ledger columns to wait for.
    partiesMock.items = [PARTY]
    renderPage()

    expect(screen.getAllByText('Aditya Singh').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('tbody .skeleton-bar').length).toBe(0)
    // The real toolbar stays rendered.
    expect(screen.getByPlaceholderText('Search by name or number…')).toBeTruthy()
  })

  it('flattens accumulated pages — appended server pages add rows without disturbing earlier ones', () => {
    // Two accumulated server pages (the infinite-query contract): every
    // page's items flatten into the rows in order.
    partiesMock.pagesOverride = {
      pages: [
        { items: [PARTY], page: { next_cursor: 'c1', has_more: true } },
        { items: [PARTY_2], page: { next_cursor: null, has_more: false } },
      ],
      pageParams: ['', 'c1'],
    }

    renderPage()

    // Both pages' parties render (page 2 accumulated after page 1).
    expect(screen.getAllByText('Aditya Singh').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Neha Kulkarni').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('tbody .skeleton-bar').length).toBe(0)
  })
})
