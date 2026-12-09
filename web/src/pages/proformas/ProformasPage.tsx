// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useInvoiceQuickActions } from '@/features/invoice/useInvoiceQuickActions';
import { Button } from '@/components/ui/Button';
import { ActionMenu } from '@/components/ui/ActionMenu';
import { Plus, FileDown, Share2, MessageCircle, Printer, Pencil } from 'lucide-react';
import { cn } from '@/components/ui/utils';
import { ViewButton } from '@/components/ui/ViewButton';
import { DataTable, TableSearchInput, RowActions } from '@/components/ui/tables';
import type { DataTableColumn } from '@/components/ui/tables';
import { ListPage } from '@/components/list-page/ListPage';
import { useInfiniteListPagination } from '@/components/list-page/use-list-pagination';
import { useDebouncedValue } from '@/components/list-page/use-debounced-value';
import { useProformasPage } from '@/features/proformas/api';

export default function ProformasPage() {
  const navigate = useNavigate();
  const { fy, isHistorical } = useHistoricalFY();

  // Server-side search: the input is immediate; the query receives the
  // debounced value (one paginated request per pause, not per keystroke).
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 300);

  // The bounded, server-paginated proformas list. `fy` is the explicit
  // historical context (null for normal operation — the backend resolves
  // the open year).
  const proformasQuery = useProformasPage(fy, debouncedSearch);
  const proformas = useMemo(
    () => proformasQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [proformasQuery.data],
  );
  // The backend echoes the resolved FY in every page response — use the
  // first page's echo for the informational label + read-only mode.
  const fyEcho = proformasQuery.data?.pages[0]?.fy;
  const isReadOnly = isHistorical || (fyEcho?.readOnly ?? false);
  const fyLabel = fyEcho?.label;

  const pagination = useInfiniteListPagination(proformasQuery);
  const rowsLoading = proformasQuery.isLoading;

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
      header: 'Proforma No',
      mobile: 'identity',
      render: (p: any) => <span className="text-xs font-semibold text-indigo-700 tabular-nums">{p.bill_number}</span>,
    },
    {
      id: 'customer',
      header: 'Customer',
      mobile: 'secondary',
      cellClassName: 'max-w-[220px]',
      render: (p: any) => <span className="block truncate text-xs font-medium text-slate-800">{p.parties?.name || '—'}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      mobile: 'meta',
      render: (p: any) => (
        <span className={cn('px-2 py-0.5 rounded text-[10px] uppercase font-bold tracking-wider',
          p.status === 'converted' ? 'bg-emerald-100 text-emerald-800' :
          p.status === 'void' ? 'bg-rose-100 text-rose-800' : 'bg-slate-100 text-slate-700')}>
          {p.status}
        </span>
      ),
    },
    {
      id: 'total',
      header: 'Total',
      align: 'right',
      mobile: 'amount',
      mobileLabel: 'Total',
      cellClassName: 'text-right',
      render: (p: any) => <span className="text-xs font-semibold text-slate-900 tabular-nums">{Number(p.final_total).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>,
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      mobile: 'actions',
      render: (p: any) => {
        // Stable action area — fixed, non-shrinking, at the row's
        // right edge: [VIEW][⋮]. VIEW is the only detail
        // navigation. Proformas are not payable, so the menu
        // holds only the actions that genuinely apply.
        return (
          <RowActions>
            <ViewButton onClick={() => navigate(`/proformas/${p.id}`)} />
            <ActionMenu items={[
              ...(p.status === 'active' && !isReadOnly
                ? [{ icon: Pencil, label: 'Edit', onClick: () => navigate(`/proformas/${p.id}/edit`) }]
                : []),
              { icon: FileDown, label: 'Save PDF', onClick: () => void quickActions.savePdf({ invoiceId: p.id, invoiceType: 'proforma', billNumber: p.bill_number }) },
              { icon: MessageCircle, label: 'Share via WhatsApp', onClick: () => void quickActions.shareViaWhatsApp({ invoiceId: p.id, invoiceType: 'proforma', billNumber: p.bill_number }) },
              { icon: Share2, label: 'Share', onClick: () => void quickActions.share({ invoiceId: p.id, invoiceType: 'proforma', billNumber: p.bill_number }) },
              { icon: Printer, label: 'Print', onClick: () => void quickActions.print({ invoiceId: p.id, invoiceType: 'proforma', billNumber: p.bill_number }) },
            ]} />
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
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Proforma Invoices</h1>
            <p className="text-[11px] text-slate-400 mt-1">{fyLabel ? `${fyLabel} · quotations and estimates` : 'Quotations and estimates'}</p>
          </div>
          {/* The action is real from frame 1 — disabled only in historical
              (read-only) mode, never while a year "resolves" (the backend
              resolves it; there is no FY discovery gate). */}
          {!isReadOnly && (
            <Button size="sm" onClick={() => navigate('/proformas/new')} className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
              <Plus className="h-3.5 w-3.5" /> New Proforma
            </Button>
          )}
        </div>
      }
    >
      <DataTable
        columns={columns}
        rows={proformas}
        rowKey={p => p.id}
        loading={rowsLoading}
        emptyMessage="No proformas found."
        toolbar={<TableSearchInput value={searchInput} onChange={setSearchInput} placeholder="Search proformas or customers…" />}
        fill
        pagination={pagination}
      />
    </ListPage>
  );
}
