// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PaymentDialog — the ONE payment dialog for sales and purchase invoices.
 *
 * Used by BOTH the invoice lists (row PAY action) and the invoice detail
 * pages (sidebar payment action) — there is no list variant and no detail
 * variant, just this component:
 *
 *     PaymentDialog
 *         ↓          ↓
 *       list       detail
 *
 * Sales → "Receive Payment" (money in, receive_payment RPC).
 * Purchases → "Pay Party" (money out, pay_purchase RPC).
 *
 * TERMINOLOGY — the dialog records a PAYMENT (the business action); the
 * receipt is a separate DOCUMENT the backend can deliver for it. The
 * primary action therefore carries the same name as the dialog itself
 * ("Receive Payment" / "Pay Party") — never "Record Receipt": recording a
 * payment and generating its receipt document are different concepts.
 *
 * BUSINESS AUTHORITY (Phase 2b): the dialog's constraints come from the
 * backend payment-context contract (GET /api/{sales|purchases}/{id}/
 * payment-context) — eligibility + reason, the amount bound, the
 * admissible date window (the payment belongs to the financial year of
 * ITS OWN DATE, which must resolve to the single OPEN year; a closed-year
 * bill stays collectible through the open-year workflow), and the banking
 * pickers. The client renders these constraints for immediate feedback
 * and NEVER reconstructs the policy; the receive_payment / pay_purchase
 * RPCs remain the authoritative revalidation at submit time. What stays
 * client-side is presentational only: the summary chips from the
 * invoice row, the today-clamped date prefill, and currency formatting.
 */
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { MoneyInput } from '@/components/ui/MoneyInput';
import { Select } from '@/components/ui/Select';
import { Field } from '@/components/ui/form';
import { useToast } from '@/components/ui/Toast';
import { usePaymentContext } from '@/features/payments/api';
import { receivePayment } from '@/features/sales/mutations';
import { payPurchase } from '@/features/purchases/mutations';
import { invalidateSales, invalidatePurchases, invalidateAccountMoney } from '@/features/invalidate';
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors';

export interface PaymentDialogInvoice {
  id: string;
  billNumber: string;
  partyName: string | null;
  total: number;
  paid: number;
  due: number;
  /** The bill's OWN business date — a payment can never predate it. */
  date: string;
  /** The bill's lifecycle status ('active' | 'cancelled'). */
  status?: string;
  /** The bill's OWN financial year — invalidation scope only; it never
   *  restricts the payment (the payment lands in the open year). */
  financialYearId: string;
}

export interface PaymentDialogProps {
  open: boolean;
  onClose: () => void;
  /** 'sale' → Receive Payment · 'purchase' → Pay Party. */
  invoiceType: 'sale' | 'purchase';
  invoice: PaymentDialogInvoice | null;
}

/** The user-facing wording for each not-allowed reason (presentation of the
 *  backend's stable reason values — never a client-side policy decision). */
const REASON_NOTICES: Record<string, string> = {
  cancelled: 'This invoice is cancelled — payments can no longer be recorded against it.',
  paid_in_full: 'This invoice is already paid in full.',
  no_open_year: 'No open financial year — payments can only be recorded in the open year.',
  empty_date_window: "This bill's date does not allow a payment in the open financial year yet.",
};

export function PaymentDialog({ open, onClose, invoiceType, invoice }: PaymentDialogProps) {
  const isSale = invoiceType === 'sale';
  const { error, success } = useToast();

  // The authoritative action context — fetched ONLY when the dialog is
  // actually open (action-scoped). Until it arrives the dialog shows its
  // header + the invoice summary with a lightweight loading state for the
  // form; the constraints render from this response and never from
  // client-side reconstruction.
  const contextQuery = usePaymentContext(invoiceType, invoice?.id, open && !!invoice);
  const ctx = contextQuery.data ?? null;

  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [bankId, setBankId] = useState('');
  const [modeId, setModeId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Inline field errors — the app-wide interaction model (untouched →
  // quiet, blurred → validate, submit → validate all + focus first invalid).
  const fieldErrors = useFieldErrors();

  // The business constraints (server-owned): the amount bound and the
  // admissible date window.
  const maximumAmount = ctx?.maximum_amount ?? null;
  const minimumDate = ctx?.minimum_date ?? null;
  const maximumDate = ctx?.maximum_date ?? null;

  // (Re)initialize from the FRESH context DURING RENDER whenever the dialog
  // opens (or reopens). The prefill key binds to the context's data
  // timestamp: the fields are (re)applied only once fresh data for the
  // current target arrives — never from a stale cache, and never again
  // after the user edits (no fetch happens while the dialog stays open).
  // React re-renders with the new state before committing to the DOM, so
  // the first PAINTED frame of the form carries THIS invoice's values.
  const todayISO = new Date().toISOString().split('T')[0];
  const prefillKey = open && invoice && ctx && !contextQuery.isFetching
    ? `${invoice.id}:${contextQuery.dataUpdatedAt}`
    : null;
  const [appliedKey, setAppliedKey] = useState<string | null>(null);
  if (prefillKey !== appliedKey) {
    setAppliedKey(prefillKey);
    fieldErrors.reset();
    if (invoice && ctx) {
      setAmount(String(ctx.due));
      // Today clamped into the admissible window (presentational default —
      // the server revalidates the submitted date).
      setDate(minimumDate && maximumDate
        ? (todayISO < minimumDate ? minimumDate : todayISO > maximumDate ? maximumDate : todayISO)
        : todayISO);
      setBankId('');
      setModeId('');
    }
  }

  const bankAccounts = ctx?.accounts ?? [];
  const paymentModes = ctx?.payment_modes ?? [];
  const selectedBank = bankAccounts.find(b => b.id === bankId);
  const applicableModes = paymentModes.filter(m => m.bank_account_id === bankId);
  // A non-cash account with NO configured payment modes: the mode field
  // would otherwise be a required dropdown with nothing to select — guide
  // the user to add one instead (guidance also becomes the submit error).
  const noModesAvailable = !!selectedBank && !selectedBank.is_cash && applicableModes.length === 0;

  // ── Validation (per field; immediate feedback from the BACKEND
  //    constraints — the receive_payment / pay_purchase RPCs stay
  //    authoritative at submit time) ──
  const errors = {
    amount: (() => {
      const parsedAmount = Number(amount);
      if (!amount.trim() || isNaN(parsedAmount) || parsedAmount <= 0) return 'Enter an amount greater than zero.';
      if (maximumAmount !== null && parsedAmount > maximumAmount) return 'Amount cannot be greater than the balance due.';
      return null;
    })(),
    date: !date
      ? 'Date is required.'
      : (minimumDate && maximumDate && (date < minimumDate || date > maximumDate))
        ? `Payment date must be between ${minimumDate} and ${maximumDate}.`
        : null,
    account: !bankId ? 'Select an account.' : null,
    mode: selectedBank && !selectedBank.is_cash && !modeId
      ? (noModesAvailable ? 'Add a payment mode to this account first.' : 'Select a payment mode.')
      : null,
  };

  const handleSubmit = async () => {
    // Not allowed (no open year / empty window / cancelled / paid): the RPC
    // would reject the payment — the reason surfaces through the invoice
    // state and the submit button is disabled.
    if (!invoice || !ctx?.allowed) return;
    const parsedAmount = Number(amount);
    // Validate the complete form: show every error inline, focus the first
    // invalid field — no validation toast.
    fieldErrors.beginSubmit();
    if (Object.values(errors).some(Boolean)) { focusFirstInvalid(); return; }
    setSubmitting(true);
    try {
      if (isSale) {
        await receivePayment({
          saleId: invoice.id,
          amount: parsedAmount,
          date,
          bankAccountId: bankId,
          paymentModeId: modeId || null,
        });
      } else {
        await payPurchase({
          purchaseId: invoice.id,
          amount: parsedAmount,
          date,
          bankAccountId: bankId,
          paymentModeId: modeId || null,
        });
      }
      success('Success', isSale ? 'Payment received' : 'Payment made');
      onClose();
      // The payment is recorded in the OPEN year while the bill keeps its
      // own (possibly closed) year and its live paid/due moves. The new
      // cache architecture is FY-agnostic at the invalidation layer: the
      // helpers invalidate by query-key prefix (the paginated keys carry
      // their own {fy, search, cursor} filter state), so a single
      // invalidation per surface refreshes BOTH the bill's own year view
      // and the open-year view (deduplicated by TanStack).
      await Promise.all([
        isSale ? invalidateSales(undefined, invoice.id) : invalidatePurchases(undefined, invoice.id),
        invalidateAccountMoney(),
      ]);
    } catch (err: any) {
      error('Error', err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const notAllowedNotice = ctx && !ctx.allowed ? (REASON_NOTICES[ctx.reason ?? ''] ?? null) : null;
  // Summary numbers: the authoritative context values once loaded; the
  // invoice row's values serve as the pre-load placeholder.
  const summary = ctx ?? (invoice ? { total: invoice.total, paid: invoice.paid, due: invoice.due } : null);
  // While the authoritative context is unresolved the form's REAL structure
  // renders (labels, inputs, pickers — disabled) so the modal body never
  // collapses to a spinner line and back; the selects carry a "Loading…"
  // placeholder option until their data arrives.
  const ctxPending = contextQuery.isLoading || !ctx;

  return (
    <Modal
      isOpen={open && !!invoice}
      onClose={() => !submitting && onClose()}
      hideClose
      title={isSale ? 'Receive Payment' : 'Pay Party'}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSubmit} isLoading={submitting} disabled={!ctx?.allowed}>{isSale ? 'Receive Payment' : 'Pay Party'}</Button>
        </>
      }
    >
      {invoice && (
        <div className="space-y-4">
          {notAllowedNotice && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 text-xs text-amber-800">
              {notAllowedNotice}
            </div>
          )}
          <div className="bg-slate-50 rounded-lg border border-slate-200 px-4 py-3 flex justify-between text-xs">
            <div><p className="text-slate-400 mb-0.5">{isSale ? 'Invoice' : 'Bill No'}</p><p className="font-semibold text-slate-900">{invoice.billNumber}</p></div>
            <div className="text-right"><p className="text-slate-400 mb-0.5">{isSale ? 'Customer' : 'Party'}</p><p className="font-semibold text-slate-900">{invoice.partyName}</p></div>
          </div>
          {summary && (
            <div className="grid grid-cols-3 gap-2">
              <div className="bg-slate-50 rounded-lg p-2.5 text-center"><p className="text-[10px] text-slate-400 mb-1">Total</p><p className="text-xs font-semibold tabular-nums">{Number(summary.total).toFixed(2)} Rs.</p></div>
              <div className="bg-emerald-50 rounded-lg p-2.5 text-center border border-emerald-100"><p className="text-[10px] text-emerald-600 mb-1">{isSale ? 'Received' : 'Paid'}</p><p className="text-xs font-semibold text-emerald-800 tabular-nums">{Number(summary.paid).toFixed(2)} Rs.</p></div>
              <div className="bg-rose-50 rounded-lg p-2.5 text-center border border-rose-100"><p className="text-[10px] text-rose-600 mb-1">Due</p><p className="text-xs font-bold text-rose-800 tabular-nums">{Number(summary.due).toFixed(2)} Rs.</p></div>
            </div>
          )}
          {/* The form's real fields render immediately; only their VALUES
              wait for the authoritative context. */}
          <div className="space-y-3">
            {ctxPending && (
              <span className="sr-only" role="status">Loading payment details…</span>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount" required error={fieldErrors.show('amount', errors.amount)}>
                <MoneyInput value={amount} onBlur={() => fieldErrors.touch('amount')} onChange={setAmount} disabled={ctxPending} className="text-xs" />
              </Field>
              <Field label="Date" required error={fieldErrors.show('date', errors.date)}>
                <Input type="date" value={date} onChange={e => setDate(e.target.value)} onBlur={() => fieldErrors.touch('date')} min={minimumDate ?? undefined} max={maximumDate ?? undefined} disabled={ctxPending} className="text-xs" />
              </Field>
            </div>
            <Field label="Account" required error={fieldErrors.show('account', errors.account)}>
              <Select value={bankId} onChange={v => { setBankId(v); setModeId(''); }}
                disabled={ctxPending}
                options={ctxPending
                  ? [{ value: '', label: 'Loading…' }]
                  : [{ value: '', label: 'Select account' }, ...bankAccounts.map(b => ({ value: b.id, label: b.name + (b.is_cash ? ' (Cash)' : '') }))]} />
            </Field>
            {selectedBank && !selectedBank.is_cash && (
              <Field
                label="Payment Mode"
                required
                hint={noModesAvailable ? 'Add a payment mode to this account first.' : undefined}
                error={fieldErrors.show('mode', errors.mode)}
              >
                <Select value={modeId} onChange={v => setModeId(v)}
                  options={[{ value: '', label: 'Select mode' }, ...applicableModes.map(m => ({ value: m.id, label: m.name }))]} />
              </Field>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
