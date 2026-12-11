// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useInvoiceQuickActions } from '@/features/invoice/useInvoiceQuickActions';
import { Button } from '@/components/ui/Button';
import { ActionMenu } from '@/components/ui/ActionMenu';
import type { ActionMenuItem } from '@/components/ui/ActionMenu';
import { PaymentDialog } from '@/components/payments/PaymentDialog';
import type { PaymentDialogInvoice } from '@/components/payments/PaymentDialog';
import { Plus, FileDown, Share2, MessageCircle, Printer, Wallet } from 'lucide-react';
import { ViewButton } from '@/components/ui/ViewButton';
import { DataTable, TableSearchInput, RowActions } from '@/components/ui/tables';
import type { DataTableColumn } from '@/components/ui/tables';
import { ListPage } from '@/components/list-page/ListPage';
import { useInfiniteListPagination } from '@/components/list-page/use-list-pagination';
import { useDebouncedValue } from '@/components/list-page/use-debounced-value';
import { usePurchasesPage } from '@/features/purchases/api';

export default function PurchasesPage() {
  const navigate = useNavigate();
  const { fy, isHistorical } = useHistoricalFY();

  // Server-side search: the input is immediate; the query receives the
  // debounced value (one paginated request per pause, not per keystroke).
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 300);

  // Pay Party — the shared payment dialog (also used by the detail page);
  // opened from the row's ⋮ menu.
  const [payTarget, setPayTarget] = useState<PaymentDialogInvoice | null>(null);
  const [isPayOpen, setIsPayOpen] = useState(false);

  const openPay = (purchase: any) => {
    setPayTarget({ id: purchase.id, billNumber: purchase.bill_number, partyName: purchase.parties?.name ?? null, total: Number(purchase.total), paid: Number(purchase.paid), due: Number(purchase.due), date: purchase.date, status: purchase.status, financialYearId: purchase.financial_year_id });
    setIsPayOpen(true);
  };

  // The bounded, server-paginated purchases list. `fy` is the explicit
  // historical context (null for normal operation — the backend resolves the
  // open year).
  const purchasesQuery = usePurchasesPage(fy, debouncedSearch);
  const purchases = useMemo(
    () => purchasesQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [purchasesQuery.data],
  );
  // The backend echoes the resolved FY in every page response — use the
  // first page's echo for the informational label + read-only mode.
  const fyEcho = purchasesQuery.data?.pages[0]?.fy;
  const isReadOnly = isHistorical || (fyEcho?.readOnly ?? false);
  const fyLabel = fyEcho?.label;

  const pagination = useInfiniteListPagination(purchasesQuery);
  const rowsLoading = purchasesQuery.isLoading;

  // Direct row quick actions — one shared behavior layer for every list
  // (savePdf / shareViaWhatsApp / share / print). They execute directly
  // against the row's invoice and never route through the detail page.
  const quickActions = useInvoiceQuickActions();

  // Table columns — one definition drives the desktop table and the mobile
  // cards (same renders, re-laid-out). Each render keeps the exact cell
  // typography the hand-rolled table had.
  const columns: DataTableColumn<any>[] = [
    {
      id: 'date',
      header: 'Date',
      mobile: 'meta',
      render: (p: any) => <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">{p.date}</span>,
    },
    {
      id: 'bill',
      header: 'Bill No',
      mobile: 'identity',
      render: (p: any) => <span className="text-xs font-semibold text-indigo-700 tabular-nums">{p.bill_number}</span>,
    },
    {
      id: 'party',
      header: 'Party',
      mobile: 'secondary',
      cellClassName: 'max-w-[220px]',
      render: (p: any) => <span className="block truncate text-xs font-medium text-slate-800">{p.parties?.name || '—'}</span>,
    },
    {
      id: 'total',
      header: 'Total',
      align: 'right',
      mobile: 'amount',
      mobileLabel: 'Total',
      cellClassName: 'text-right',
      render: (p: any) => <span className="text-xs font-semibold text-slate-900 tabular-nums">{Number(p.total).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>,
    },
    {
      id: 'due',
      header: 'Due',
      align: 'right',
      mobile: 'amount',
      mobileLabel: 'Due',
      cellClassName: 'text-right',
      render: (p: any) => Number(p.due) > 0
        ? <span className="text-xs font-semibold tabular-nums text-rose-600">{Number(p.due).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>
        : <span className="text-xs font-semibold text-slate-300" aria-label="Nothing outstanding">—</span>,
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      mobile: 'actions',
      render: (p: any) => {
        // Collecting is decoupled from the working year: an active bill with a
        // due is payable from ANY year view — the payment itself is recorded
        // in the OPEN year (cross-year payment, 0023). Hidden in historical
        // mode (read-only browse). CANCELLED bills are never payable — the
        // pay_purchase RPC rejects them.
        const isCancelled = p.status === 'cancelled';
        const canPay = !isHistorical && !isCancelled && Number(p.due) > 0;
        // One menu per row — items execute directly against the row's
        // invoice. VIEW is the only detail navigation; the payment
        // action lives here, not on the row.
        const menuItems: ActionMenuItem[] = [];
        if (canPay) {
          menuItems.push({ icon: Wallet, label: 'Pay Party', onClick: () => openPay(p) });
        }
        menuItems.push(
          { icon: FileDown, label: 'Save PDF', onClick: () => void quickActions.savePdf({ invoiceId: p.id, invoiceType: 'purchase', billNumber: p.bill_number }) },
          { icon: MessageCircle, label: 'Share via WhatsApp', onClick: () => void quickActions.shareViaWhatsApp({ invoiceId: p.id, invoiceType: 'purchase', billNumber: p.bill_number }) },
          { icon: Share2, label: 'Share', onClick: () => void quickActions.share({ invoiceId: p.id, invoiceType: 'purchase', billNumber: p.bill_number }) },
          { icon: Printer, label: 'Print', onClick: () => void quickActions.print({ invoiceId: p.id, invoiceType: 'purchase', billNumber: p.bill_number }) },
        );
        // Stable action area — a fixed, non-shrinking group at the row's
        // right edge: [VIEW][⋮]. VIEW is the only detail navigation;
        // invoice content never navigates and always yields space first.
        return (
          <RowActions>
            <ViewButton onClick={() => navigate(`/purchases/${p.id}`)} />
            <ActionMenu items={menuItems} />
          </RowActions>
        );
      },
    },
  ];

  return (
    <ListPage
      header={
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Purchases</h1>
            <p className="text-[11px] text-slate-400 mt-1">{fyLabel ? `${fyLabel} · purchase bills and supplier payments` : 'Purchase bills and supplier payments'}</p>
          </div>
          {/* The action is real from frame 1 — disabled only in historical
              (read-only) mode, never while a year "resolves" (the backend
              resolves it; there is no FY discovery gate). */}
          {!isReadOnly && (
            <Button size="sm" onClick={() => navigate('/purchases/new')} className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
              <Plus className="h-3.5 w-3.5" /> New Purchase
            </Button>
          )}
        </div>
      }
    >
      <DataTable
        columns={columns}
        rows={purchases}
        rowKey={p => p.id}
        loading={rowsLoading}
        emptyMessage="No purchases found."
        toolbar={<TableSearchInput value={searchInput} onChange={setSearchInput} placeholder="Search bills or parties…" />}
        fill
        pagination={pagination}
      />

      {/* Pay Party — the shared payment dialog (same one the detail page uses) */}
      <PaymentDialog open={isPayOpen} onClose={() => setIsPayOpen(false)} invoiceType="purchase" invoice={payTarget} />
    </ListPage>
  );
}
