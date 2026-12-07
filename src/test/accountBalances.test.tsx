// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Account balances — the server-side fold (Phase 2a) under the
 * backend-authoritative data architecture.
 *
 * These tests pin the client contract of the authoritative balance read:
 *   - useAccountBalances requests ONE scoped endpoint
 *     (`GET /api/accounts/summary`) — the retired
 *     /api/accounts/transactions fold input is never requested;
 *   - an explicit historical `fy` rides the URL; `fy = null` (normal
 *     operation) sends NO fy parameter — the backend resolves the open year
 *     itself. There is NO FY-discovery gate: the request fires immediately;
 *   - the response maps to id → balance with NO client-side arithmetic
 *     (the server values are rendered verbatim; credits-minus-debits
 *     lives in Go, pinned there by TestAccountBalancesSummary), and the
 *     backend's resolved-FY echo is surfaced for the page's label.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useAccountBalances } from '@/features/accounts/api'

const apiFetchMock = vi.hoisted(() => vi.fn())

vi.mock('@/platform/api/client', () => ({
  apiFetch: apiFetchMock,
}))

const FY_ECHO = {
  id: 'fy-1',
  start_date: '2025-04-01',
  end_date: '2026-03-31',
  status: 'open',
  readOnly: false,
  label: 'FY 2025–26',
}

function freshQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function renderBalancesHook<T>(fn: () => T) {
  const client = freshQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(fn, { wrapper })
}

beforeEach(() => {
  apiFetchMock.mockReset()
})

describe('useAccountBalances — the server-side fold', () => {
  it('sends the explicit historical fy on the ONE scoped summary request — never the retired transactions fold input', async () => {
    apiFetchMock.mockResolvedValue({
      summary: [
        { bank_account_id: 'cash', balance: 300 },
        { bank_account_id: 'bank', balance: -1500.5 },
        { bank_account_id: 'idle', balance: 0 },
      ],
      fy: FY_ECHO,
    })
    const { result } = renderBalancesHook(() => useAccountBalances('fy-1'))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock.mock.calls[0][0]).toBe('/api/accounts/summary?fy=fy-1')
    const paths = apiFetchMock.mock.calls.map((call) => String(call[0]))
    expect(paths.some((p) => p.startsWith('/api/accounts/transactions'))).toBe(false)
  })

  it('maps rows to id → balance VERBATIM (no client-side arithmetic) and surfaces the resolved-FY echo', async () => {
    apiFetchMock.mockResolvedValue({
      summary: [
        { bank_account_id: 'cash', balance: 300 },
        { bank_account_id: 'bank', balance: -1500.5 },
        { bank_account_id: 'idle', balance: 0 },
      ],
      fy: FY_ECHO,
    })
    const { result } = renderBalancesHook(() => useAccountBalances('fy-1'))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.balances).toEqual({
      cash: 300,
      bank: -1500.5,
      idle: 0,
    })
    expect(result.current.data?.fy).toEqual(FY_ECHO)
  })

  it('normal operation (fy = null) fires IMMEDIATELY without an fy parameter — no FY-discovery gate', async () => {
    // The backend-authoritative contract: the request carries no `fy` and
    // Go resolves the single open year itself. The hook is never gated on a
    // prior /api/financial-years discovery.
    apiFetchMock.mockResolvedValue({
      summary: [{ bank_account_id: 'cash', balance: 300 }],
      fy: FY_ECHO,
    })
    const { result } = renderBalancesHook(() => useAccountBalances(null))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(apiFetchMock.mock.calls[0][0]).toBe('/api/accounts/summary?')
    expect(result.current.data?.balances).toEqual({ cash: 300 })
  })
})
