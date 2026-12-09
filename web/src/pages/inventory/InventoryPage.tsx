// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useToast } from '@/components/ui/Toast';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Modal } from '@/components/ui/Modal';
import { MoneyInput } from '@/components/ui/MoneyInput';
import { ImeiInput } from '@/components/ui/ImeiInput';
import { RamRomInput } from '@/components/ui/RamRomInput';
import { Field } from '@/components/ui/form';
import { Plus, Smartphone, Pencil, ShoppingCart } from 'lucide-react';
import { cn } from '@/components/ui/utils';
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
import {
  useInfiniteListPagination,
  staticPagination,
} from '@/components/list-page/use-list-pagination';
import { useDebouncedValue } from '@/components/list-page/use-debounced-value';
import {
  type InventoryItem,
  useInventoryPage,
  validateInventoryForm,
  isInventoryFormValid,
  type InventoryFormErrors,
  fetchInventoryByImei,
  createInventoryItem,
  updateInventoryItem,
} from '@/features/inventory/api';
import { imeiProgress } from '@/features/validation/fields';
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors';
import { useInventorySearch } from '@/features/inventory/search';
import { invalidateInventory } from '@/features/invalidate';
import { usePurchaseEligibleItems } from '@/features/purchases/api';
import type { FinancialYear } from '@/features/types';

const emptyForm = { brand: '', model: '', imei: '', ram_rom: '', color: '', purchase_price: '', base_selling_price: '' };

export default function InventoryPage() {
  const navigate = useNavigate();
  // The acquisition-year filter is the explicit historical FY from `?fy=`
  // (null for normal operation — the backend resolves the open year itself;
  // the frontend never fetches the FY list to construct this request). An
  // explicit acquisition-year filter is a USER filter, not the historical-FY
  // mechanism applied to the base list.
  const { fy, isHistorical } = useHistoricalFY();
  const { error, success } = useToast();
  // Server-side search: the input is immediate; the query receives the
  // debounced value (one ranked-search request per pause, not per
  // keystroke).
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, 250);
  const [statusFilter, setStatusFilter] = useState<'all' | 'in_stock' | 'sold'>('all');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isViewModalOpen, setIsViewModalOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<InventoryItem | null>(null);
  const [formData, setFormData] = useState(emptyForm);

  // Inline field errors — the app-wide interaction model: untouched fields
  // stay quiet, blurred fields show their error, Save shows every error.
  const addErrors = useFieldErrors<keyof InventoryFormErrors>();
  const editErrors = useFieldErrors<keyof InventoryFormErrors>();
  // Async business check outcome (duplicate IMEI) — shown under the IMEI
  // field it concerns, not as a toast.
  const [addImeiDup, setAddImeiDup] = useState(false);
  const [editImeiDup, setEditImeiDup] = useState(false);

  // Edit state
  const [isEditMode, setIsEditMode] = useState(false);
  const [editFormData, setEditFormData] = useState(emptyForm);
  const [isSaving, setIsSaving] = useState(false);

  // The page list is the GLOBAL current stock (one row per canonical
  // device, migration 0022 — acquisition year is provenance, not scope).
  // Browse mode (empty search) is server-paginated via the list endpoint;
  // the search box routes through the preserved ranked search endpoint
  // (see useInventorySearch below).
  const inventoryQuery = useInventoryPage(
    { fy, status: statusFilter === 'all' ? '' : statusFilter },
    '',
  );
  const items = useMemo(
    () => inventoryQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [inventoryQuery.data],
  );
  const browsePagination = useInfiniteListPagination(inventoryQuery);

  // Devices whose acquisition is not yet documented on a supplier bill —
  // the database-authoritative eligible set (migration 0020). Powers the
  // row's "Add to Purchase" action. The dataset is GLOBAL (not FY-scoped);
  // the cache key partitions per working year. The hook (in purchases/api)
  // still takes (selectedYear, fyLoading) — we pass an "open" year stub in
  // normal mode (the backend resolves the open year itself; the dataset is
  // year-independent) and null in historical mode (the action is hidden
  // anyway via isHistorical, so no fetch is warranted).
  const openYearStub: FinancialYear = { id: '', start_date: '', end_date: '', status: 'open' };
  const eligibleQuery = usePurchaseEligibleItems(isHistorical ? null : openYearStub, false);
  const eligibleIds = useMemo(
    () => new Set((eligibleQuery.data ?? []).map((d) => d.id)),
    [eligibleQuery.data],
  );

  const addToPurchase = (item: InventoryItem) => {
    // The device id travels in the URL so the selection survives refreshes
    // and back-navigation; the New Purchase form seeds from it and
    // re-validates eligibility at save time.
    navigate(`/purchases/new?item=${item.id}`);
  };

  // The search box routes through the ONE canonical ranked search (the
  // search_inventory RPC — debounced + server-side inside the hook). It is
  // deliberately GLOBAL: it searches the whole current stock regardless of
  // acquisition year, exactly like the sale/proforma pickers; the
  // acquisition-FY filter narrows the BROWSE list only, so a device bought
  // in an earlier year and still in stock always stays findable. Browse
  // mode (empty query) keeps the paginated list fetch.
  const inventorySearch = useInventorySearch(debouncedSearch, {
    status: statusFilter === 'all' ? null : statusFilter,
    limit: 50,
  });
  const searchActive = debouncedSearch.trim() !== '';

  // The list's loading surface: the page shell (header, action button,
  // toolbar) is static UI and renders immediately — only the rows region
  // waits for the query (DataTable's geometry-matched skeleton rows).
  const rowsLoading = searchActive ? inventorySearch.isSearching : inventoryQuery.isLoading;

  const validateForm = (data: typeof emptyForm) => validateInventoryForm(data);

  const handleSaveItem = async () => {
    const errors = validateForm(formData);
    addErrors.beginSubmit();
    setAddImeiDup(false);
    if (!isInventoryFormValid(errors)) { focusFirstInvalid(); return; }
    try {
      // Duplicate-IMEI pre-check: every row with this IMEI (any status, all
      // years); an IN-STOCK hit blocks the entry.
      const existing = await fetchInventoryByImei(formData.imei.trim());
      if (existing.some(r => r.status === 'in_stock')) { addErrors.touch('imei'); setAddImeiDup(true); return; }
      // The server records the entry in the OPEN year (implied — the old
      // payload's status/source/financial_year_id are server-decided now).
      // The backend rejects the insert if no open year exists.
      await createInventoryItem({ brand: formData.brand.trim(), model: formData.model.trim(), imei: formData.imei.trim(), ram_rom: formData.ram_rom.trim(), color: formData.color.trim(), purchase_price: Number(formData.purchase_price), base_selling_price: Number(formData.base_selling_price) });
      success('Success', 'Item added.'); setIsAddModalOpen(false);
      setFormData(emptyForm);
      addErrors.reset();
      await invalidateInventory();
    } catch (err: any) { error('Error', err.message); }
  };

  const handleEditItem = async () => {
    if (!selectedItem || isHistorical) return;
    const errors = validateForm(editFormData);
    editErrors.beginSubmit();
    setEditImeiDup(false);
    if (!isInventoryFormValid(errors)) { focusFirstInvalid(); return; }

    setIsSaving(true);
    try {
      // IMEI duplicate check — only if IMEI changed (another in-stock row
      // with the same IMEI blocks the change; this row itself is excluded).
      if (editFormData.imei.trim() !== selectedItem.imei) {
        const existing = await fetchInventoryByImei(editFormData.imei.trim());
        const dup = existing.find(r => r.status === 'in_stock' && r.id !== selectedItem.id);
        if (dup) { editErrors.touch('imei'); setEditImeiDup(true); setIsSaving(false); return; }
      }

      await updateInventoryItem(selectedItem.id, {
        brand: editFormData.brand.trim(),
        model: editFormData.model.trim(),
        imei: editFormData.imei.trim(),
        ram_rom: editFormData.ram_rom.trim(),
        color: editFormData.color.trim(),
        purchase_price: Number(editFormData.purchase_price),
        base_selling_price: Number(editFormData.base_selling_price),
      });

      success('Success', 'Item updated.');
      setIsEditMode(false);
      setIsViewModalOpen(false);
      setSelectedItem(null);
      editErrors.reset();
      await invalidateInventory();
    } catch (err: any) {
      error('Error', err.message);
    } finally {
      setIsSaving(false);
    }
  };

  const enterEditMode = (item?: InventoryItem) => {
    const target = item || selectedItem;
    if (!target) return;
    setEditFormData({
      brand: target.brand,
      model: target.model,
      imei: target.imei,
      ram_rom: target.ram_rom,
      color: target.color,
      purchase_price: String(target.purchase_price),
      base_selling_price: String(target.base_selling_price),
    });
    editErrors.reset();
    setEditImeiDup(false);
    setIsEditMode(true);
  };

  const exitEditMode = () => {
    setIsEditMode(false);
  };

  const closeViewModal = () => {
    setIsViewModalOpen(false);
    setIsEditMode(false);
    setSelectedItem(null);
  };

  const searchRows = inventorySearch.rows.map((r): InventoryItem => ({
    id: r.id,
    brand: r.brand,
    model: r.model,
    imei: r.imei,
    ram_rom: r.ram_rom ?? '',
    color: r.color ?? '',
    purchase_price: r.purchase_price,
    base_selling_price: r.base_selling_price,
    status: r.status,
  }));
  // While the first search is in flight the table keeps showing the browse
  // list (never a false "No items found"); landed searches display exactly
  // what the RPC returned.
  const displayedItems = searchActive
    ? (inventorySearch.isSuccess ? searchRows : items)
    : items;
  const atSearchLimit = searchActive && inventorySearch.isSuccess && searchRows.length === 50;
  // Browse mode uses cursor pagination (infinite query); search mode is a
  // single ranked-fetch capped at 50 — exhausted unless the cap is hit.
  const searchPagination = staticPagination(inventorySearch, { exhausted: !atSearchLimit });
  const pagination = searchActive ? searchPagination : browsePagination;

  const columns: DataTableColumn<InventoryItem>[] = [
    {
      id: 'device',
      header: 'Device & IMEI',
      render: item => <CellLines primary={`${item.brand} ${item.model}`} secondary={item.imei} secondaryClassName="font-mono" />,
      mobile: 'identity',
      skeletonLines: 2,
    },
    {
      id: 'specs',
      header: 'Specs',
      render: item => <CellLines primary={item.ram_rom} secondary={item.color} />,
      mobile: 'secondary',
      skeletonLines: 2,
    },
    {
      id: 'purchase-price',
      header: 'Purchase Price',
      align: 'right',
      cellClassName: 'text-right',
      render: item => <span className="text-xs font-semibold text-slate-900 tabular-nums">{Number(item.purchase_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>,
      mobile: 'amount',
      mobileLabel: 'Cost',
    },
    {
      id: 'selling-price',
      header: 'Selling Price',
      align: 'right',
      cellClassName: 'text-right',
      render: item => <span className="text-xs font-semibold text-slate-900 tabular-nums">{Number(item.base_selling_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</span>,
      mobile: 'amount',
      mobileLabel: 'MRP',
    },
    {
      id: 'status',
      header: 'Status',
      align: 'center',
      cellClassName: 'text-center',
      render: item => (
        <span className={cn('inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider', item.status === 'in_stock' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
          {item.status === 'in_stock' ? 'In Stock' : 'Sold'}
        </span>
      ),
      mobile: 'meta',
    },
    {
      id: 'actions',
      header: '',
      align: 'center',
      // The reference row-action group: [VIEW][pencil][cart]. The row
      // itself is not clickable — VIEW opens the item details, the pencil
      // edits it, the cart adds it to a purchase. Editing and adding to a
      // purchase are hidden in historical (read-only) mode.
      render: item => (
        <RowActions align="center">
          <ViewButton onClick={() => { setSelectedItem(item); setIsEditMode(false); setIsViewModalOpen(true); }} />
          {!isHistorical && (
            <EditIconButton onClick={() => { setSelectedItem(item); enterEditMode(item); setIsViewModalOpen(true); }} />
          )}
          {!isHistorical && eligibleIds.has(item.id) && (
            <button
              type="button"
              onClick={() => addToPurchase(item)}
              title="Add to Purchase"
              aria-label={`Add ${item.brand} ${item.model} to a purchase`}
              className="shrink-0 h-7 w-7 flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-md transition-colors"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
            </button>
          )}
        </RowActions>
      ),
      mobile: 'actions',
    },
  ];

  const toolbar = (
    <>
      <TableSearchInput value={searchInput} onChange={setSearchInput} placeholder="IMEI, brand or model…" />
      <Select
        value={statusFilter}
        onChange={v => setStatusFilter(v as any)}
        options={[
          { value: 'all', label: 'All' },
          { value: 'in_stock', label: 'In Stock' },
          { value: 'sold', label: 'Sold' },
        ]}
        size="sm"
        className="w-28"
      />
    </>
  );

  return (
    <ListPage
      header={
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Inventory</h1>
            <p className="text-[11px] text-slate-400 mt-1">All devices across financial years</p>
          </div>
          {/* Manual adds always target the OPEN year (the only year that
              accepts new stock). The backend resolves the open year itself;
              the button is real from frame 1 — disabled only in historical
              (read-only) mode, never while a year "resolves" (no FY
              discovery gate). If no open year exists, the backend rejects
              the insert and the user sees the error on Save. */}
          <div className="flex items-center gap-3">
            <Button size="sm" disabled={isHistorical} onClick={() => { setFormData(emptyForm); addErrors.reset(); setAddImeiDup(false); setIsAddModalOpen(true); }} className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
              <Plus className="h-3.5 w-3.5" /> Add Item
            </Button>
          </div>
        </div>
      }
    >
      <DataTable
        columns={columns}
        rows={displayedItems}
        rowKey={item => item.id}
        loading={rowsLoading}
        toolbar={toolbar}
        emptyMessage="No items found."
        fill
        pagination={pagination}
        footer={atSearchLimit ? (
          <div className="border-t border-slate-100 bg-slate-50/50 px-4 py-2.5">
            <p className="text-xs text-slate-400">Showing top 50 matches — refine your search to narrow results.</p>
          </div>
        ) : undefined}
      />

      {/* Add Item Modal — field errors inline (touched → validate, Save →
          validate all, focus the first invalid field; IMEI/RAM-ROM prevent
          impossible characters as the user types). */}
      <Modal isOpen={isAddModalOpen} onClose={() => setIsAddModalOpen(false)} title="Add Inventory Item"
      hideClose
        footer={<><Button variant="outline" onClick={() => setIsAddModalOpen(false)}>Cancel</Button><Button onClick={handleSaveItem}>Save Item</Button></>}>
        {(() => {
          const errors = validateForm(formData);
          const E = (field: keyof InventoryFormErrors) => addErrors.show(field, errors[field]);
          return (
            <div className="grid grid-cols-2 gap-3">
              {([['brand','Brand','e.g. Apple'],['model','Model','e.g. iPhone 15'],['ram_rom','RAM / ROM','12/256'],['color','Color','Black']] as const).map(([field, label, ph]) => (
                <Field key={field} label={label} required error={E(field)}
                  hint={field === 'ram_rom' ? 'Example: 12/256' : undefined}>
                  {field === 'ram_rom'
                    ? <RamRomInput placeholder={ph} value={formData.ram_rom} onBlur={() => addErrors.touch('ram_rom')}
                        onChange={v => setFormData(p => ({ ...p, ram_rom: v }))} className="text-xs" />
                    : <Input placeholder={ph} value={(formData as any)[field]} onBlur={() => addErrors.touch(field)}
                        onChange={e => setFormData(p => ({ ...p, [field]: e.target.value }))} className="text-xs" />}
                </Field>
              ))}
              <Field label="IMEI" required className="col-span-2"
                error={E('imei') ?? (addImeiDup ? 'This IMEI is already in stock.' : null)}
                hint={imeiProgress(formData.imei)}>
                <ImeiInput placeholder="15-digit IMEI" value={formData.imei} onBlur={() => addErrors.touch('imei')}
                  onChange={v => { setFormData(p => ({ ...p, imei: v })); if (addImeiDup) setAddImeiDup(false); }} className="font-mono text-xs" />
              </Field>
              <Field label="Purchase Price" required error={E('purchase_price')}>
                <MoneyInput placeholder="0.00" value={formData.purchase_price} onBlur={() => addErrors.touch('purchase_price')}
                  onChange={v => setFormData(p => ({ ...p, purchase_price: v }))} className="text-xs" />
              </Field>
              <Field label="Selling Price / MRP" required error={E('base_selling_price')}>
                <MoneyInput placeholder="0.00" value={formData.base_selling_price} onBlur={() => addErrors.touch('base_selling_price')}
                  onChange={v => setFormData(p => ({ ...p, base_selling_price: v }))} className="text-xs" />
              </Field>
            </div>
          );
        })()}
      </Modal>

      {/* View / Edit Item Modal */}
      <Modal
        isOpen={isViewModalOpen}
        onClose={closeViewModal}
        title={isEditMode ? 'Edit Inventory Item' : 'Item Details'}
        hideClose
        footer={
          isEditMode ? (
            <>
              <Button variant="outline" onClick={exitEditMode} disabled={isSaving}>Cancel</Button>
              <Button onClick={handleEditItem} isLoading={isSaving}>Save Changes</Button>
            </>
          ) : (
            <div className="flex items-center gap-2 w-full justify-between">
              <div>
                {!isHistorical && (
                  <Button variant="outline" onClick={() => enterEditMode()} className="gap-1.5">
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </Button>
                )}
              </div>
              <Button variant="outline" onClick={closeViewModal}>Close</Button>
            </div>
          )
        }
      >
        {selectedItem && !isEditMode && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
              <div className="p-2 bg-white border border-slate-200 rounded-lg"><Smartphone className="h-5 w-5 text-slate-500" /></div>
              <div>
                <p className="text-sm font-semibold text-slate-900">{selectedItem.brand} {selectedItem.model}</p>
                <p className="text-xs text-slate-400 font-mono">{selectedItem.imei}</p>
              </div>
              <span className={cn('ml-auto text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded', selectedItem.status === 'in_stock' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                {selectedItem.status === 'in_stock' ? 'In Stock' : 'Sold'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Specs</p><p className="text-xs font-medium text-slate-900">{selectedItem.ram_rom} · {selectedItem.color}</p></div>
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Source</p><p className="text-xs font-medium text-slate-900 capitalize">{selectedItem.source ? selectedItem.source.replace('_', ' ') : '—'}</p></div>
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Purchase Price</p><p className="text-sm font-semibold text-slate-900 tabular-nums">{Number(selectedItem.purchase_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</p></div>
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-100"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Selling Price</p><p className="text-sm font-semibold text-slate-900 tabular-nums">{Number(selectedItem.base_selling_price).toLocaleString('en-IN', { minimumFractionDigits: 2 })} Rs.</p></div>
            </div>
          </div>
        )}

        {selectedItem && isEditMode && (
          <div className="space-y-4">
            {selectedItem.status === 'sold' && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                <p className="text-xs text-amber-700 font-medium">This item has been sold — its identity (brand, model, IMEI, specs, color) is locked as historical record. Only the prices can still be adjusted; changes never affect the linked sale record.</p>
              </div>
            )}
            {(() => {
              const errors = validateForm(editFormData);
              const E = (field: keyof InventoryFormErrors) => editErrors.show(field, errors[field]);
              const locked = selectedItem.status === 'sold';
              return (
                <div className="grid grid-cols-2 gap-3">
                  {([['brand','Brand','e.g. Apple'],['model','Model','e.g. iPhone 15'],['ram_rom','RAM / ROM','12/256'],['color','Color','Black']] as const).map(([field, label, ph]) => (
                    <Field key={field} label={label} required error={E(field)}
                      hint={field === 'ram_rom' ? 'Example: 12/256' : undefined}>
                      {field === 'ram_rom'
                        ? <RamRomInput placeholder={ph} value={editFormData.ram_rom} disabled={locked}
                            onBlur={() => editErrors.touch('ram_rom')}
                            onChange={v => setEditFormData(p => ({ ...p, ram_rom: v }))} className="text-xs" />
                        : <Input placeholder={ph} value={(editFormData as any)[field]} disabled={locked}
                            onBlur={() => editErrors.touch(field)}
                            onChange={e => setEditFormData(p => ({ ...p, [field]: e.target.value }))} className="text-xs" />}
                    </Field>
                  ))}
                  <Field label="IMEI" required className="col-span-2"
                    error={E('imei') ?? (editImeiDup ? 'This IMEI is already in stock.' : null)}
                    hint={imeiProgress(editFormData.imei)}>
                    <ImeiInput placeholder="15-digit IMEI" value={editFormData.imei} disabled={locked}
                      onBlur={() => editErrors.touch('imei')}
                      onChange={v => { setEditFormData(p => ({ ...p, imei: v })); if (editImeiDup) setEditImeiDup(false); }} className="font-mono text-xs" />
                  </Field>
                  <Field label="Purchase Price" required error={E('purchase_price')}>
                    <MoneyInput placeholder="0.00" value={editFormData.purchase_price} onBlur={() => editErrors.touch('purchase_price')}
                      onChange={v => setEditFormData(p => ({ ...p, purchase_price: v }))} className="text-xs" />
                  </Field>
                  <Field label="Selling Price / MRP" required error={E('base_selling_price')}>
                    <MoneyInput placeholder="0.00" value={editFormData.base_selling_price} onBlur={() => editErrors.touch('base_selling_price')}
                      onChange={v => setEditFormData(p => ({ ...p, base_selling_price: v }))} className="text-xs" />
                  </Field>
                </div>
              );
            })()}
          </div>
        )}
      </Modal>
    </ListPage>
  );
}
