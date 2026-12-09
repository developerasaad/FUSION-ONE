// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useMemo, useState } from 'react';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useNavigate, useLocation, useSearchParams } from 'react-router';
import { Receipt } from 'lucide-react';
import { cn } from '@/components/ui/utils';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { Skeleton, Spinner } from '@/components/ui/Skeleton';
import { DataTable, TableSearchInput } from '@/components/ui/tables';
import type { DataTableColumn } from '@/components/ui/tables';
import { ListPage } from '@/components/list-page/ListPage';
import { useInfiniteListPagination } from '@/components/list-page/use-list-pagination';
import { useDebouncedValue } from '@/components/list-page/use-debounced-value';
import { useToast } from '@/components/ui/Toast';
import { Tooltip } from '@/components/ui/Tooltip';
import { sendPaymentInReceipt, sendPaymentOutReceipt } from '@/platform/messaging/http';
import { useManualMessageSend } from '@/features/messaging/useManualMessageSend';
import { friendlySendFailure } from '@/features/messaging/whatsappErrors';
import { usePaymentsRegister } from '@/features/payments/api';

/** Shared column geometry — identical widths on both tabs so switching never
 *  shifts column boundaries. The last column carries the Send Receipt action
 *  (wide enough for the full action label at the table's minimum width). */
const COLUMN_WIDTHS = ['w-[13%]', 'w-[22%]', 'w-[19%]', 'w-[15%]', 'w-[15%]', 'w-[16%]'] as const

function PaymentsContent() {
  const navigate = useNavigate(); const pathname = useLocation().pathname; const [searchParams] = useSearchParams();
  const { fy, isHistorical } = useHistoricalFY();
  // Server-side search: the input is immediate; the query receives the
  // debounced value (one paginated request per pause, not per keystroke).
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 300);
  const [activeTab, setActiveTab] = useState<'in' | 'out'>(searchParams.get('tab') === 'out' ? 'out' : 'in');
  const { error } = useToast();

  // The payment whose receipt is currently being sent (row-level loading
  // state; the backend's one-job-per-payment guard makes double-clicks
  // harmless).
  const [sendingReceiptId, setSendingReceiptId] = useState<string | null>(null);

  const handleTabChange = (tab: 'in' | 'out') => {
    setActiveTab(tab);
    const params = new URLSearchParams(searchParams);
    params.set('tab', tab);
    navigate(`${pathname}?${params.toString()}`, { replace: true });
  };

  // The bounded, server-paginated payments register for the active
  // direction. `fy` is the explicit historical context (null for normal
  // operation — the backend resolves the open year). The query key owns
  // reset semantics: a changed tab/search/fy is a fresh query that starts
  // at the first page, so results from an old query can never be appended
  // to a new one.
  const paymentsQuery = usePaymentsRegister(activeTab, fy, debouncedSearch);
  const rows = useMemo(
    () => paymentsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [paymentsQuery.data],
  );
  // The backend echoes the resolved FY in every page response — use the
  // first page's echo for the informational label + read-only mode.
  const fyEcho = paymentsQuery.data?.pages[0]?.fy;
  const isReadOnly = isHistorical || (fyEcho?.readOnly ?? false);
  const fyLabel = fyEcho?.label;
  const isIn = activeTab === 'in';

  const pagination = useInfiniteListPagination(paymentsQuery);
  const rowsLoading = paymentsQuery.isLoading;

  // ── Send Receipt (manual only — never automatic after payment creation).
  // The ONE manual-send contract (P10 / Phase 5): the durable 202 intent is
  // NOT success — the neutral "Sending…" feedback attaches to the job
  // (creating it or re-using the existing in-flight one) and the truthful
  // terminal outcome arrives through the observation. A send failure NEVER
  // affects the recorded payment itself.
  const receiptSend = useManualMessageSend('Payment receipt');
  const handleSendReceipt = async (paymentId: string) => {
    if (sendingReceiptId) return;
    setSendingReceiptId(paymentId);
    try {
      await receiptSend.send(
        () => (isIn ? sendPaymentInReceipt(paymentId) : sendPaymentOutReceipt(paymentId)),
        { target: { refType: isIn ? 'payment_in' : 'payment_out', refId: paymentId } },
      );
    } catch (cause) {
      error('Receipt failed', friendlySendFailure(cause, 'Unable to send the receipt.'));
    } finally {
      setSendingReceiptId(null);
    }
  };

  // ── Toolbar — server-side text search only (no client-side party filter:
  //    the register endpoint takes `direction`, `fy`, `search` and the
  //    cursor — a party picker is not part of the server contract).
  const toolbar = (
    <TableSearchInput value={searchInput} onChange={setSearchInput} placeholder="Search by party or bill number" />
  );

  // Skeleton reserve matching the Send Receipt button (a single h-7 button
  // in the base placeholder tone — interactive-looking chrome never gets a
  // stronger surface).
  const actionReserve = <Skeleton className="h-7 w-24 rounded-md" />;

  const columns: Array<DataTableColumn<any>> = [
    {
      id: 'date',
      header: 'Date',
      width: COLUMN_WIDTHS[0],
      mobile: 'meta',
      render: p => <span className="text-xs leading-5 text-slate-500 tabular-nums whitespace-nowrap">{p.date}</span>,
    },
    {
      id: 'party',
      header: 'Party',
      width: COLUMN_WIDTHS[1],
      cellClassName: 'max-w-[220px]',
      mobile: 'identity',
      skeletonLines: 2,
      render: p => (
        <Tooltip label={p.parties?.name || '—'} whenTruncated>
          <span className="block truncate text-xs leading-5 font-medium text-slate-900">
            {p.parties?.name || '—'}
          </span>
        </Tooltip>
      ),
    },
    {
      id: 'bill',
      header: isIn ? 'Sale Bill' : 'Purchase Bill',
      width: COLUMN_WIDTHS[2],
      mobile: 'secondary',
      render: p => (isIn ? p.sales?.bill_number : p.purchases?.bill_number) ? (
        <span className={cn('inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border leading-4', isIn ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-indigo-50 text-indigo-700 border-indigo-200')}>
          {isIn ? p.sales.bill_number : p.purchases.bill_number}
        </span>
      ) : <span className="text-slate-300">—</span>,
    },
    {
      id: 'amount',
      header: isIn ? 'Received' : 'Paid',
      align: 'right',
      width: COLUMN_WIDTHS[3],
      cellClassName: 'text-right',
      mobile: 'amount',
      mobileLabel: isIn ? 'Received' : 'Paid',
      render: p => (
        <span className={cn('text-xs leading-5 font-semibold tabular-nums whitespace-nowrap', isIn ? 'text-emerald-700' : 'text-rose-600')}>
          {isIn ? '+' : '-'}{Number(p.amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      id: 'account',
      header: 'Account / Mode',
      width: COLUMN_WIDTHS[4],
      mobile: 'secondary',
      skeletonLines: 2,
      render: p => (
        <div className="min-w-0">
          <Tooltip label={p.bank_accounts?.name || '—'} whenTruncated>
            <div className="text-xs leading-5 font-medium text-slate-700 truncate">{p.bank_accounts?.name || '—'}</div>
          </Tooltip>
          {/* Reserved mode line — every row keeps the same height on both
              tabs even when the mode is not set. */}
          <Tooltip label={p.payment_modes?.name || '—'} whenTruncated>
            <div className="text-[11px] leading-4 text-slate-400 truncate">{p.payment_modes?.name || '\u00A0'}</div>
          </Tooltip>
        </div>
      ),
    },
    {
      id: 'receipt',
      align: 'center',
      width: COLUMN_WIDTHS[5],
      cellClassName: 'text-center',
      mobile: 'actions',
      render: p => (
        <Tooltip
          label={
            isReadOnly
              ? 'Receipts cannot be sent while browsing a closed financial year.'
              : "Send this payment's receipt on WhatsApp"
          }
        >
          {/* The span wrapper keeps the tooltip's hover target alive while
              the button itself is disabled (disabled controls swallow
              pointer events) — the explanation stays reachable. */}
          <span className="inline-flex">
            <button
              type="button"
              onClick={() => handleSendReceipt(p.id)}
              disabled={sendingReceiptId !== null || isReadOnly}
              aria-label={`Send receipt for ${p.parties?.name ?? 'payment'}`}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-slate-300 bg-white text-[10px] font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-800 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sendingReceiptId === p.id
                ? <Spinner size="xs" className="shrink-0 border-slate-500 border-t-transparent" />
                : <Receipt className="h-3 w-3 shrink-0" aria-hidden />}
              {sendingReceiptId === p.id ? 'Sending…' : 'Send Receipt'}
            </button>
          </span>
        </Tooltip>
      ),
    },
  ];

  return (
    <ListPage
      header={
        <div>
          <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Payments</h1>
          <p className="text-[11px] text-slate-400 mt-1">{fyLabel ? `${fyLabel} · received and made payments` : 'Received and made payments'}</p>
        </div>
      }
    >
      {/* Payments In / Out — the application's ONE segmented tab selector
          (the shared primitive, same visual language used by Settings).
          Tabs are static UI: the REAL control renders from frame 1, the
          active tab is preserved, and only the rows below wait for data. */}
      <SegmentedTabs
        className="shrink-0"
        tabs={[
          { value: 'in' as const, label: 'Payments In' },
          { value: 'out' as const, label: 'Payments Out' },
        ]}
        value={activeTab}
        onChange={handleTabChange}
        aria-label="Payment direction"
      />

      {/* fixed + shared column widths: the Payments In and Payments Out tabs
          render with identical geometry (auto layout resized every column per
          tab data, shifting the list on each switch). */}
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={p => p.id}
        loading={rowsLoading}
        skeletonRows={6}
        fixed
        minWidth="min-w-[880px]"
        toolbar={toolbar}
        emptyMessage={`No ${activeTab === 'in' ? 'received' : 'made'} payments found.`}
        actionReserve={actionReserve}
        fill
        pagination={pagination}
      />
    </ListPage>
  );
}

// The page IS the content — nothing in this tree suspends (react-router's
// useSearchParams resolves synchronously), so no Suspense boundary and no
// page-level fallback skeleton: the page shell renders immediately and the
// rows own the loading state.
export default PaymentsContent;
