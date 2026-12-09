// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The dashboard card-header alignment tests — the correction contract for
 * the Payment Overview header (defect: the invisible refresh indicator's
 * layout width forced the Sales/Purchases selector out of the header row):
 *
 *   - the title block and the selector group are ONE wrapping flex row;
 *   - the selector group carries ml-auto (flush right on the shared line;
 *     right-aligned even when it wraps at genuinely narrow widths);
 *   - the refresh indicator is the zero-footprint overlay (absolute, inside
 *     a relative anchor) — inactive it reserves NO space and is hidden from
 *     assistive technology; active it fades in without reflowing anything;
 *   - exactly ONE SegmentedTabs control per card (no duplicated tab rows);
 *   - the tab selection still operates and the financial presentation
 *     (arc percentage, Received/Outstanding, documents) is untouched.
 *
 * The rendered geometry itself is validated in the browser (responsive
 * sweep); these tests pin the source-level layout contract.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UseQueryResult } from '@tanstack/react-query'

import { SectionRefreshing } from '@/features/dashboard/SectionState'
import { PaymentOverviewCard } from '@/features/dashboard/PaymentOverviewCard'
import { BusinessActivityCard } from '@/features/dashboard/BusinessActivityCard'
import type { DashboardPaymentOverview } from '@/features/dashboard/api'

const dashboardApi = vi.hoisted(() => ({
  paymentOverview: vi.fn(),
  businessActivity: vi.fn(),
}))

vi.mock('@/features/dashboard/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/dashboard/api')>()),
  useDashboardPaymentOverview: dashboardApi.paymentOverview,
  useDashboardBusinessActivity: dashboardApi.businessActivity,
}))

function paymentFixture(): DashboardPaymentOverview {
  return {
    fy: { id: 'fy-2026-27', start_date: '2026-04-01T00:00:00Z', end_date: '2027-03-31T00:00:00Z', status: 'open', readOnly: false },
    today: '2026-12-09',
    period: { preset: 'fy', from: '2026-04-01', to: '2027-03-31' },
    readOnly: false,
    snapshotAt: '2026-12-09T00:00:00Z',
    kind: 'sales',
    basis: 'current',
    totalPayable: 73497,
    paidAmount: 58498,
    outstandingAmount: 14999,
    paidPercentage: 79.59,
    invoiceCounts: { total: 3, paid: 2, partial: 1, unpaid: 0, zeroPayable: 0 },
    state: 'partial',
  }
}

function businessFixture(): Record<string, unknown> {
  return {
    fy: { id: 'fy-2026-27', start_date: '2026-04-01T00:00:00Z', end_date: '2027-03-31T00:00:00Z', status: 'open', readOnly: false },
    today: '2026-12-09',
    period: { preset: 'fy', from: '2026-04-01', to: '2027-03-31' },
    readOnly: false,
    points: [],
    series: [],
  }
}

/** A minimal UseQueryResult-shaped stand-in over the fixture. */
function queryResult(
  overrides: Partial<Record<string, unknown>> = {},
): UseQueryResult<unknown, Error> {
  return {
    data: paymentFixture(),
    fetchStatus: 'idle',
    isFetching: false,
    isError: false,
    error: null,
    isLoading: false,
    refetch: vi.fn(),
    ...overrides,
  } as unknown as UseQueryResult<unknown, Error>
}

beforeEach(() => {
  vi.clearAllMocks()
  dashboardApi.paymentOverview.mockReturnValue(queryResult())
  dashboardApi.businessActivity.mockReturnValue(queryResult({ data: businessFixture() }))
})

describe('SectionRefreshing (the shared zero-footprint indicator)', () => {
  it('inactive: reserves no layout space, renders invisible and hidden from assistive technology', () => {
    render(<span className="relative flex"><SectionRefreshing active={false} /></span>)
    const el = screen.getByText('Updating…')
    expect(el.className).toContain('absolute')
    expect(el.className).toContain('opacity-0')
    expect(el.getAttribute('aria-hidden')).toBe('true')
    expect(el.className).toContain('pointer-events-none')
  })

  it('active: fades in without reflow (same overlay geometry, full opacity)', () => {
    render(<span className="relative flex"><SectionRefreshing active /></span>)
    const el = screen.getByText('Updating…')
    expect(el.className).toContain('absolute')
    expect(el.className).toContain('opacity-100')
    expect(el.className).not.toContain('opacity-0')
    expect(el.getAttribute('aria-hidden')).toBe('false')
  })
})

describe('the Payment Overview header', () => {
  it('one wrapping row: title first (left), selector group last with the ml-auto right-alignment contract', () => {
    render(<PaymentOverviewCard fy={null} period="fy" periodLabel="Financial Year" />)
    const title = screen.getByText('Payment Overview')
    const headerRow = title.closest('div')!.parentElement!
    expect(headerRow.className).toContain('flex-wrap')
    const children = [...headerRow.children]
    expect(children.length).toBe(2)
    // The title block is the FIRST child; the selector group is the LAST.
    expect(children[0]!.contains(title)).toBe(true)
    const group = children[1] as HTMLElement
    expect(group.className).toContain('ml-auto')
    expect(group.className).toContain('relative')
    // The group carries the tabs AND the overlay indicator (no separate row).
    expect(group.querySelector('[role="tablist"]')).toBeTruthy()
    const indicator = group.querySelector('span.pointer-events-none')
    expect(indicator?.className).toContain('absolute')
    expect(indicator?.className).toContain('right-full')
  })

  it('exactly ONE Sales/Purchases selector (no duplicated tab control)', () => {
    render(<PaymentOverviewCard fy={null} period="fy" periodLabel="Financial Year" />)
    const tablists = screen.getAllByRole('tablist', { name: 'Payment overview selection' })
    expect(tablists.length).toBe(1)
    expect(screen.getAllByRole('tab', { name: 'Sales' }).length).toBe(1)
    expect(screen.getAllByRole('tab', { name: 'Purchases' }).length).toBe(1)
  })

  it('the Sales/Purchases selector operates without duplicating the control', () => {
    render(<PaymentOverviewCard fy={null} period="fy" periodLabel="Financial Year" />)
    const purchases = screen.getByRole('tab', { name: 'Purchases' })
    expect(purchases.getAttribute('aria-selected')).toBe('false')
    fireEvent.click(purchases)
    expect(screen.getByRole('tab', { name: 'Purchases' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Sales' }).getAttribute('aria-selected')).toBe('false')
    expect(screen.getAllByRole('tablist').length).toBe(1)
  })

  it('the refresh indicator activates with a background refresh and stays silent otherwise', () => {
    const { rerender } = render(<PaymentOverviewCard fy={null} period="fy" periodLabel="Financial Year" />)
    expect(screen.getByText('Updating…').getAttribute('aria-hidden')).toBe('true')
    // A background refresh with previously successful data: indicator on.
    dashboardApi.paymentOverview.mockReturnValue(queryResult({ isFetching: true, fetchStatus: 'fetching' }))
    rerender(<PaymentOverviewCard fy={null} period="fy" periodLabel="Financial Year" />)
    const active = screen.getByText('Updating…')
    expect(active.getAttribute('aria-hidden')).toBe('false')
    expect(active.className).toContain('opacity-100')
  })

  it('preserves the financial presentation (arc percentage, monetary context, documents)', () => {
    render(<PaymentOverviewCard fy={null} period="fy" periodLabel="Financial Year" />)
    expect(screen.getByText('79.59%')).toBeTruthy()
    expect(screen.getByText('Collected')).toBeTruthy()
    expect(screen.getByText('Received')).toBeTruthy()
    expect(screen.getByText('Outstanding')).toBeTruthy()
    expect(screen.getByText('Documents')).toBeTruthy()
    expect(screen.getByText('3 total')).toBeTruthy()
    // The violet-gradient semicircle (the settlement arc) is present —
    // the accessible role="img" surface with the arc's svg inside.
    const arc = document.querySelector('[role="img"][aria-label*="Settlement"], [role="img"][aria-label*="settlement"]')
    expect(arc).toBeTruthy()
    expect(arc!.querySelector('svg')).toBeTruthy()
  })
})

describe('the Business Activity header (the shared contract, wider card)', () => {
  it('title left, selector flush right via ml-auto, zero-footprint indicator, one control', () => {
    render(
      <BusinessActivityCard fy={null} period="fy" isHistorical={false} onSwitchPeriod={() => {}} />,
    )
    const title = screen.getByText('Business Activity')
    const headerRow = title.closest('div')!.parentElement!
    const group = [...headerRow.children][1] as HTMLElement
    expect(group.className).toContain('ml-auto')
    expect(group.className).toContain('relative')
    expect(group.querySelectorAll('[role="tablist"]').length).toBe(1)
    const indicator = group.querySelector('span.pointer-events-none')
    expect(indicator?.className).toContain('absolute')
    expect(indicator?.className).toContain('right-full')
    expect(screen.getAllByRole('tablist', { name: 'Business activity view' }).length).toBe(1)
  })
})
