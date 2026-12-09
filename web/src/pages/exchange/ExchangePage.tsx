// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { apiFetch } from '@/platform/api/client';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import type { PaginatedResponse } from '@/features/financial-year/api';
import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router';

import {
  CellLines,
  DataTable,
  type DataTableColumn,
} from '@/components/ui/tables';
import { ListPage } from '@/components/list-page/ListPage';
import { useInfiniteListPagination } from '@/components/list-page/use-list-pagination';

// ── Trade-in register row (the backend's TradeInRegisterRow wire shape) ─────

/** The originating sale embed (one trade-in's sale). */
interface TradeInSaleEmbed {
  id: string
  bill_number: string
  financial_year_id: string
}

/** The device's identity + current status (Inventory is the single source of
 *  truth for physical identity — trade_ins holds only the transactional
 *  facts). */
interface TradeInItemEmbed {
  id: string
  status: string | null
  brand: string | null
  model: string | null
  imei: string | null
  ram_rom: string | null
  color: string | null
}

/** One trade-in register row — the Exchange page's projection. */
interface TradeInRegisterRow {
  id: string
  sale_id: string
  inventory_item_id: string
  credit_value: number
  mrp: number | null
  sales: TradeInSaleEmbed | null
  inventory_items: TradeInItemEmbed | null
}

// ── Trade-in register query (server-paginated, no FY discovery gate) ───────

/** The page size for the trade-in register. */
const TRADEINS_PAGE_SIZE = 25

/** Query key for the trade-in register. The `exchange-page` prefix matches
 *  the invalidation helper's prefix (invalidateSales / invalidateInventory
 *  both touch `['exchange-page']`). */
const tradeInsKeys = {
  page: (fy: string | null) => ['exchange-page', { fy }] as const,
}

/**
 * useTradeInsPage — the bounded, server-paginated trade-in register for the
 * effective financial year (newest first).
 *
 * `fy` is the explicit historical FY id (null for normal operation — the
 * backend resolves the open year itself; the frontend never fetches the FY
 * list merely to construct this request). Cursor pagination is handled by
 * TanStack infinite query; the shared `useInfiniteListPagination` derives
 * the list state.
 */
function useTradeInsPage(fy: string | null) {
  return useInfiniteQuery({
    queryKey: tradeInsKeys.page(fy),
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams()
      if (fy) params.set('fy', fy)
      if (pageParam) params.set('cursor', pageParam)
      params.set('limit', String(TRADEINS_PAGE_SIZE))
      return apiFetch<PaginatedResponse<TradeInRegisterRow>>(`/api/trade-ins?${params.toString()}`, { signal })
    },
    initialPageParam: '',
    getNextPageParam: (last) => (last.page.has_more ? last.page.next_cursor ?? undefined : undefined),
  })
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const statusBadge = (status: string | null | undefined) => {
  if (status === 'in_stock') return <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">In Stock</span>;
  if (status === 'sold') return <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">Sold</span>;
  return <span className="text-slate-300 text-xs">—</span>;
};

// ── Page ────────────────────────────────────────────────────────────────────

export default function ExchangePage() {
  const { fy } = useHistoricalFY();

  // The bounded, server-paginated trade-in register. `fy` is the explicit
  // historical context (null for normal operation — the backend resolves
  // the open year). The query key owns reset semantics: a changed fy is a
  // fresh query that starts at the first page.
  const tradeInsQuery = useTradeInsPage(fy);
  const rows = useMemo(
    () => tradeInsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [tradeInsQuery.data],
  );
  // The backend echoes the resolved FY in every page response — use the
  // first page's echo for the informational label.
  const fyEcho = tradeInsQuery.data?.pages[0]?.fy ?? null;
  const fyLabel = fyEcho?.label;

  const pagination = useInfiniteListPagination(tradeInsQuery);
  const rowsLoading = tradeInsQuery.isLoading;

  const columns: DataTableColumn<TradeInRegisterRow>[] = [
    {
      id: 'device',
      header: 'Device',
      render: t => <CellLines primary={`${t.inventory_items?.brand ?? '—'} ${t.inventory_items?.model ?? ''}`} secondary={[t.inventory_items?.ram_rom, t.inventory_items?.color].filter(Boolean).join(' · ')} />,
      mobile: 'identity',
      skeletonLines: 2,
    },
    {
      id: 'imei',
      header: 'IMEI',
      render: t => <span className="text-xs font-mono text-slate-500">{t.inventory_items?.imei}</span>,
      mobile: 'secondary',
    },
    {
      id: 'credit',
      header: 'Credit',
      align: 'right',
      cellClassName: 'text-right',
      render: t => <span className="text-xs font-semibold text-emerald-700 tabular-nums">{Number(t.credit_value).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>,
      mobile: 'amount',
      mobileLabel: 'Credit',
    },
    {
      id: 'mrp',
      header: 'MRP',
      align: 'right',
      cellClassName: 'text-right',
      render: t => <span className="text-xs text-slate-500 tabular-nums">{t.mrp ? `${Number(t.mrp).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.` : '—'}</span>,
      mobile: false,
    },
    {
      id: 'discount',
      header: 'Discount',
      align: 'right',
      cellClassName: 'text-right',
      render: t => {
        const disc = Number(t.mrp || 0) > Number(t.credit_value) ? Number(t.mrp) - Number(t.credit_value) : 0;
        return (
          <span className="text-xs font-medium tabular-nums">
            {disc > 0 ? <span className="text-rose-600">{disc.toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span> : <span className="text-slate-300">—</span>}
          </span>
        );
      },
      mobile: 'amount',
      mobileLabel: 'Disc',
    },
    {
      id: 'linked-sale',
      header: 'Linked Sale',
      render: t => t.sales?.bill_number
        ? <Link to={`/sales/${t.sales.id}`} className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800">{t.sales.bill_number}<ExternalLink className="h-3 w-3" /></Link>
        : <span className="text-slate-300 text-xs">—</span>,
      mobile: 'meta',
    },
    {
      id: 'status',
      header: 'Status',
      render: t => statusBadge(t.inventory_items?.status),
      mobile: 'meta',
    },
  ];

  return (
    <ListPage
      header={
        <div>
          <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Exchange</h1>
          <p className="text-[11px] text-slate-400 mt-1">{fyLabel ? `${fyLabel} · all trade-in transactions` : 'All trade-in transactions'}</p>
        </div>
      }
    >
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={t => t.id}
        loading={rowsLoading}
        skeletonRows={5}
        emptyMessage="No trade-in transactions found."
        fill
        pagination={pagination}
      />
    </ListPage>
  );
}
