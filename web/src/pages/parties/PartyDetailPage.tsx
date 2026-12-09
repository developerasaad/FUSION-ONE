// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useCallback, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ViewButton } from '@/components/ui/ViewButton';
import { cn } from '@/components/ui/utils';
import { useAppBack } from '@/components/useAppBack';
import { DataTable, RowActions } from '@/components/ui/tables';
import type { DataTableColumn } from '@/components/ui/tables';
import { ListPage } from '@/components/list-page/ListPage';
import { useInfiniteListPagination } from '@/components/list-page/use-list-pagination';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { PartyDocumentsTab } from '@/components/party-documents/PartyDocumentsTab';
import { SendPaymentDetailsButton } from '@/components/messaging/SendPaymentDetailsButton';
import {
  usePartyDetail,
  usePartyInvoices,
  usePartiesLedgerMap,
} from '@/features/parties/api';
import type { PartyPurchaseRow, PartySaleRow } from '@/features/parties/api';

/**
 * Party Detail — /parties/:id
 *
 * A compact read/navigation layer over the existing business data:
 *   - the party's profile (route-ID-based — global, no FY);
 *   - its FY ledger summary (the FY-scoped paginated ledger, accumulated
 *     into the per-party keyed view; the FY comes from the explicit
 *     `?fy=<closed-fy-id>` URL parameter — null for normal operation, with
 *     the backend resolving the open year itself);
 *   - its sales/purchase invoices for the resolved financial year as
 *     scroll-to-load-more lists — one bounded database batch per request,
 *     accumulated with early silent prefetch (never the full table, no
 *     pagination controls);
 *   - each row's explicit VIEW button navigates to the EXISTING invoice
 *     detail pages (the row content itself never navigates).
 *
 * The party profile is GLOBAL (no FY); the FY only scopes the ledger
 * summary + the invoice tabs. Normal page requests never fetch the FY list —
 * the FY echo in the ledger response labels what is being shown (and derives
 * read-only mode for historical browsing). No FY gate: the page renders from
 * frame 1; the FY never blocks the party block, and the invoice lists hold
 * their skeleton rows only while THEIR query resolves.
 *
 * The page renders the fixed ListPage layout: the header, the party block
 * and the tabs stay fixed while ONLY the invoice rows viewport scrolls.
 *
 * Tab state lives in the ?tab= URL parameter (the Payments page pattern),
 * so following an invoice and coming back with browser Back restores the
 * selected tab alongside the loaded batches (and the rows viewport
 * restores its exact scroll position).
 *
 * The two invoice tabs are fully independent queries (separate cache keys,
 * separate accumulated batches, separate viewport restoration keys) —
 * switching tabs never mixes or refetches the other list. The Documents
 * tab is the party's (FY-independent) document management surface — the
 * ONE place documents are added/previewed/downloaded/replaced/archived.
 */
type Tab = 'sales' | 'purchases' | 'documents';

const fmt = (n: number) => `${n.toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.`;

export default function PartyDetailPage() {
  const { id } = useParams() as { id: string };
  // The explicit historical FY id (?fy=<closed-fy-id>) — null for normal
  // operation (the backend resolves the open year itself). The party
  // profile is global; the FY only scopes the ledger summary + the
  // invoice tabs.
  const { fy } = useHistoricalFY();

  // Selected tab in the URL (?tab=) — Back returns to the tab the user left.
  const [searchParams] = useSearchParams();
  const tab: Tab =
    searchParams.get('tab') === 'purchases'
      ? 'purchases'
      : searchParams.get('tab') === 'documents'
        ? 'documents'
        : 'sales';
  const navigate = useNavigate();
  const selectTab = useCallback(
    (next: Tab) => {
      const params = new URLSearchParams(searchParams);
      params.set('tab', next);
      navigate(`?${params.toString()}`, { replace: true });
    },
    [navigate, searchParams],
  );

  const partyQuery = usePartyDetail(id);
  // The FY-scoped paginated ledger — accumulated into the per-party keyed
  // view for the summary tiles. The backend echoes the resolved FY in the
  // first page's `fy` field, which labels what is shown (and derives
  // read-only mode for historical browsing) without a prior FY fetch.
  const { map: ledgerMap, isLoading: ledgerLoading, fyEcho } = usePartiesLedgerMap(fy);

  const salesQuery = usePartyInvoices('sales', id, fy, tab === 'sales');
  const purchasesQuery = usePartyInvoices('purchases', id, fy, tab === 'purchases');
  // Documents are party-scoped, not FY-scoped (loaded by the tab itself).

  const party = partyQuery.data ?? null;

  // Loading contract: the page shell (header, back button, party card,
  // REAL tab strip) is static UI and renders from the first frame; only
  // the party identity VALUES and the tab lists wait (no FY gate — the
  // FY never blocks the party block). The ledger summary's '…' text slot
  // and the Documents tab's own state are untouched.
  const partyPending = partyQuery.isLoading;

  // FY ledger summary for this party — the per-party keyed view of the
  // FY-scoped paginated ledger. Totals are PERIOD ACTIVITY (the resolved
  // year's rows); dues are the CURRENT OUTSTANDING position across ALL
  // financial years (an old unpaid invoice stays due — and collectible —
  // in every year view). Falls back to zero totals if the party's row has
  // not yet been loaded into the accumulated ledger pages.
  const summary = useMemo(
    () =>
      ledgerMap.get(id) ?? {
        partyId: id,
        salesTotal: 0,
        salesDue: 0,
        purchasesTotal: 0,
        purchasesDue: 0,
      },
    [ledgerMap, id],
  );

  // The FY label comes from the ledger response's FY echo (the backend's
  // resolved-FY context — no prior FY-discovery fetch).
  const fyLabel = fyEcho?.label;

  // ── Not-found / error (party block) ──────────────────────────────────
  if (partyQuery.isError) {
    return (
      <ListPage>
        <div className="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-xs text-rose-500">
          Failed to load party.
        </div>
      </ListPage>
    );
  }

  // Not-found only once the query has actually settled — while it pends
  // the REAL page renders below (loading ≠ not-found). No FY gate.
  if (!party && !partyQuery.isLoading) {
    return (
      <ListPage>
        <div className="bg-white rounded-xl border border-slate-200 px-4 py-10 text-center text-xs text-slate-400">
          Party not found.
        </div>
      </ListPage>
    );
  }

  return (
    <ListPage
      header={
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">
              {partyPending ? <span className="text-slate-300" aria-label="Loading…">—</span> : party!.name}
            </h1>
            <p className="text-[11px] text-slate-400 mt-1">Party profile and invoice history</p>
          </div>
          <div className="flex items-center gap-2">
            {/* Manual payment-details send — the backend owns the 24h
                suppression and the customer-service-window rule. */}
            <SendPaymentDetailsButton partyId={id} />
            <BackButton to="/parties" />
          </div>
        </div>
      }
    >
      {/* Compact party block — profile + resolved FY ledger summary. The
          identity VALUES render as static muted "—" placeholders while the
          party resolves (a name never shimmers); the avatar keeps its real
          circle geometry as a neutral unfilled circle. The ledger '…' slot
          stays as-is while the FY-scoped ledger pends. */}
      <div className="shrink-0 bg-white rounded-xl border border-slate-200 p-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3 min-w-0" aria-busy={partyPending || undefined}>
            {partyPending ? (
              <>
                {/* Real circle geometry, neutral unfilled — no animated
                    avatar placeholder. */}
                <div className="h-10 w-10 rounded-full bg-slate-100 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-300">—</p>
                  <p className="text-[11px] text-slate-300 truncate">—</p>
                </div>
              </>
            ) : (
              <>
                <div className="h-10 w-10 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center text-sm font-bold shrink-0">
                  {party!.name.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900">{party!.name}</p>
                  <p className="text-[11px] text-slate-400 truncate">
                    {[party!.number, party!.address].filter(Boolean).join(' · ') || '—'}
                  </p>
                </div>
              </>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:ml-auto sm:w-auto w-full">
            {([
              ['Sales', summary.salesTotal, 'text-slate-700'],
              ['Sales Due', summary.salesDue, summary.salesDue > 0 ? 'text-rose-600' : 'text-slate-300'],
              ['Purchases', summary.purchasesTotal, 'text-slate-700'],
              ['Purchase Due', summary.purchasesDue, summary.purchasesDue > 0 ? 'text-rose-600' : 'text-slate-300'],
            ] as const).map(([title, value, tone]) => (
              <div key={title} className="bg-slate-50 rounded-lg p-2.5 text-center min-w-[88px]">
                <p className="text-[10px] text-slate-400 mb-1">{title}</p>
                <p className={cn('text-xs font-semibold tabular-nums', tone)}>
                  {ledgerLoading ? '…' : fmt(value)}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Sales / Purchases / Documents tabs — independent accumulated lists per tab */}
      <div className="flex shrink-0 items-center justify-between gap-4">
        <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5" role="tablist">
          {(['sales', 'purchases', 'documents'] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => selectTab(t)}
              className={cn(
                'h-7 px-3.5 rounded-md text-xs font-semibold transition-colors',
                tab === t ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700',
              )}
            >
              {t === 'sales' ? 'Sales' : t === 'purchases' ? 'Purchases' : 'Documents'}
            </button>
          ))}
        </div>
        {/* The FY label comes from the ledger response's FY echo (the
            backend's resolved-FY context — no prior FY-discovery fetch). */}
        {tab !== 'documents' && fyLabel && (
          <p className="text-[11px] text-slate-400">{fyLabel}</p>
        )}
      </div>

      {/* The active tab's content: the invoice lists or the documents
          surface. The invoice lists are FY-scoped (the FY from the URL);
          they hold skeleton rows only while their own query resolves —
          never a false "empty". */}
      {tab === 'documents' ? (
        <PartyDocumentsTab partyId={id} />
      ) : tab === 'sales' ? (
        <PartyInvoiceList
          kind="sales"
          query={salesQuery}
        />
      ) : (
        <PartyInvoiceList
          kind="purchases"
          query={purchasesQuery}
        />
      )}
    </ListPage>
  );
}

// ── The scroll-to-load-more invoice list ─────────────────────────────────────

interface PartyInvoiceListProps {
  kind: 'sales' | 'purchases';
  query: ReturnType<typeof usePartyInvoices>;
}

/**
 * One tab's invoice table with scroll-to-load-more:
 *
 *   - the first batch renders in the table's rows viewport; the shared
 *     prefetch sentinel asks for the next database batch while the end of
 *     the loaded content is still comfortably away;
 *   - loading more is silent — every loaded row stays exactly where it is
 *     and the next batch is simply appended (a quiet "Loading more…"
 *     fallback appears only if the user outruns the prefetch);
 *   - a failed batch keeps the loaded rows and offers a retry of the same
 *     next batch (the cursor is untouched);
 *   - at the end of the data the tail simply disappears (no terminal
 *     message) and the sentinel disconnects (no further requests).
 */
function PartyInvoiceList({ kind, query }: PartyInvoiceListProps) {
  const navigate = useNavigate();
  const isSales = kind === 'sales';

  const rows = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.items) as Array<PartySaleRow | PartyPurchaseRow>,
    [query.data],
  );

  // The ONE consolidated scroll-to-load state (guards, exhaustion, retry).
  const pagination = useInfiniteListPagination(query);

  const columns: Array<DataTableColumn<PartySaleRow | PartyPurchaseRow>> = [
    {
      id: 'date',
      header: 'Date',
      mobile: 'meta',
      render: row => <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">{row.date}</span>,
    },
    {
      id: 'bill',
      header: isSales ? 'Invoice No' : 'Bill No',
      mobile: 'identity',
      render: row => {
        const isCancelled = row.status === 'cancelled';
        return (
          <div className="flex items-center gap-1.5">
            <span className={cn('text-xs font-semibold tabular-nums',
              isSales
                ? isCancelled ? 'text-slate-400 line-through' : 'text-emerald-700'
                : 'text-indigo-700',
            )}>{row.bill_number}</span>
            {isCancelled && (
              <span className="text-[9px] font-bold uppercase tracking-widest bg-rose-100 text-rose-700 px-1.5 py-0.5 rounded">CANCELLED</span>
            )}
          </div>
        );
      },
    },
    {
      id: 'total',
      header: 'Total',
      align: 'right',
      cellClassName: 'text-right',
      mobile: 'amount',
      mobileLabel: 'Total',
      render: row => {
        const amount = 'final_total' in row ? row.final_total : row.total;
        return <span className="text-xs font-semibold text-slate-900 tabular-nums">{amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>;
      },
    },
    {
      id: 'due',
      header: 'Due',
      align: 'right',
      cellClassName: 'text-right',
      mobile: 'amount',
      mobileLabel: 'Due',
      render: row => Number(row.due) > 0
        ? <span className="text-xs font-semibold tabular-nums text-rose-600">{Number(row.due).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>
        : <span className="text-xs font-semibold tabular-nums text-slate-300">0.00 Rs.</span>,
    },
    {
      id: 'actions',
      align: 'right',
      mobile: 'actions',
      // VIEW is the only detail navigation — the row content itself never
      // navigates.
      render: row => (
        <RowActions>
          <ViewButton onClick={() => navigate(isSales ? `/sales/${row.id}` : `/purchases/${row.id}`)} />
        </RowActions>
      ),
    },
  ];

  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={row => row.id}
      loading={pagination.isLoadingFirst}
      skeletonRows={6}
      emptyMessage={`No ${isSales ? 'sales' : 'purchases'} found for this party in the selected financial year.`}
      rowClassName={row => (row.status === 'cancelled' ? 'opacity-50' : undefined)}
      fill
      pagination={pagination}
      scrollRestore={kind}
    />
  );
}

/** Shared back control — browser history first (Editor pattern), safe
 *  fallback for direct entry. */
function BackButton({ to }: { to: string }) {
  const goBack = useAppBack(to);
  return (
    <Button size="sm" variant="outline" onClick={goBack} className="gap-1.5 text-xs h-8">
      <ArrowLeft className="h-3.5 w-3.5" /> Back to Parties
    </Button>
  );
}
