// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentDialog — the record-payment dialog (Receive Payment / Pay Party).
 *
 * These tests pin the backend-context contract (Phase 2b) plus the
 * presentational behaviors that were always client-side:
 *   - the payment context is fetched ONLY while the dialog is open
 *     (action-scoped, Phase 1) — the enabled flag is false on a closed
 *     mount and true once opened;
 *   - the business constraints come from the SERVER context: the amount
 *     bound (maximum_amount), the admissible date window
 *     (minimum_date/maximum_date — the input's min/max and the validation
 *     message), and the banking pickers (accounts/payment_modes riding
 *     the same response);
 *   - when the selected NON-CASH account has no configured payment modes,
 *     the required mode dropdown would otherwise have nothing to select —
 *     the dialog explains it inline ("Add a payment mode to this account
 *     first."), and that guidance is ALSO the submit error (never a
 *     misleading "Select a payment mode." over an empty list);
 *   - an account WITH modes keeps the ordinary behavior ("Select a
 *     payment mode." until one is chosen; the RPC fires once it is);
 *   - a cash account never shows the mode field (existing semantics);
 *   - a closed-year bill stays collectible through the OPEN year (the
 *     context's window is the open year's, not the bill's own FY) and the
 *     centralized invalidation refreshes BOTH financial-year surfaces;
 *   - not-allowed reasons render their notice and disable submit.
 *
 * Determinism: no real clock — vi.setSystemTime pins "today" inside the
 * open year (2027-10-12), and every date comes from fixtures.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PaymentDialog } from '@/components/payments/PaymentDialog'
import type { PaymentDialogInvoice } from '@/components/payments/PaymentDialog'
import type { PaymentContext } from '@/features/payments/api'

// ── Provider / feature mocks ────────────────────────────────────────────────

// The context the mocked usePaymentContext serves. Each test shapes the
// business facts; the enabled flags the dialog passed are recorded.
const contextMock = vi.hoisted(() => ({
  data: null as PaymentContext | null,
  enabledFlags: [] as boolean[],
}))
const receivePaymentMock = vi.hoisted(() => vi.fn())
const payPurchaseMock = vi.hoisted(() => vi.fn())
const invalidateSalesMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const invalidateAccountMoneyMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({
    toast: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    remove: vi.fn(),
  }),
}))

vi.mock('@/features/payments/api', () => ({
  usePaymentContext: (_invoiceType: string, _invoiceId: string | undefined, enabled: boolean) => {
    contextMock.enabledFlags.push(enabled)
    return {
      data: contextMock.data,
      isLoading: !contextMock.data,
      isFetching: false,
      dataUpdatedAt: contextMock.data ? 123 : 0,
    }
  },
}))

vi.mock('@/features/sales/mutations', () => ({
  receivePayment: receivePaymentMock,
}))

vi.mock('@/features/purchases/mutations', () => ({
  payPurchase: payPurchaseMock,
}))

vi.mock('@/features/invalidate', () => ({
  invalidateSales: invalidateSalesMock,
  invalidatePurchases: vi.fn().mockResolvedValue(undefined),
  invalidateAccountMoney: invalidateAccountMoneyMock,
}))

const ACCOUNTS = [
  { id: 'bank-zero', name: 'Zero Mode Bank', is_cash: false },
  { id: 'bank-hdfc', name: 'HDFC Current', is_cash: false },
  { id: 'bank-cash', name: 'Cash', is_cash: true },
]
const MODES = [
  { id: 'mode-1', bank_account_id: 'bank-hdfc', name: 'UPI' },
  { id: 'mode-2', bank_account_id: 'bank-hdfc', name: 'IMPS' },
]

const OPEN_YEAR = { id: 'fy-2027-28', start_date: '2027-04-01', end_date: '2028-03-31' }

/** A full allowed payment context for the given invoice facts. */
function allowedContext(over: Partial<PaymentContext> = {}): PaymentContext {
  return {
    allowed: true,
    bill_number: 'SAL-2027-28-0001',
    date: '2027-04-05',
    total: 10000,
    paid: 6000,
    due: 4000,
    status: 'active',
    open_year: OPEN_YEAR,
    maximum_amount: 4000,
    minimum_date: '2027-04-05',
    maximum_date: '2027-10-12',
    business_date: '2027-10-12',
    accounts: ACCOUNTS,
    payment_modes: MODES,
    ...over,
  }
}

const INVOICE: PaymentDialogInvoice = {
  id: 'sale-1',
  billNumber: 'SAL-2027-28-0001',
  partyName: 'Rahul Sharma',
  total: 10000,
  paid: 6000,
  due: 4000,
  date: '2027-04-05',
  status: 'active',
  financialYearId: 'fy-2027-28',
}

// An OLD bill of the CLOSED year — still collectible through the open-year
// workflow (its own FY only scopes the invalidation, never the payment).
const CLOSED_FY_INVOICE: PaymentDialogInvoice = {
  id: 'sale-2',
  billNumber: 'SAL-2026-27-0042',
  partyName: 'Aditya Singh',
  total: 8000,
  paid: 2000,
  due: 6000,
  date: '2026-06-01',
  status: 'active',
  financialYearId: 'fy-2026-27',
}

function renderDialog(invoice: PaymentDialogInvoice = INVOICE) {
  // Mount the dialog CLOSED first, then open it — the real lifecycle (the
  // dialog initializes its fields when the context arrives, which every
  // real parent exercises by rendering closed before opening).
  const utils = render(
    <PaymentDialog open={false} onClose={() => {}} invoiceType="sale" invoice={invoice} />,
  )
  utils.rerender(<PaymentDialog open onClose={() => {}} invoiceType="sale" invoice={invoice} />)
  return utils
}

/** Open the account dropdown and pick an account by label. */
function pickAccount(label: string) {
  fireEvent.click(screen.getByRole('button', { name: /select account/i }))
  fireEvent.click(screen.getByRole('button', { name: new RegExp(label, 'i') }))
}

beforeEach(() => {
  // "Today" pinned INSIDE the open year — the window and the prefill are
  // deterministic functions of the fixtures.
  vi.setSystemTime(new Date('2027-10-12T12:00:00Z'))
  contextMock.data = allowedContext()
  contextMock.enabledFlags = []
  receivePaymentMock.mockReset()
  payPurchaseMock.mockReset()
  invalidateSalesMock.mockClear()
  invalidateAccountMoneyMock.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

// ── Tests ───────────────────────────────────────────────────────────────────

describe('PaymentDialog — action-scoped context (Phase 1 + 2b)', () => {
  it('does not request the payment context while the dialog is closed', () => {
    render(<PaymentDialog open={false} onClose={() => {}} invoiceType="sale" invoice={INVOICE} />)
    expect(contextMock.enabledFlags).toEqual([false])
  })

  it('enables the context query once the dialog opens', () => {
    const utils = render(
      <PaymentDialog open={false} onClose={() => {}} invoiceType="sale" invoice={INVOICE} />,
    )
    expect(contextMock.enabledFlags).toEqual([false])
    utils.rerender(<PaymentDialog open onClose={() => {}} invoiceType="sale" invoice={INVOICE} />)
    expect(contextMock.enabledFlags[contextMock.enabledFlags.length - 1]).toBe(true)
  })

  it('renders its REAL form fields (disabled) while the context pends — never a collapsing spinner', () => {
    contextMock.data = null
    render(<PaymentDialog open onClose={() => {}} invoiceType="sale" invoice={INVOICE} />)
    // The static labels + controls render from frame 1…
    expect(screen.getByText(/^Amount/)).toBeTruthy()
    expect(screen.getByText(/^Date/)).toBeTruthy()
    expect(screen.getByText(/^Account/)).toBeTruthy()
    // …the user-owned inputs are disabled while the context is unresolved…
    expect((screen.getByRole('textbox') as HTMLInputElement).disabled).toBe(true)
    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement
    expect(dateInput.disabled).toBe(true)
    // …and the account picker is a disabled control carrying its Loading…
    // placeholder option (its options are server-fed).
    const accountTrigger = screen.getByRole('button', { name: /loading…/i }) as HTMLButtonElement
    expect(accountTrigger.disabled).toBe(true)
    // The submit stays disabled without the authoritative context.
    expect((screen.getByRole("button", { name: /receive payment/i }) as HTMLButtonElement).disabled).toBe(true)
    // A screen-reader loading note replaces the old visible spinner line.
    expect(screen.getByText('Loading payment details…')).toBeTruthy()
  })
})

describe('PaymentDialog — backend constraints (the server-owned policy)', () => {
  it('derives the date input bounds and validation from the context window', () => {
    renderDialog()
    const dateInput = screen.getByDisplayValue('2027-10-12') as HTMLInputElement
    expect(dateInput.min).toBe('2027-04-05')
    expect(dateInput.max).toBe('2027-10-12')
  })

  it('validates the amount against the context maximum, not a client fold', () => {
    renderDialog()
    // The context says due 4000; typing over it is rejected inline.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '4001' } })
    fireEvent.blur(screen.getByRole('textbox'))
    fireEvent.click(screen.getByRole('button', { name: /receive payment/i }))
    expect(screen.getAllByRole('alert').map((a) => a.textContent))
      .toContain('Amount cannot be greater than the balance due.')
    expect(receivePaymentMock).not.toHaveBeenCalled()
  })

  it.each([
    ['cancelled', 'This invoice is cancelled — payments can no longer be recorded against it.'],
    ['paid_in_full', 'This invoice is already paid in full.'],
    ['no_open_year', 'No open financial year — payments can only be recorded in the open year.'],
    ['empty_date_window', "This bill's date does not allow a payment in the open financial year yet."],
  ] as const)('renders the %s notice and disables submit', (reason, notice) => {
    contextMock.data = allowedContext({ allowed: false, reason })
    renderDialog()
    expect(screen.getByText(notice)).toBeTruthy()
    expect((screen.getByRole("button", { name: /receive payment/i }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('PaymentDialog — account with no payment modes', () => {
  it('shows inline guidance instead of a silent empty dropdown', () => {
    renderDialog()
    pickAccount('Zero Mode Bank')

    // The mode field renders (non-cash account) with the guidance hint…
    expect(screen.getByText('Add a payment mode to this account first.')).toBeTruthy()
    // …and the dropdown offers nothing beyond its placeholder (no modes).
    fireEvent.click(screen.getByRole('button', { name: /select mode/i }))
    expect(screen.getAllByText('Select mode').length).toBe(2) // trigger + its only option
  })

  it('makes the guidance the submit error — never "Select a payment mode." over an empty list', () => {
    renderDialog()
    pickAccount('Zero Mode Bank')

    // Amount/date are prefilled from the context; submit validates all.
    fireEvent.click(screen.getByRole('button', { name: /receive payment/i }))

    const alerts = screen.getAllByRole('alert')
    const texts = alerts.map((a) => a.textContent)
    expect(texts).toContain('Add a payment mode to this account first.')
    expect(texts).not.toContain('Select a payment mode.')
    expect(receivePaymentMock).not.toHaveBeenCalled()
  })
})

describe('PaymentDialog — account with payment modes (existing behavior)', () => {
  it('asks for a mode until one is selected, then calls the RPC', async () => {
    renderDialog()
    pickAccount('HDFC Current')

    // No empty-list guidance for an account that HAS modes.
    expect(screen.queryByText('Add a payment mode to this account first.')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /receive payment/i }))
    expect(screen.getByText('Select a payment mode.')).toBeTruthy()
    expect(receivePaymentMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /select mode/i }))
    fireEvent.click(screen.getByRole('button', { name: 'UPI' }))
    fireEvent.click(screen.getByRole('button', { name: /receive payment/i }))

    await waitFor(() => {
      expect(receivePaymentMock).toHaveBeenCalledWith({
        saleId: 'sale-1',
        amount: 4000,
        // Today (2027-10-12) clamped into the context window — plain TODAY.
        date: '2027-10-12',
        bankAccountId: 'bank-hdfc',
        paymentModeId: 'mode-1',
      })
    })
  })

  it('prefills the amount from the context due and today clamped into the window', () => {
    renderDialog()
    // Context: due 4000 · window [2027-04-05, 2027-10-12] · today 2027-10-12.
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('4000')
    const dateInput = screen.getByDisplayValue('2027-10-12') as HTMLInputElement
    expect(dateInput).toBeTruthy()
  })

  it('clamps today into the window when today is outside it', () => {
    // A context whose window ends before pinned-today (e.g. the open year
    // ends in the past) — the prefill clamps to the window's end.
    contextMock.data = allowedContext({ maximum_date: '2027-09-30' })
    renderDialog()
    expect(screen.getByDisplayValue('2027-09-30')).toBeTruthy()
  })
})

describe('PaymentDialog — paying an old (closed-FY) bill through the open year', () => {
  it('keeps submit enabled and posts the payment with the open-year date window', async () => {
    // The bill belongs to the CLOSED year, but the context's window is the
    // OPEN year's [start, today] — cross-year collection. The bill's own
    // date never restricts the payment.
    contextMock.data = allowedContext({
      bill_number: 'SAL-2026-27-0042',
      date: '2026-06-01',
      total: 8000,
      paid: 2000,
      due: 6000,
      maximum_amount: 6000,
      minimum_date: '2027-04-01', // the OPEN year's start — not the bill date
      maximum_date: '2027-10-12',
    })
    renderDialog(CLOSED_FY_INVOICE)
    pickAccount('HDFC Current')

    fireEvent.click(screen.getByRole('button', { name: /select mode/i }))
    fireEvent.click(screen.getByRole('button', { name: 'UPI' }))

    const dateInput = screen.getByDisplayValue('2027-10-12') as HTMLInputElement
    expect(dateInput.min).toBe('2027-04-01')
    expect(dateInput.max).toBe('2027-10-12')

    fireEvent.click(screen.getByRole('button', { name: /receive payment/i }))

    await waitFor(() => {
      expect(receivePaymentMock).toHaveBeenCalledWith({
        saleId: 'sale-2',
        amount: 6000,
        date: '2027-10-12',
        bankAccountId: 'bank-hdfc',
        paymentModeId: 'mode-1',
      })
    })
    // The centralized invalidation uses PREFIX keys under the new
    // server-paginated architecture — one call covers every cached
    // { fy, search, cursor } variant — and scopes the sale detail refresh
    // to THE paid invoice (§45 single-detail invalidation).
    expect(invalidateSalesMock).toHaveBeenCalledWith(undefined, 'sale-2')
    expect(invalidateAccountMoneyMock).toHaveBeenCalledWith()
  })
})

describe('PaymentDialog — cash account (existing behavior)', () => {
  it('never shows the payment mode field', () => {
    renderDialog()
    pickAccount('Cash')
    expect(screen.queryByText('Payment Mode')).toBeNull()
    expect(screen.queryByText('Add a payment mode to this account first.')).toBeNull()
  })
})
