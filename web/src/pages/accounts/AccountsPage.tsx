// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useMemo, useState } from 'react';
import { apiFetch } from '@/platform/api/client';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useToast } from '@/components/ui/Toast';
import {
  BANK_ACCOUNTS_PATH,
  PAYMENT_MODES_PATH,
  bankAccountUpdatePath,
  paymentModeDeletePath,
} from '@fusion-one/core';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { Select } from '@/components/ui/Select';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import {
  Plus, Landmark, Banknote, X, Wallet,
  ArrowDownToLine, ArrowLeftRight, History,
  ArrowUpRight, ArrowDownLeft, AlertTriangle,
} from 'lucide-react';
import { cn } from '@/components/ui/utils';
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton';
import { MoneyInput } from '@/components/ui/MoneyInput';
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors';
import { DataTable } from '@/components/ui/tables';
import type { DataTableColumn } from '@/components/ui/tables';
import { ListPage } from '@/components/list-page/ListPage';
import { useInfiniteListPagination } from '@/components/list-page/use-list-pagination';
import { EditIconButton } from '@/components/ui/EditIconButton';
import {
  useBankAccounts,
  usePaymentModes,
  useAccountBalances,
  getTransactionLabel,
  getTransactionColor,
  clampToFinancialYear,
  formatINR,
  type BankAccountRow,
  type PaymentModeRow,
  type TransactionRow,
} from '@/features/accounts/api';
import { useAccountHistory } from '@/features/payments/api';
import { addFunds, transferFunds } from '@/features/accounts/mutations';
import { invalidateBanking, invalidateAccountFunds } from '@/features/invalidate';
import type { FYContext } from '@/features/financial-year/api';

/** Transaction history (modal) — the shared column model. Same cell renders
 *  on desktop and the mobile card layout. */
const HISTORY_COLUMNS: Array<DataTableColumn<TransactionRow>> = [
  {
    id: 'date',
    header: 'Date',
    mobile: 'meta',
    render: tx => <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">{tx.date}</span>,
  },
  {
    id: 'type',
    header: 'Type',
    mobile: 'identity',
    render: tx => {
      const colors = getTransactionColor(tx.reference_type, tx.type);
      return (
        <span className={cn('inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold', colors.badge)}>
          {tx.type === 'credit' ? <ArrowDownLeft className="h-2.5 w-2.5" /> : <ArrowUpRight className="h-2.5 w-2.5" />}
          {getTransactionLabel(tx.reference_type, tx.type)}
        </span>
      );
    },
  },
  {
    id: 'notes',
    header: 'Notes',
    cellClassName: 'max-w-[150px]',
    mobile: 'secondary',
    render: tx => <span className="block text-xs text-slate-500 truncate">{tx.notes || '—'}</span>,
  },
  {
    id: 'credit',
    header: 'Credit',
    align: 'right',
    cellClassName: 'text-right',
    mobile: 'amount',
    mobileLabel: 'Credit',
    render: tx => tx.type === 'credit'
      ? <span className="text-xs font-mono tabular-nums font-semibold text-emerald-700">{formatINR(Number(tx.amount))}</span>
      : <span className="text-xs font-mono tabular-nums text-slate-300">—</span>,
  },
  {
    id: 'debit',
    header: 'Debit',
    align: 'right',
    cellClassName: 'text-right',
    mobile: 'amount',
    mobileLabel: 'Debit',
    render: tx => tx.type === 'debit'
      ? <span className="text-xs font-mono tabular-nums font-semibold text-rose-600">{formatINR(Number(tx.amount))}</span>
      : <span className="text-xs font-mono tabular-nums text-slate-300">—</span>,
  },
];

/** One account card's placeholder — the loaded card's REAL structure with
 *  quiet value bars: icon tile + name + the balance line keep exact loaded
 *  geometry; the caption, action buttons and modes label render as real
 *  static chrome (buttons disabled). */
function AccountCardSkeleton() {
  // The pending card renders the REAL card structure with quiet placeholder
  // values: the icon-tile slot, the name, the balance value and the chip
  // cluster carry bars in their exact loaded geometry; the caption, the
  // action buttons and the modes label are static UI and render REAL (the
  // buttons disabled — never emph bars).
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3">
      {/* Top row: icon tile + name + caption */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2.5">
          <Skeleton className="w-9 h-9 rounded-lg" />
          <div className="space-y-1">
            <Skeleton className="h-3.5 w-24" />
            <p className="text-[10px] text-slate-400 mt-px">This FY balance</p>
          </div>
        </div>
      </div>
      {/* Balance value — one bar in the loaded text-2xl line's geometry. */}
      <div>
        <Skeleton className="h-8 w-32" />
      </div>
      {/* Action buttons — the REAL controls, disabled while the directory
          pends (a button is never an anonymous bar). */}
      <div className="flex items-center gap-1.5 pt-2 border-t border-slate-100">
        <button disabled className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-bold text-emerald-700 bg-emerald-50 rounded-md transition-colors border border-emerald-200 disabled:opacity-50 disabled:cursor-not-allowed">
          <ArrowDownToLine className="h-3 w-3" /> Add Funds
        </button>
        <button disabled className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-bold text-indigo-700 bg-indigo-50 rounded-md transition-colors border border-indigo-200 disabled:opacity-50 disabled:cursor-not-allowed">
          <ArrowLeftRight className="h-3 w-3" /> Transfer
        </button>
        <button disabled className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-bold text-slate-600 bg-slate-50 rounded-md transition-colors border border-slate-200 disabled:opacity-50 disabled:cursor-not-allowed">
          <History className="h-3 w-3" /> History
        </button>
      </div>
      {/* Payment Modes — real label; the chip cluster holds ONE quiet bar. */}
      <div className="pt-3 border-t border-slate-100">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">Payment Modes</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Skeleton className="h-[26px] w-44 rounded-md" />
        </div>
      </div>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
export default function AccountsPage() {
  const { fy, isHistorical } = useHistoricalFY();
  const { error, success } = useToast();
  // The backend-authoritative data architecture: the accounts SUMMARY
  // request carries no `fy` for normal operation (the backend resolves
  // the open year itself and echoes the resolved `FYContext`). Historical
  // mode is the explicit `?fy=<closed-fy-id>` URL parameter (the user's
  // read-only browse intent).
  //
  // Account money movements (add funds / transfers) post into the OPEN
  // year — the RPC requires status 'open'. In normal mode the resolved
  // FY echo IS the open year (its id/start_date/end_date drive the
  // mutation payloads + date clamps). Historical browse is read-only —
  // the open year is unavailable there, so the money actions stay disabled.
  const refreshAll = () => invalidateAccountFunds();

  // ── Account modal state ─────────────────────────────────────────────────
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<BankAccountRow | null>(null);
  const [accountNameInput, setAccountNameInput] = useState('');

  // ── Payment mode state ──────────────────────────────────────────────────
  const [isModeModalOpen, setIsModeModalOpen] = useState(false);
  const [activeBankId, setActiveBankId] = useState<string | null>(null);
  const [modeNameInput, setModeNameInput] = useState('');
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [modeToDelete, setModeToDelete] = useState<PaymentModeRow | null>(null);

  // ── Add Funds modal state ───────────────────────────────────────────────
  const [isAddFundsOpen, setIsAddFundsOpen] = useState(false);
  const [addFundsAccountId, setAddFundsAccountId] = useState('');
  const [addFundsAmount, setAddFundsAmount] = useState('');
  const [addFundsDate, setAddFundsDate] = useState('');
  const [addFundsNotes, setAddFundsNotes] = useState('');
  const [isAddFundsSaving, setIsAddFundsSaving] = useState(false);

  // ── Transfer modal state ────────────────────────────────────────────────
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [transferFromId, setTransferFromId] = useState('');
  const [transferToId, setTransferToId] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferDate, setTransferDate] = useState('');
  const [transferNotes, setTransferNotes] = useState('');
  const [isTransferSaving, setIsTransferSaving] = useState(false);

  // ── Transaction history modal state ─────────────────────────────────────
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [historyAccountId, setHistoryAccountId] = useState<string | null>(null);
  const [historyAccountName, setHistoryAccountName] = useState('');

  // ── Data fetching (shared cached banking queries + FY balances) ─────
  const accountsQuery = useBankAccounts();
  const modesQuery = usePaymentModes();
  const balancesQuery = useAccountBalances(fy);

  // The server-paginated account-history ledger (modal-scoped). The hook
  // is gated by the modal's open state + the selected account — no read
  // fires merely because the dialog component exists.
  const historyQuery = useAccountHistory(historyAccountId, fy, {
    enabled: isHistoryOpen && !!historyAccountId,
  });
  const historyRows = useMemo(
    () => historyQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [historyQuery.data],
  );
  const historyPagination = useInfiniteListPagination(historyQuery);

  const accounts = accountsQuery.data ?? [];
  const paymentModes = modesQuery.data ?? [];
  // The backend echoes the resolved FY in the summary response — use it
  // for the informational label + read-only mode + the open-year's date
  // bounds (the mutations' financial_year_id).
  const fyEcho: FYContext | null = balancesQuery.data?.fy ?? null;
  const balances = balancesQuery.data?.balances ?? {};
  // In normal mode the resolved FY IS the open year. Historical browse is
  // read-only — `openYear` stays null so the money actions stay disabled.
  const openYear: FYContext | null =
    !isHistorical && fyEcho && fyEcho.status === 'open' ? fyEcho : null;
  const isReadOnly = isHistorical || (fyEcho?.readOnly ?? false);
  // Loading gates — each region waits ONLY on the query that feeds it:
  // the card GRID on the accounts directory, the balance VALUES on the
  // FY-scoped fold, the mode chips on the modes read. The header, its
  // action buttons and the card containers are static UI and always
  // render. A pending balances query never counts as loaded for the
  // balances — a “0 Rs.” balance must never paint before the fold arrives.
  const accountsPending = accountsQuery.isLoading;
  const balancesPending = balancesQuery.isLoading || !fyEcho;
  const modesPending = modesQuery.isLoading;

  // Loading threshold: skeleton geometry renders immediately, shimmer only
  // starts if the wait becomes noticeable. Never delays data. (One gate for
  // the cards grid; the history modal's content uses the DataTable's own
  // skeleton rows in fill mode.)
  const cardsShimmering = useSkeletonDelay(accountsPending);

  // ═══ Account save/edit (existing) ═════════════════════════════════════
  // Inline field errors — the app-wide interaction model (untouched →
  // quiet, blurred → validate, Save → validate all + focus first invalid).
  const fieldErrors = useFieldErrors();

  const handleSaveAccount = async () => {
    fieldErrors.beginSubmit();
    if (!accountNameInput.trim()) { fieldErrors.touch('accountName'); focusFirstInvalid(); return; }
    try {
      if (editingAccount) {
        await apiFetch(bankAccountUpdatePath(editingAccount.id), {
          method: 'PUT',
          body: { name: accountNameInput },
        });
        success('Success', 'Account updated');
      } else {
        // The server provisions the account as non-cash (the product's only
        // creation path — cash accounts come from the store setup).
        await apiFetch(BANK_ACCOUNTS_PATH, {
          method: 'POST',
          body: { name: accountNameInput },
        });
        success('Success', 'Account created');
      }
      setIsAccountModalOpen(false);
      await invalidateBanking();
    } catch (err: any) { error('Error', err.message); }
  };

  // ═══ Payment mode save/delete (existing) ═══════════════════════════════
  const handleSaveMode = async () => {
    fieldErrors.beginSubmit();
    if (!modeNameInput.trim() || !activeBankId) { fieldErrors.touch('modeName'); focusFirstInvalid(); return; }
    try {
      await apiFetch(PAYMENT_MODES_PATH, {
        method: 'POST',
        body: { bank_account_id: activeBankId, name: modeNameInput },
      });
      success('Success', 'Mode added'); setIsModeModalOpen(false);
      await invalidateBanking();
    } catch (err: any) { error('Error', err.message); }
  };

  const handleDeleteMode = async (modeId: string) => {
    try {
      // 204 No Content on success.
      await apiFetch(paymentModeDeletePath(modeId), { method: 'DELETE' });
      success('Success', 'Mode removed');
      await invalidateBanking();
    } catch (err: any) { error('Error', err.message); }
  };

  // ═══ Add Funds ════════════════════════════════════════════════════════
  const openAddFunds = (preselectedAccountId?: string) => {
    if (!openYear) return;
    setAddFundsAccountId(preselectedAccountId || '');
    setAddFundsAmount('');
    setAddFundsDate(clampToFinancialYear(openYear));
    setAddFundsNotes('');
    setIsAddFundsOpen(true);
  };

  // ── Per-field errors for the Add Funds / Transfer dialogs (render scope,
  //    so the fields can display them inline) ──
  const addFundsAmt = Number(addFundsAmount);
  const addFundsErrors = {
    account: !addFundsAccountId ? 'Select an account.' : null,
    amount: !addFundsAmount || isNaN(addFundsAmt) || addFundsAmt <= 0 ? 'Enter an amount greater than zero.' : null,
    date: !addFundsDate ? 'Date is required.' : null,
  };
  const transferAmt = Number(transferAmount);
  const transferErrors = {
    from: !transferFromId ? 'Select a source account.' : null,
    to: !transferToId ? 'Select a destination account.' : null,
    amount: !transferAmount || isNaN(transferAmt) || transferAmt <= 0 ? 'Enter an amount greater than zero.' : null,
    date: !transferDate ? 'Date is required.' : null,
  };

  const handleAddFunds = async () => {
    if (!openYear) return;
    // Validate the complete form: show every error inline, focus the first
    // invalid field — no validation toast.
    fieldErrors.beginSubmit();
    if (Object.values(addFundsErrors).some(Boolean)) { focusFirstInvalid(); return; }
    const amt = Number(addFundsAmount);

    setIsAddFundsSaving(true);
    try {
      await addFunds({
        bank_account_id: addFundsAccountId,
        amount: amt,
        date: addFundsDate,
        notes: addFundsNotes,
        financial_year_id: openYear.id,
      });
      success('Success', 'Funds added successfully');
      setIsAddFundsOpen(false);
      await refreshAll();
    } catch (err: any) { error('Error', err.message); } finally { setIsAddFundsSaving(false); }
  };

  // ═══ Transfer Funds ═══════════════════════════════════════════════════
  const openTransfer = (preselectedFromId?: string) => {
    if (!openYear) return;
    setTransferFromId(preselectedFromId || '');
    setTransferToId('');
    setTransferAmount('');
    setTransferDate(clampToFinancialYear(openYear));
    setTransferNotes('');
    setIsTransferOpen(true);
  };

  const handleTransfer = async () => {
    if (!openYear) return;
    // Validate the complete form: show every error inline, focus the first
    // invalid field — no validation toast.
    fieldErrors.beginSubmit();
    if (Object.values(transferErrors).some(Boolean)) { focusFirstInvalid(); return; }
    const amt = Number(transferAmount);

    setIsTransferSaving(true);
    try {
      await transferFunds({
        from_bank_account_id: transferFromId,
        to_bank_account_id: transferToId,
        amount: amt,
        date: transferDate,
        notes: transferNotes,
        financial_year_id: openYear.id,
      });
      success('Success', 'Transfer completed successfully');
      setIsTransferOpen(false);
      await refreshAll();
    } catch (err: any) { error('Error', err.message); } finally { setIsTransferSaving(false); }
  };

  // ═══ Transaction History ══════════════════════════════════════════════
  const openHistory = (accountId: string, accountName: string) => {
    setHistoryAccountId(accountId);
    setHistoryAccountName(accountName);
    setIsHistoryOpen(true);
  };

  // ═══ Computed values for transfer source balance display ═══════════════
  const transferSourceBalance = transferFromId ? (balances[transferFromId] || 0) : null;

  return (
    <ListPage
      header={
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Accounts</h1>
          <p className="text-[11px] text-slate-400 mt-1">Bank accounts, balances, fund management and transactions</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Money movements post into the OPEN year and pick from the
              accounts directory — offered once both prerequisites resolve,
              disabled (with the notice below) otherwise. */}
          <Button size="sm" variant="outline" onClick={() => openAddFunds()} disabled={!openYear || accountsPending} className="gap-1.5 text-xs h-8 border-emerald-200 text-emerald-700 hover:bg-emerald-50 hover:border-emerald-300">
            <ArrowDownToLine className="h-3.5 w-3.5" /> Add Funds
          </Button>
          <Button size="sm" variant="outline" onClick={() => openTransfer()} disabled={!openYear || accountsPending} className="gap-1.5 text-xs h-8 border-indigo-200 text-indigo-700 hover:bg-indigo-50 hover:border-indigo-300">
            <ArrowLeftRight className="h-3.5 w-3.5" /> Transfer
          </Button>
          {!isReadOnly && (
            <Button size="sm" onClick={() => { setEditingAccount(null); setAccountNameInput(''); setIsAccountModalOpen(true); }} className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
              <Plus className="h-3.5 w-3.5" /> Add Account
            </Button>
          )}
        </div>
      </div>
      }
    >
      {/* Account Cards — the page's scrollable region (the list-page
          architecture: the header stays fixed, the cards scroll when
          they overflow the available space). */}
      {/* No open year: account activity cannot be recorded — the money
          actions stay disabled until a year is opened (or while a closed
          historical year is being browsed). Hidden while the resolved FY
          echo is still pending (no premature notice flash). */}
      {fyEcho && !openYear && (
        <div className="mb-4 flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5">
          <AlertTriangle className="h-4 w-4 text-amber-600 mt-px shrink-0" />
          <p className="text-xs text-amber-800">
            Account activity can only be recorded in the open financial year.
          </p>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
      {/* The grid waits ONLY on the accounts directory; each loaded card's
          balance value and mode chips skeletonize individually while their
          own queries pend. */}
      <div
        className={cn('grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4', cardsShimmering && 'skeleton-shimmer')}
        role={accountsPending ? 'status' : undefined}
        aria-live={accountsPending ? 'polite' : undefined}
        aria-busy={accountsPending || undefined}
      >
        {accountsPending && <span className="sr-only">Loading accounts…</span>}
        {accountsPending ? (
          [...Array(3)].map((_, i) => <AccountCardSkeleton key={i} />)
        ) : accounts.map(account => {
          const bal = balances[account.id] || 0;
          const modes = paymentModes.filter(m => m.bank_account_id === account.id);
          return (
            <div key={account.id} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3">
              {/* Top row: icon + name + edit */}
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-2.5">
                  <div className={cn('w-9 h-9 rounded-lg flex items-center justify-center shrink-0', account.is_cash ? 'bg-emerald-50' : 'bg-indigo-50')}>
                    {account.is_cash ? <Banknote className="h-5 w-5 text-emerald-600" /> : <Landmark className="h-5 w-5 text-indigo-600" />}
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-900">{account.name}</span>
                      {account.is_cash && <span className="text-[9px] font-bold uppercase tracking-wider text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded">Cash</span>}
                    </div>
                    <p className="text-[10px] text-slate-400 mt-px">This FY balance</p>
                  </div>
                </div>
                {!isReadOnly && !account.is_cash && (
                  <EditIconButton onClick={() => { setEditingAccount(account); setAccountNameInput(account.name); setIsAccountModalOpen(true); }} title="Edit account" />
                )}
              </div>

              {/* Balance — the FY-scoped fold's value; placeholder until
                  it resolves (a "0 Rs." balance must never paint early). */}
              <div>
                {balancesPending ? (
                  <Skeleton className="h-8 w-32" />
                ) : (
                  <>
                    <span className={cn('text-2xl font-semibold tracking-tight tabular-nums', bal < 0 ? 'text-rose-600' : 'text-slate-900')}>
                      {formatINR(bal)} Rs.
                    </span>
                    {bal < 0 && <span className="text-[10px] text-rose-500 ml-1">deficit</span>}
                  </>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-1.5 pt-2 border-t border-slate-100">
                <Tooltip label={openYear ? 'Add funds' : 'Account activity can only be recorded in the open financial year.'}>
                  {/* The span wrapper keeps the tooltip's hover target alive
                      while the button is disabled (disabled controls swallow
                      pointer events) — the explanation stays reachable. */}
                  <span className="inline-flex">
                    <button onClick={() => openAddFunds(account.id)} disabled={!openYear} className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-md transition-colors border border-emerald-200 disabled:opacity-50 disabled:cursor-not-allowed">
                      <ArrowDownToLine className="h-3 w-3" /> Add Funds
                    </button>
                  </span>
                </Tooltip>
                <Tooltip label={openYear ? 'Transfer funds' : 'Account activity can only be recorded in the open financial year.'}>
                  <span className="inline-flex">
                    <button onClick={() => openTransfer(account.id)} disabled={!openYear} className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-md transition-colors border border-indigo-200 disabled:opacity-50 disabled:cursor-not-allowed">
                      <ArrowLeftRight className="h-3 w-3" /> Transfer
                    </button>
                  </span>
                </Tooltip>
                <button onClick={() => openHistory(account.id, account.name)} className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-bold text-slate-600 bg-slate-50 hover:bg-slate-100 rounded-md transition-colors border border-slate-200">
                  <History className="h-3 w-3" /> History
                </button>
              </div>

              {/* Payment Modes (non-cash only) */}
              {!account.is_cash && (
                <div className="pt-3 border-t border-slate-100">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">Payment Modes</span>
                    {!isReadOnly && <button onClick={() => { setActiveBankId(account.id); setModeNameInput(''); setIsModeModalOpen(true); }} className="text-[10px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5 transition-colors"><Plus className="h-2.5 w-2.5" /> Add</button>}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {modesPending ? (
                      <Skeleton className="h-[26px] w-44 rounded-md" />
                    ) : modes.map(m => (
                      <div key={m.id} className="inline-flex items-center gap-1 bg-slate-50 text-slate-700 px-2 py-1 rounded-md text-[11px] font-medium border border-slate-200">
                        <Wallet className="h-3 w-3 text-slate-400" />{m.name}
                        {!isReadOnly && <button onClick={() => { setModeToDelete(m); setIsDeleteConfirmOpen(true); }} className="text-slate-400 hover:text-rose-600 ml-0.5 transition-colors"><X className="h-3 w-3" /></button>}
                      </div>
                    ))}
                    {modes.length === 0 && <span className="text-[11px] text-slate-400 italic">No modes added</span>}
                  </div>
                </div>
              )}
              {account.is_cash && (
                <p className="text-[11px] text-slate-400 pt-2 border-t border-slate-100">Cash — no payment modes needed.</p>
              )}
            </div>
          );
        })}
      </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════
           MODALS
           ═══════════════════════════════════════════════════════════════════ */}

      {/* ── Account Add/Edit Modal (existing) ─────────────────── */}
      <Modal isOpen={isAccountModalOpen} onClose={() => setIsAccountModalOpen(false)} title={editingAccount ? 'Edit Account' : 'Add Bank Account'}
      hideClose
        footer={<><Button variant="outline" onClick={() => setIsAccountModalOpen(false)}>Cancel</Button><Button onClick={handleSaveAccount}>Save</Button></>}>
        <div className="space-y-1"><label className="text-xs font-medium text-slate-600">Account Name</label><Input placeholder="e.g. HDFC Current Account" value={accountNameInput} onBlur={() => fieldErrors.touch('accountName')} onChange={e => setAccountNameInput(e.target.value)} autoFocus className="text-xs" />
        {fieldErrors.show('accountName', accountNameInput.trim() ? null : 'Account name is required.') && (
          <p role="alert" className="text-[10px] font-medium text-rose-600">Account name is required.</p>
        )}</div>
      </Modal>

      {/* ── Payment Mode Modal (existing) ─────────────────────── */}
      <Modal isOpen={isModeModalOpen} onClose={() => setIsModeModalOpen(false)} title="Add Payment Mode"
      hideClose
        footer={<><Button variant="outline" onClick={() => setIsModeModalOpen(false)}>Cancel</Button><Button onClick={handleSaveMode}>Save</Button></>}>
        <div className="space-y-3">
          <div className="space-y-1"><label className="text-xs font-medium text-slate-600">Mode Name</label><Input placeholder="e.g. UPI, Card, Bank Transfer" value={modeNameInput} onBlur={() => fieldErrors.touch('modeName')} onChange={e => setModeNameInput(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleSaveMode()} autoFocus className="text-xs" />
          {fieldErrors.show('modeName', modeNameInput.trim() ? null : 'Mode name is required.') && (
            <p role="alert" className="text-[10px] font-medium text-rose-600">Mode name is required.</p>
          )}</div>
          <p className="text-xs text-slate-400">Payment modes help track where money comes from within this account.</p>
        </div>
      </Modal>

      {/* ── Delete mode confirm (existing) ────────────────────── */}
      <ConfirmDialog isOpen={isDeleteConfirmOpen} onClose={() => { setIsDeleteConfirmOpen(false); setModeToDelete(null); }} title="Remove Payment Mode"
        onConfirm={async () => { if (modeToDelete) { await handleDeleteMode(modeToDelete.id); setIsDeleteConfirmOpen(false); setModeToDelete(null); } }}
        confirmText="Remove" isDestructive description={`Remove '${modeToDelete?.name}'?`} />

      {/* ── Add Funds Modal ───────────────────────────────────── */}
      <Modal
        isOpen={isAddFundsOpen}
        onClose={() => !isAddFundsSaving && setIsAddFundsOpen(false)}
        title="Add Funds"
        hideClose
        description="Add money to an account in the open financial year."
        footer={
          <>
            <Button variant="outline" onClick={() => setIsAddFundsOpen(false)} disabled={isAddFundsSaving}>Cancel</Button>
            <Button onClick={handleAddFunds} isLoading={isAddFundsSaving} className="bg-emerald-600 hover:bg-emerald-700">Add Funds</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-600">Account *</label>
            <Select
              value={addFundsAccountId}
              onChange={v => setAddFundsAccountId(v)}
              error={!!fieldErrors.show('addFundsAccount', addFundsErrors.account)}
              options={[{ value: '', label: 'Select account' }, ...accounts.map(a => ({ value: a.id, label: `${a.name}${a.is_cash ? ' (Cash)' : ''}` }))]}
            />
            {fieldErrors.show('addFundsAccount', addFundsErrors.account) && (
              <p role="alert" className="text-[10px] font-medium text-rose-600">{addFundsErrors.account}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600">Amount *</label>
              <MoneyInput value={addFundsAmount} onBlur={() => fieldErrors.touch('addFundsAmount')} onChange={setAddFundsAmount} error={!!fieldErrors.show('addFundsAmount', addFundsErrors.amount)} placeholder="0.00" className="text-xs" />
              {fieldErrors.show('addFundsAmount', addFundsErrors.amount) && (
                <p role="alert" className="text-[10px] font-medium text-rose-600">{addFundsErrors.amount}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600">Date *</label>
              <Input type="date" value={addFundsDate} onBlur={() => fieldErrors.touch('addFundsDate')} onChange={e => setAddFundsDate(e.target.value)} error={!!fieldErrors.show('addFundsDate', addFundsErrors.date)} min={openYear?.start_date} max={openYear?.end_date} className="text-xs" />
              {fieldErrors.show('addFundsDate', addFundsErrors.date) && (
                <p role="alert" className="text-[10px] font-medium text-rose-600">{addFundsErrors.date}</p>
              )}
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-600">Notes <span className="text-slate-400">(optional)</span></label>
            <Textarea placeholder="e.g. Opening balance, cash deposit, etc." value={addFundsNotes} onChange={e => setAddFundsNotes(e.target.value)} rows={2} className="text-xs resize-none" />
          </div>
        </div>
      </Modal>

      {/* ── Transfer Funds Modal ──────────────────────────────── */}
      <Modal
        isOpen={isTransferOpen}
        onClose={() => !isTransferSaving && setIsTransferOpen(false)}
        title="Transfer Funds"
        hideClose
        description="Move money between accounts within the open financial year."
        footer={
          <>
            <Button variant="outline" onClick={() => setIsTransferOpen(false)} disabled={isTransferSaving}>Cancel</Button>
            <Button onClick={handleTransfer} isLoading={isTransferSaving}>Transfer</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600">From Account *</label>
              <Select
                value={transferFromId}
                onChange={v => { setTransferFromId(v); if (v === transferToId) setTransferToId(''); }}
                error={!!fieldErrors.show('transferFrom', transferErrors.from)}
                options={[{ value: '', label: 'Select source' }, ...accounts.map(a => ({ value: a.id, label: `${a.name}${a.is_cash ? ' (Cash)' : ''}` }))]}
              />
              {fieldErrors.show('transferFrom', transferErrors.from) && (
                <p role="alert" className="text-[10px] font-medium text-rose-600">{transferErrors.from}</p>
              )}
              {transferSourceBalance !== null && (
                <p className="text-[10px] text-slate-500 mt-1">
                  Balance: <span className={cn('font-semibold font-mono', transferSourceBalance < 0 ? 'text-rose-600' : 'text-emerald-700')}>{formatINR(transferSourceBalance)} Rs.</span>
                </p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600">To Account *</label>
              <Select
                value={transferToId}
                onChange={v => setTransferToId(v)}
                error={!!fieldErrors.show('transferTo', transferErrors.to)}
                options={[{ value: '', label: 'Select destination' }, ...accounts.filter(a => a.id !== transferFromId).map(a => ({ value: a.id, label: `${a.name}${a.is_cash ? ' (Cash)' : ''}` }))]}
              />
              {fieldErrors.show('transferTo', transferErrors.to) && (
                <p role="alert" className="text-[10px] font-medium text-rose-600">{transferErrors.to}</p>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600">Amount *</label>
              <MoneyInput value={transferAmount} onBlur={() => fieldErrors.touch('transferAmount')} onChange={setTransferAmount} error={!!fieldErrors.show('transferAmount', transferErrors.amount)} placeholder="0.00" className="text-xs" />
              {fieldErrors.show('transferAmount', transferErrors.amount) && (
                <p role="alert" className="text-[10px] font-medium text-rose-600">{transferErrors.amount}</p>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600">Date *</label>
              <Input type="date" value={transferDate} onBlur={() => fieldErrors.touch('transferDate')} onChange={e => setTransferDate(e.target.value)} error={!!fieldErrors.show('transferDate', transferErrors.date)} min={openYear?.start_date} max={openYear?.end_date} className="text-xs" />
              {fieldErrors.show('transferDate', transferErrors.date) && (
                <p role="alert" className="text-[10px] font-medium text-rose-600">{transferErrors.date}</p>
              )}
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-600">Notes <span className="text-slate-400">(optional)</span></label>
            <Textarea placeholder="e.g. Cash deposit to bank" value={transferNotes} onChange={e => setTransferNotes(e.target.value)} rows={2} className="text-xs resize-none" />
          </div>
        </div>
      </Modal>

      {/* ── Transaction History Modal ─────────────────────────── */}
      <Modal
        isOpen={isHistoryOpen}
        onClose={() => { setIsHistoryOpen(false); setHistoryAccountId(null); }}
        title={`Transactions — ${historyAccountName}`}
        description={fyEcho?.label ? fyEcho.label : ''}
        className="max-w-2xl"
        bodyClassName="flex flex-col overflow-hidden"
      >
        {/* The DataTable owns every state in fill mode: the geometry-matched
            skeleton rows while the first page loads, the empty message, the
            first-load error + retry (via the pagination contract), and the
            scroll-to-load status tail for further pages. The Modal body is a
            non-scrolling flex column so the table's own viewport is the one
            scroll region (no nested scrolling). */}
        <DataTable
          columns={HISTORY_COLUMNS}
          rows={historyRows}
          rowKey={tx => tx.id}
          loading={historyQuery.isLoading}
          minWidth="min-w-[520px]"
          emptyMessage="No transactions found for this account in the selected financial year."
          className="rounded-none border-0"
          fill
          pagination={historyPagination}
        />
      </Modal>
    </ListPage>
  );
}
