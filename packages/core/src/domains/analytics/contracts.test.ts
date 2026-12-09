// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  ANALYTICS_PATH,
  type AnalyticsEnvelope,
  type AnalyticsMoneyResponse,
  type AnalyticsOverviewResponse,
  type AnalyticsSalesResponse,
  DEFAULT_PURCHASE_CONTROLS,
  PERIOD_PRESETS,
  PERIOD_PARAMS,
  REGISTER_PAGE_SIZE,
  type RegisterEnvelope,
  type SalesRegisterItem,
  analyticsKeys,
  analyticsPurchaseRegisterPath,
  analyticsRegisterPath,
  analyticsRequest,
  analyticsTabPath,
  dateOnly,
  decodePeriodPreset,
  encodePeriod,
  formatDateLabel,
  isEmptyPeriod,
  monthEnd,
  monthLabel,
  periodLabel,
  resolvePeriod,
  todayStr,
} from './contracts'

const FY = { start_date: '2026-04-01', end_date: '2027-03-31', status: 'open' as const }

describe('analytics contracts — endpoint identity + path builders', () => {
  it('keeps the analytics API root identity', () => {
    expect(ANALYTICS_PATH).toBe('/api/analytics')
  })

  it('builds the tab request URLs with the exact source query construction', () => {
    // period first (ALWAYS present), then fy (historical), then the custom
    // bounds — the exact URLSearchParams sequence of the source.
    expect(analyticsTabPath('overview', analyticsRequest(null, { preset: 'fy' }))).toBe(
      '/api/analytics/overview?period=fy',
    )
    expect(analyticsTabPath('sales', analyticsRequest(null, { preset: 'month' }))).toBe(
      '/api/analytics/sales?period=month',
    )
    expect(
      analyticsTabPath('money', analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' })),
    ).toBe('/api/analytics/money?period=custom&from=2026-05-01&to=2026-06-30')
    expect(analyticsTabPath('overview', analyticsRequest('fy-2025-26', { preset: 'fy' }))).toBe(
      '/api/analytics/overview?period=fy&fy=fy-2025-26',
    )
    // Custom + historical FY: period, fy, then from/to.
    expect(
      analyticsTabPath('inventory', analyticsRequest('fy-2025-26', { preset: 'custom', from: '2025-04-01', to: '2025-06-30' })),
    ).toBe('/api/analytics/inventory?period=custom&fy=fy-2025-26&from=2025-04-01&to=2025-06-30')
  })

  it('builds the fixed-register URLs with cursor + limit after the dataset parameters', () => {
    expect(analyticsRegisterPath('sales', analyticsRequest(null, { preset: 'fy' }))).toBe(
      '/api/analytics/sales/register?period=fy&limit=25',
    )
    expect(
      analyticsRegisterPath('money', analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' })),
    ).toBe('/api/analytics/money/register?period=custom&from=2026-05-01&to=2026-06-30&limit=25')
    expect(
      analyticsRegisterPath('inventory', analyticsRequest('fy-2025-26', { preset: 'fy' }), 'cursor-1'),
    ).toBe('/api/analytics/inventory/register?period=fy&fy=fy-2025-26&cursor=cursor-1&limit=25')
    expect(REGISTER_PAGE_SIZE).toBe(25)
  })

  it('builds the purchase-register URL with the working-set filters in the source order', () => {
    expect(
      analyticsPurchaseRegisterPath(analyticsRequest(null, { preset: 'fy' }), DEFAULT_PURCHASE_CONTROLS),
    ).toBe('/api/analytics/purchase/register?period=fy&limit=25')
    expect(
      analyticsPurchaseRegisterPath(
        analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' }),
        { search: '  iPhone 15  ', supplier: 'Acme', status: 'unpaid', sort: 'amount-high' },
      ),
    ).toBe(
      '/api/analytics/purchase/register?period=custom&from=2026-05-01&to=2026-06-30' +
        '&search=iPhone+15&supplier=Acme&status=unpaid&sort=amount-high&limit=25',
    )
    // The default sort ('newest') and empty status are omitted exactly like the source.
    expect(
      analyticsPurchaseRegisterPath(analyticsRequest(null, { preset: 'fy' }), {
        ...DEFAULT_PURCHASE_CONTROLS,
        sort: 'newest',
      }),
    ).toBe('/api/analytics/purchase/register?period=fy&limit=25')
    // The keyset cursor rides after the filters, before the limit.
    expect(
      analyticsPurchaseRegisterPath(analyticsRequest(null, { preset: 'month' }), DEFAULT_PURCHASE_CONTROLS, 'c2'),
    ).toBe('/api/analytics/purchase/register?period=month&cursor=c2&limit=25')
  })
})

describe('analytics contracts — the canonical request identity', () => {
  it('backend-resolved presets: the FY echo populating the client bounds does NOT change the identity', () => {
    // Before the echo: the resolver ran without an FY (empty bounds).
    const preEcho = analyticsRequest(null, { preset: 'fy', from: '', to: '' })
    // After the echo: the resolver produced the populated FY bounds.
    const postEcho = analyticsRequest(null, { preset: 'fy', from: '2026-04-01', to: '2027-03-31' })
    expect(preEcho).toEqual({ fy: null, preset: 'fy', from: '', to: '' })
    expect(postEcho).toEqual({ fy: null, preset: 'fy', from: '', to: '' })
    // The two states are ONE cache identity — the same request.
    expect(analyticsKeys.tab('overview', preEcho)).toEqual(analyticsKeys.tab('overview', postEcho))
  })

  it('month and quarter identities carry no client dates either', () => {
    expect(analyticsRequest(null, { preset: 'month', from: '2026-12-01', to: '2026-12-31' })).toEqual({
      fy: null, preset: 'month', from: '', to: '',
    })
    expect(analyticsRequest(null, { preset: 'quarter', from: '2026-10-01', to: '2026-12-31' })).toEqual({
      fy: null, preset: 'quarter', from: '', to: '',
    })
  })

  it('custom identities carry the genuine requested bounds', () => {
    const request = analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    expect(request).toEqual({ fy: null, preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    // A different range is a DIFFERENT identity.
    const other = analyticsRequest(null, { preset: 'custom', from: '2026-07-01', to: '2026-08-31' })
    expect(analyticsKeys.tab('overview', request)).not.toEqual(analyticsKeys.tab('overview', other))
  })

  it('the explicit historical FY context is part of the identity', () => {
    const open = analyticsRequest(null, { preset: 'fy' })
    const historical = analyticsRequest('fy-2025-26', { preset: 'fy' })
    expect(analyticsKeys.tab('overview', open)).not.toEqual(analyticsKeys.tab('overview', historical))
  })

  it('the semantic ["analytics"] invalidation prefix matches every tab identity', () => {
    expect(analyticsKeys.all).toEqual(['analytics'])
    for (const tab of ['overview', 'sales', 'money', 'inventory', 'purchase'] as const) {
      const key = analyticsKeys.tab(tab, analyticsRequest('fy-2025-26', { preset: 'custom', from: '2025-04-01', to: '2025-06-30' }))
      expect(key[0]).toBe('analytics')
    }
  })

  it('the key and the URL share one descriptor (bounds only for custom)', () => {
    const custom = analyticsRequest(null, { preset: 'custom', from: '2026-05-01', to: '2026-06-30' })
    const resolved = analyticsKeys.tab('overview', custom)
    expect(resolved).toEqual(['analytics', 'overview', '', { preset: 'custom', from: '2026-05-01', to: '2026-06-30' }])
    // Backend-resolved presets: no bounds anywhere in the identity.
    const fy = analyticsKeys.tab('sales', analyticsRequest(null, { preset: 'fy' }))
    expect(fy).toEqual(['analytics', 'sales', '', { preset: 'fy', from: '', to: '' }])
  })
})

describe('analytics contracts — the period preset model', () => {
  it('exposes the selectable presets in UI order', () => {
    expect(PERIOD_PRESETS.map((p) => p.value)).toEqual(['fy', 'month', 'quarter', 'custom'])
  })

  it('resolves presets against the selected financial year', () => {
    expect(resolvePeriod('fy', FY, undefined, '2026-10-08')).toEqual({
      preset: 'fy', from: '2026-04-01', to: '2027-03-31',
    })
    expect(resolvePeriod('month', FY, undefined, '2026-10-08')).toEqual({
      preset: 'month', from: '2026-10-01', to: '2026-10-31',
    })
    expect(resolvePeriod('quarter', FY, undefined, '2026-10-08')).toEqual({
      preset: 'quarter', from: '2026-10-01', to: '2026-12-31',
    })
    expect(resolvePeriod('quarter', FY, undefined, '2026-05-15')).toEqual({
      preset: 'quarter', from: '2026-04-01', to: '2026-06-30',
    })
    expect(resolvePeriod('custom', FY, { from: '2026-01-01', to: '2027-12-31' }, '2026-10-08')).toEqual({
      preset: 'custom', from: '2026-04-01', to: '2027-03-31',
    })
  })

  it('represents and detects an empty window (a future-dated FY vs today)', () => {
    const futureFy = { start_date: '2027-04-01', end_date: '2028-03-31', status: 'open' as const }
    const p = resolvePeriod('month', futureFy, undefined, '2026-10-08')
    expect(isEmptyPeriod(p)).toBe(true)
    expect(p.from > p.to).toBe(true)
  })

  it('falls back to the FY window without a financial year', () => {
    expect(resolvePeriod('month', null, undefined, '2026-10-08')).toEqual({
      preset: 'month', from: '', to: '',
    })
  })

  it('formats labels in the app date language', () => {
    expect(formatDateLabel('2026-10-07')).toBe('7 Oct 2026')
    expect(periodLabel({ preset: 'fy', from: '2026-04-01', to: '2027-03-31' })).toBe('1 Apr 2026 – 31 Mar 2027')
    expect(periodLabel({ preset: 'custom', from: '2026-10-07', to: '2026-10-07' })).toBe('7 Oct 2026')
    expect(periodLabel({ preset: 'month', from: '2026-11-01', to: '2026-10-01' })).toBe(
      'No matching dates in this financial year',
    )
    expect(monthLabel('2026-04')).toBe('Apr 2026')
  })

  it('provides the date helpers the export period model reuses', () => {
    expect(dateOnly('2026-10-07T10:15:00Z')).toBe('2026-10-07')
    expect(dateOnly(null)).toBe('')
    expect(monthEnd('2026-02-15')).toBe('2026-02-28')
    expect(todayStr()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('round-trips the period through the URL codec', () => {
    expect(PERIOD_PARAMS).toEqual({ preset: 'period', from: 'from', to: 'to' })
    expect(encodePeriod({ preset: 'fy', from: '2026-04-01', to: '2027-03-31' })).toBe('')
    expect(encodePeriod({ preset: 'month', from: '2026-10-01', to: '2026-10-31' })).toBe('?period=month')
    expect(encodePeriod({ preset: 'custom', from: '2026-09-01', to: '2026-11-30' })).toBe(
      '?period=custom&from=2026-09-01&to=2026-11-30',
    )
    expect(decodePeriodPreset(encodePeriod({ preset: 'custom', from: '2026-09-01', to: '2026-11-30' }).replace(/^\?/, ''))).toEqual(
      { preset: 'custom', from: '2026-09-01', to: '2026-11-30' },
    )
    // Unknown/absent params fall back to the default preset.
    expect(decodePeriodPreset('').preset).toBe('fy')
    expect(decodePeriodPreset('?period=bogus').preset).toBe('fy')
    expect(decodePeriodPreset('?period=month').preset).toBe('month')
  })
})

describe('analytics contracts — wire types', () => {
  it('accepts the envelope every analytics response carries', () => {
    const envelope: AnalyticsEnvelope = {
      period: { preset: 'fy', from: '2026-04-01', to: '2027-03-31' },
      today: '2026-12-09',
      readOnly: false,
      fy: {
        id: 'fy-2026-27',
        start_date: '2026-04-01T00:00:00Z',
        end_date: '2027-03-31T00:00:00Z',
        status: 'open',
        readOnly: false,
        label: 'FY 2026–27',
      },
    }
    expect(envelope.fy.status).toBe('open')
    expect(envelope.period.preset).toBe('fy')
  })

  it('accepts the overview body (KPI tiles + trend series + leaders)', () => {
    const overview: AnalyticsOverviewResponse = {
      period: { preset: 'fy', from: '2026-04-01', to: '2027-03-31' },
      today: '2026-12-09',
      readOnly: false,
      fy: { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open', readOnly: false },
      positions: { receivables: 100, payables: 50, inventoryUnits: 12, inventoryValue: 340000 },
      kpis: {
        sales: 125000, purchases: 80000, paymentsIn: 60000, paymentsOut: 40000,
        receivables: 100, payables: 50, inventoryValue: 340000, tradeInValue: 20000,
        invoiceCount: 6, averageInvoiceValue: 20833,
      },
      trend: [
        { month: '2026-04', sales: 60000, purchases: 30000, paymentsIn: 20000, paymentsOut: 10000 },
      ],
      topProducts: [{ key: 'apple-iphone-15', brand: 'Apple', model: 'iPhone 15', units: 4, revenue: 240000 }],
      topCustomers: [{ partyId: 'p1', name: 'A', invoiceCount: 2, revenue: 50000, due: 500 }],
    }
    expect(overview.kpis.invoiceCount).toBe(6)
    expect(overview.trend[0].month).toBe('2026-04')
  })

  it('accepts the sales body (states split + trade-ins + composition)', () => {
    const sales: AnalyticsSalesResponse = {
      period: { preset: 'fy', from: '2026-04-01', to: '2027-03-31' },
      today: '2026-12-09',
      readOnly: false,
      fy: { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open', readOnly: false },
      metrics: {
        totalSales: 125000, invoiceCount: 6, averageInvoiceValue: 20833, paidSales: 100000,
        outstandingSales: 25000, highestSale: 60000, tradeInCredit: 5000, discount: 1000, cancelledCount: 1,
      },
      trend: [],
      states: [
        { state: 'paid', count: 4, value: 100000 },
        { state: 'partial', count: 1, value: 15000 },
        { state: 'unpaid', count: 1, value: 10000 },
      ],
      topProducts: [],
      topCustomers: [],
      tradeIns: { received: 2, value: 5000, soldSinceReceipt: 1, stillInStock: 1 },
      composition: { regularUnits: 9, regularValue: 300000, tradeInUnits: 3, tradeInValue: 40000 },
    }
    expect(sales.states.map((s) => s.state)).toEqual(['paid', 'partial', 'unpaid'])
  })

  it('accepts the money body (flows, methods, ageing and outstanding rows)', () => {
    const money: AnalyticsMoneyResponse = {
      period: { preset: 'fy', from: '2026-04-01', to: '2027-03-31' },
      today: '2026-12-09',
      readOnly: false,
      fy: { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open', readOnly: false },
      positions: { receivables: 100, payables: 50, inventoryUnits: 12, inventoryValue: 340000 },
      ageReference: '2026-12-09',
      flows: { moneyIn: 60000, moneyOut: 40000, netMovement: 20000, paymentsInCount: 5, paymentsOutCount: 3 },
      trend: [],
      methods: [{ label: 'UPI', moneyIn: 30000, moneyOut: 10000 }],
      ageing: [{ label: '0–30', count: 1, amount: 100 }],
      outstandingRows: [{ partyId: 'p1', name: 'A', due: 100, invoiceCount: 1, oldest: '2026-05-01', ageDays: 40 }],
      outstandingPurchases: [{ key: 'k1', billNumber: 'PUR-1', party: 'B', due: 50, date: '2026-05-02', ageDays: 30 }],
      receivables: 100,
      payables: 50,
    }
    expect(money.methods[0].label).toBe('UPI')
    expect(money.ageing).toHaveLength(1)
  })

  it('accepts the register envelope + row vocabularies', () => {
    const page: RegisterEnvelope<SalesRegisterItem> = {
      fy: { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open', readOnly: false },
      period: { preset: 'fy', from: '2026-04-01', to: '2027-03-31' },
      items: [
        {
          id: 's1', date: '2026-05-01', billNumber: 'SAL-1', itemName: 'iPhone 15', customer: 'A',
          items: 1, total: 60000, paid: 60000, due: 0, state: 'paid',
        },
      ],
      page: { next_cursor: null, has_more: false },
    }
    expect(page.items[0].state).toBe('paid')
    expect(page.page.has_more).toBe(false)
    expect(DEFAULT_PURCHASE_CONTROLS).toEqual({ search: '', supplier: '', status: '', sort: 'newest' })
  })
})
