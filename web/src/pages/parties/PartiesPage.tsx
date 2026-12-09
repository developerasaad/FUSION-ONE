// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/Button';
import { PartyFormModal } from '@/components/parties/PartyFormModal';
import type { Party } from '@/features/types';
import { Plus } from 'lucide-react';
import { ViewButton } from '@/components/ui/ViewButton';
import { EditIconButton } from '@/components/ui/EditIconButton';
import {
  CellLines,
  DataTable,
  type DataTableColumn,
  RowActions,
  TableSearchInput,
} from '@/components/ui/tables';
import { ListPage } from '@/components/list-page/ListPage';
import { useInfiniteListPagination } from '@/components/list-page/use-list-pagination';
import { useDebouncedValue } from '@/components/list-page/use-debounced-value';
import { usePartiesPage, type PartyApiRow } from '@/features/parties/api';
import { formatPhoneDisplay } from '@/features/validation/fields';
import { invalidateParties } from '@/features/invalidate';

/**
 * PartiesPage — the GLOBAL party directory.
 *
 * A party is a global entity (NOT FY-scoped): the directory request carries no
 * `fy` and the response carries no `fy` echo. Normal page requests never
 * fetch the FY list — Go resolves any FY context the ledger needs itself. The
 * ONLY time the URL carries `?fy=` is when the user deliberately browses a
 * closed historical year (and that affects the LEDGER view, not this global
 * directory).
 *
 * The directory is server-paginated (keyset cursor) and server-searched: the
 * search box is debounced, the query carries the search text, the response
 * carries one bounded page, and the shared `useInfiniteListPagination`
 * derives the scroll-to-load state. No client-side filtering/pagination.
 */
export default function PartiesPage() {
  const navigate = useNavigate();
  const [searchInput, setSearchInput] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingParty, setEditingParty] = useState<Party | null>(null);

  // Server-side search: the input is immediate; the query receives the
  // debounced value (one paginated request per pause, not per keystroke).
  const debouncedSearch = useDebouncedValue(searchInput, 300);

  // The bounded, server-paginated GLOBAL directory — no FY param. The
  // directory is global; the response carries no `fy` echo.
  const partiesQuery = usePartiesPage(debouncedSearch);
  const parties = useMemo(
    () => (partiesQuery.data?.pages ?? []).flatMap((page) => page.items),
    [partiesQuery.data],
  );

  const pagination = useInfiniteListPagination(partiesQuery);
  const rowsLoading = partiesQuery.isLoading;

  // Map an API row to the app's Party shape (nulls → undefined optionals) —
  // the form modal's `initialData` is typed as `Party`.
  const toPartyRow = (r: PartyApiRow): Party => ({
    id: r.id,
    name: r.name,
    number: r.number ?? undefined,
    address: r.address ?? undefined,
  });

  const columns: DataTableColumn<PartyApiRow>[] = [
    {
      id: 'party',
      header: 'Party',
      render: party => (
        <div className="flex items-center gap-2.5">
          <div className="h-7 w-7 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center text-[11px] font-bold shrink-0">{party.name.charAt(0).toUpperCase()}</div>
          <CellLines primary={party.name} secondary={formatPhoneDisplay(party.number)} />
        </div>
      ),
      mobile: 'identity',
      skeletonLines: 2,
    },
    {
      id: 'address',
      header: 'Address',
      mobile: 'secondary',
      cellClassName: 'max-w-[260px]',
      render: party => (
        <span className="block truncate text-xs text-slate-500">
          {party.address ?? '—'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: '',
      align: 'center',
      // Stable action group — [VIEW][pencil]. The party directory is a
      // global entity; editing is always available (no FY gate — a closed
      // historical year never blocks party maintenance). VIEW is the only
      // detail navigation; the row content itself never navigates.
      render: party => (
        <RowActions align="center">
          <ViewButton onClick={() => navigate(`/parties/${party.id}`)} />
          <EditIconButton onClick={() => { setEditingParty(toPartyRow(party)); setIsModalOpen(true); }} />
        </RowActions>
      ),
      mobile: 'actions',
    },
  ];

  return (
    <ListPage
      header={
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Parties</h1>
            <p className="text-[11px] text-slate-400 mt-1">Customers and suppliers — single shared directory</p>
          </div>
          {/* The action is real from frame 1 — never a skeleton bar, never
              disabled on an FY gate (the directory is global; the backend
              resolves any FY context the ledger needs itself). */}
          <Button size="sm" onClick={() => { setEditingParty(null); setIsModalOpen(true); }} className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
            <Plus className="h-3.5 w-3.5" /> Add Party
          </Button>
        </div>
      }
    >
      <DataTable
        columns={columns}
        rows={parties}
        rowKey={party => party.id}
        loading={rowsLoading}
        skeletonRows={6}
        toolbar={<TableSearchInput value={searchInput} onChange={setSearchInput} placeholder="Search by name or number…" />}
        emptyMessage="No parties found."
        fill
        pagination={pagination}
      />

      <PartyFormModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={() => {
          void invalidateParties();
        }}
        initialData={editingParty}
      />
    </ListPage>
  );
}
