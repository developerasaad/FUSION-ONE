// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ExistingDevicePickerModal — the existing-device picker for the New
 * Purchase form (Inventory-to-Purchase integration, migration 0020).
 *
 * Lists devices from the WHOLE current stock (global scope, migration
 * 0022 — acquisition year does not matter) whose acquisition has never
 * been recorded on a supplier bill (in stock OR already sold — the
 * eligible set comes from the ONE database-authoritative RPC,
 * list_purchase_eligible_items, via usePurchaseEligibleItems). Selecting a
 * device appends an existing-device line to the purchase; the modal stays
 * open so several devices can be added in one visit, and already-selected
 * devices disappear from the list.
 */
import { useMemo, useState } from 'react';
import { Search, Smartphone } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { cn } from '@/components/ui/utils';
import type { PurchaseEligibleItem } from '@/features/purchases/api';
import { formatMoney } from '@/features/validation/fields';

export interface ExistingDevicePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The eligible devices from the whole current stock (from usePurchaseEligibleItems). */
  devices: PurchaseEligibleItem[];
  /** Devices already on the purchase bill — hidden from the list. */
  excludeIds: string[];
  onSelect: (device: PurchaseEligibleItem) => void;
}

export function ExistingDevicePickerModal({
  isOpen,
  onClose,
  devices,
  excludeIds,
  onSelect,
}: ExistingDevicePickerModalProps) {
  const [query, setQuery] = useState('');

  const excluded = useMemo(() => new Set(excludeIds), [excludeIds]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices
      .filter((d) => !excluded.has(d.id))
      .filter((d) => {
        if (!q) return true;
        const haystack = `${d.brand} ${d.model} ${d.imei} ${d.ram_rom ?? ''} ${d.color ?? ''}`.toLowerCase();
        return haystack.includes(q);
      });
  }, [devices, excluded, query]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Add Existing Device"
      footer={
        <div className="flex items-center justify-between w-full">
          <p className="text-[11px] text-slate-400">
            Devices whose acquisition is not yet recorded on any supplier bill — in stock or already sold.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 ml-3 h-8 px-3 rounded-md text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
          >
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <Input
          icon={<Search className="h-4 w-4" />}
          placeholder="Search by brand, model or IMEI…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <div className="max-h-80 overflow-y-auto -mx-1 px-1 space-y-1.5">
          {rows.length === 0 && (
            <p className="py-8 text-center text-xs text-slate-400">
              {devices.length === 0
                ? 'No eligible devices in the whole current stock.'
                : excludeIds.length >= devices.length
                  ? 'All eligible devices are already on this bill.'
                  : 'No matching devices.'}
            </p>
          )}
          {rows.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => onSelect(d)}
              className="w-full flex items-center gap-3 rounded-lg border border-slate-100 bg-white p-2.5 text-left hover:border-indigo-200 hover:bg-indigo-50/40 transition-colors"
            >
              <div className="p-1.5 bg-slate-50 border border-slate-200 rounded-md">
                <Smartphone className="h-4 w-4 text-slate-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-900 truncate">
                  {d.brand} {d.model}
                </p>
                <p className="text-[11px] text-slate-400 font-mono truncate">{d.imei}</p>
                <p className="text-[11px] text-slate-400 truncate">
                  {[d.ram_rom, d.color].filter(Boolean).join(' · ') || '—'}
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-xs font-semibold text-slate-900 tabular-nums">{formatMoney(d.purchase_price)}</p>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">recorded cost</p>
              </div>
              <span
                className={cn(
                  'shrink-0 inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider',
                  d.status === 'in_stock' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500',
                )}
              >
                {d.status === 'in_stock' ? 'In Stock' : 'Sold'}
              </span>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
