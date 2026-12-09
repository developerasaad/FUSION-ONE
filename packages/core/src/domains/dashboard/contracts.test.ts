// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  DASHBOARD_PATH,
  type DashboardBusinessActivity,
  type DashboardPeriod,
  type DashboardPeriodInfo,
  type DashboardPaymentOverview,
  type DashboardRecentActivity,
  type DashboardSectionContext,
  type DashboardStockOverview,
  type DashboardSummary,
  dashboardKeys,
  dashboardSectionPath,
} from './contracts'

/** The resolved-FY echo every section response carries. */
const FY = {
  id: 'fy-1',
  start_date: '2027-04-01',
  end_date: '2028-03-31',
  status: 'open',
  readOnly: false,
} as const

/** The shared metadata envelope the context type accepts. */
const CONTEXT: DashboardSectionContext = {
  fy: FY,
  today: '2027-06-14',
  period: { preset: 'month', from: '2027-06-01', to: '2027-06-30' },
  readOnly: false,
  snapshotAt: '2027-06-14T10:15:00Z',
}

describe('dashboard contracts — endpoint identity + path builders', () => {
  it('keeps the one dashboard endpoint identity', () => {
    expect(DASHBOARD_PATH).toBe('/api/dashboard')
  })

  it('builds exactly the query strings the inline construction produced', () => {
    // The exact URLSearchParams sequence of the previous inline code:
    // `section` first, then the scope in the source's order (fy, period,
    // view/kind), each omitted when null OR empty.
    expect(dashboardSectionPath('summary', { fy: null, period: 'month' })).toBe(
      '/api/dashboard?section=summary&period=month',
    )
    expect(dashboardSectionPath('summary', { fy: 'fy-1', period: 'fy' })).toBe(
      '/api/dashboard?section=summary&fy=fy-1&period=fy',
    )
    expect(dashboardSectionPath('business_activity', { fy: null, period: 'month', view: 'business' })).toBe(
      '/api/dashboard?section=business_activity&period=month&view=business',
    )
    expect(dashboardSectionPath('business_activity', { fy: 'fy-1', period: 'fy', view: 'payments' })).toBe(
      '/api/dashboard?section=business_activity&fy=fy-1&period=fy&view=payments',
    )
    expect(dashboardSectionPath('payment_overview', { fy: 'fy-1', period: 'month', kind: 'sales' })).toBe(
      '/api/dashboard?section=payment_overview&fy=fy-1&period=month&kind=sales',
    )
    expect(dashboardSectionPath('stock', { fy: null })).toBe('/api/dashboard?section=stock')
    expect(dashboardSectionPath('stock', { fy: 'fy-1' })).toBe(
      '/api/dashboard?section=stock&fy=fy-1',
    )
    expect(dashboardSectionPath('recent_activity', { fy: 'fy-1' })).toBe(
      '/api/dashboard?section=recent_activity&fy=fy-1',
    )
  })

  it('omits an EMPTY-STRING scope value exactly like a null one', () => {
    expect(dashboardSectionPath('stock', { fy: '' })).toBe('/api/dashboard?section=stock')
  })

  it('encodes scope values exactly like URLSearchParams (application/x-www-form-urlencoded)', () => {
    expect(dashboardSectionPath('summary', { fy: 'a b&c=d', period: 'month' })).toBe(
      '/api/dashboard?section=summary&fy=a+b%26c%3Dd&period=month',
    )
  })
})

describe('dashboard contracts — the cache key family', () => {
  it('keys every selection coordinate exactly as the web family did', () => {
    expect(dashboardKeys.all).toEqual(['analytics', 'dashboard'])
    expect(dashboardKeys.summary(null, 'month')).toEqual([
      'analytics',
      'dashboard',
      'summary',
      '',
      'month',
    ])
    expect(dashboardKeys.summary('fy-1', 'fy')).toEqual([
      'analytics',
      'dashboard',
      'summary',
      'fy-1',
      'fy',
    ])
    expect(dashboardKeys.businessActivity(null, 'month', 'payments')).toEqual([
      'analytics',
      'dashboard',
      'business_activity',
      '',
      'month',
      'payments',
    ])
    expect(dashboardKeys.paymentOverview('fy-1', 'month', 'sales')).toEqual([
      'analytics',
      'dashboard',
      'payment_overview',
      'fy-1',
      'month',
      'sales',
    ])
    expect(dashboardKeys.stock(null)).toEqual(['analytics', 'dashboard', 'stock', ''])
    expect(dashboardKeys.recentActivity('fy-1')).toEqual([
      'analytics',
      'dashboard',
      'recent_activity',
      'fy-1',
    ])
  })
})

describe('dashboard contracts — wire types', () => {
  it('accepts the period selector vocabulary exactly as the source defines it', () => {
    const period: DashboardPeriod = 'month'
    const info: DashboardPeriodInfo = { preset: 'month', from: '2027-06-01', to: '2027-06-30' }
    expect(period).toBe('month')
    expect(info.preset).toBe('month')
  })

  it('accepts the summary body (headline cards; basis missing reports null figures)', () => {
    const summary: DashboardSummary = {
      ...CONTEXT,
      sales: { total: 125000, phones: 4, today: 12000 },
      purchases: { total: 80000, phones: 3, today: null },
      receivables: { amount: null, documents: null, basis: 'missing' },
      payables: { amount: 15000, documents: 2, basis: 'current' },
    }
    expect(summary.purchases.today).toBeNull()
    expect(summary.receivables.basis).toBe('missing')
  })

  it('accepts the business-activity body (the timeline series shapes)', () => {
    const activity: DashboardBusinessActivity = {
      ...CONTEXT,
      view: 'business',
      granularity: 'daily',
      bucketIds: ['b1', 'b2'],
      points: ['2027-06-13', '2027-06-14'],
      series: [
        { key: 'sales', label: 'Sales', total: 90000, values: [45000, 45000] },
        { key: 'purchases', label: 'Purchases', total: 40000, values: [20000, 20000] },
      ],
    }
    expect(activity.series).toHaveLength(2)
    expect(activity.points[1]).toBe('2027-06-14')
  })

  it('accepts the payment-overview body (the settlement-state vocabulary)', () => {
    const overview: DashboardPaymentOverview = {
      ...CONTEXT,
      kind: 'sales',
      basis: 'current',
      totalPayable: 125000,
      paidAmount: 60000,
      outstandingAmount: 65000,
      paidPercentage: 48,
      invoiceCounts: { total: 6, paid: 2, partial: 1, unpaid: 3, zeroPayable: 0 },
      state: 'partial',
    }
    expect(overview.invoiceCounts.partial).toBe(1)
    expect(overview.state).toBe('partial')
  })

  it('accepts the stock-overview body (closing basis keeps selling figures null)', () => {
    const stock: DashboardStockOverview = {
      ...CONTEXT,
      basis: 'closing',
      totalUnits: 12,
      regularUnits: 9,
      tradeInUnits: 3,
      costValue: 340000,
      sellingValue: null,
      potentialMargin: null,
      regularShare: 0.75,
      tradeInShare: 0.25,
    }
    expect(stock.sellingValue).toBeNull()
    expect(stock.basis).toBe('closing')
  })

  it('accepts the recent-activity body (all four record kinds)', () => {
    const recent: DashboardRecentActivity = {
      ...CONTEXT,
      records: [
        { recordId: 'r1', kind: 'sale', billNumber: 'SAL-1', partyName: 'A', amount: 1000, date: '2027-06-14', status: 'active', devices: 1 },
        { recordId: 'r2', kind: 'purchase', billNumber: 'PUR-1', partyName: 'B', amount: 500, date: '2027-06-14', status: 'active', devices: null },
        { recordId: 'r3', kind: 'payment_in', billNumber: 'SAL-1', partyName: 'A', amount: 400, date: '2027-06-14', status: null, devices: null },
        { recordId: 'r4', kind: 'payment_out', billNumber: 'PUR-1', partyName: 'B', amount: 200, date: '2027-06-13', status: null, devices: null },
      ],
    }
    expect(recent.records.map((r) => r.kind)).toEqual([
      'sale',
      'purchase',
      'payment_in',
      'payment_out',
    ])
  })
})
