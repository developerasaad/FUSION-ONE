// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { invalidatePurchases, invalidateInventory, invalidateParties } from '@/features/invalidate';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useToast } from '@/components/ui/Toast';
import { Tooltip } from '@/components/ui/Tooltip';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { MoneyInput } from '@/components/ui/MoneyInput';
import { ImeiInput } from '@/components/ui/ImeiInput';
import { RamRomInput } from '@/components/ui/RamRomInput';
import { Field, SectionCard, SummaryLine } from '@/components/ui/form';
import { cn } from '@/components/ui/utils';
import { PartyFormModal } from '@/components/parties/PartyFormModal';
import { PartyCombobox } from '@/components/parties/PartyCombobox';
import { ExistingDevicePickerModal } from '@/components/purchases/ExistingDevicePickerModal';
import { PageHeader } from '@/components/PageHeader';
import { Plus, Search, Trash2, AlertTriangle } from 'lucide-react';
import { useBankAccounts, usePaymentModes } from '@/features/accounts/api';
import { usePurchaseEligibleItems, type PurchaseEligibleItem } from '@/features/purchases/api';
import { createPurchase } from '@/features/purchases/mutations';
import { imeiProgress, formatMoney } from '@/features/validation/fields';
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors';
import { PageContainer } from '@/components/ui/PageContainer';
import { validateInventoryForm, isInventoryFormValid, type InventoryFormErrors } from '@/features/inventory/api';

interface PhoneItem {
  id: string; // temp id for UI list
  /**
   * Present only on an existing-device line (Type A): the inventory record
   * whose acquisition this bill documents. The device's identity comes from
   * that record — the identity fields below are read-only display values.
   */
  inventory_item_id?: string;
  /** The referenced device's inventory status (Type A display only). */
  existingStatus?: 'in_stock' | 'sold';
  /** The device's recorded cost before this bill (Type A reference hint). */
  recordedCost?: number;
  brand: string;
  model: string;
  imei: string;
  ram_rom: string;
  color: string;
  purchase_price: string;
  base_selling_price: string;
}

const emptyItem = (): PhoneItem => ({
  id: Math.random().toString(),
  brand: '', model: '', imei: '', ram_rom: '', color: '', purchase_price: '', base_selling_price: '',
});

/** An existing-device line seeded from its inventory record (Type A). */
const existingItemFrom = (device: PurchaseEligibleItem): PhoneItem => ({
  id: Math.random().toString(),
  inventory_item_id: device.id,
  existingStatus: device.status,
  recordedCost: Number(device.purchase_price),
  // Identity from the record — read-only display values.
  brand: device.brand,
  model: device.model,
  imei: device.imei,
  ram_rom: device.ram_rom ?? '',
  color: device.color ?? '',
  // Prefilled with the recorded cost as reference — the user confirms the
  // actual supplier bill cost (never silently treated as confirmed).
  purchase_price: String(device.purchase_price),
  base_selling_price: String(device.base_selling_price),
});

export default function NewPurchasePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // New documents post into the single OPEN year — the backend resolves it
  // authoritatively (no frontend FY-list prerequisite). Historical browse
  // (a closed year) is read-only — writes are rejected.
  const { isHistorical } = useHistoricalFY();
  const { error, success } = useToast();

  const bankQuery = useBankAccounts();
  const modeQuery = usePaymentModes();
  const bankAccounts = bankQuery.data ?? [];
  const paymentModes = modeQuery.data ?? [];

  // The OPEN year's devices whose acquisition is not yet documented — the
  // set the Inventory "Add to Purchase" action and the in-form picker
  // share (the bill posts into that year). The database is authoritative
  // for eligibility; this is the display cache.
  const eligibleQuery = usePurchaseEligibleItems(null, false);
  const eligibleDevices = eligibleQuery.data ?? [];

  // Devices preselected through the Inventory action (?item=<id>, repeatable).
  // Search params keep the selection identifiable across refreshes and
  // back-navigation; the seed runs once per id per visit.
  const itemParams = useMemo(() => searchParams.getAll('item'), [searchParams]);
  const [seedDone, setSeedDone] = useState(itemParams.length === 0);
  const seededIds = useRef<Set<string>>(new Set());
  const staleNotified = useRef(false);

  // Loading contract: the form is NEVER blocked on the payment metadata —
  // the bank/mode queries feed only the two payment selects (disabled with
  // a "Loading…" placeholder until they land), and the ?item= preselection
  // seeds its rows when the eligible set arrives (the effect below). The
  // Save stays unavailable while the accounts query pends (its default
  // account comes from that list); everything else is live from frame 1.

  const [isSaving, setIsSaving] = useState(false);

  // Inline field errors — the app-wide interaction model (untouched →
  // quiet, blurred → validate, Save → validate all + focus first invalid).
  const fieldErrors = useFieldErrors();

  const [date, setDate] = useState('');
  const [partyId, setPartyId] = useState('');
  const [items, setItems] = useState<PhoneItem[]>(itemParams.length > 0 ? [] : [emptyItem()]);
  const [bankAccountId, setBankAccountId] = useState('');
  const [paymentModeId, setPaymentModeId] = useState('');
  const [paid, setPaid] = useState('');

  // Party Modal + existing-device picker.
  const [isPartyModalOpen, setIsPartyModalOpen] = useState(false);
  const [isPickerOpen, setIsPickerOpen] = useState(false);

  // Set default date to today — the backend validates the date against the
  // resolved open financial year authoritatively (no client-side FY bounds).
  useEffect(() => {
    if (!date) setDate(new Date().toISOString().split('T')[0]);
  }, [date]);

  // Seed the preselected existing devices once the eligible set is loaded.
  useEffect(() => {
    if (seedDone) return;
    if (eligibleQuery.isLoading) return;
    const byId = new Map(eligibleDevices.map((d) => [d.id, d]));
    for (const paramId of itemParams) {
      if (seededIds.current.has(paramId)) continue;
      seededIds.current.add(paramId);
      const device = byId.get(paramId);
      if (!device) {
        if (!staleNotified.current) {
          staleNotified.current = true;
          error('Device Unavailable', 'A selected device is no longer eligible for purchase linkage — it was not added to this bill.');
        }
        continue;
      }
      setItems((prev) =>
        prev.some((it) => it.inventory_item_id === device.id) ? prev : [...prev, existingItemFrom(device)],
      );
    }
    // Every preselection stale (nothing seeded) → open with a fresh blank
    // line so the form is usable immediately.
    setItems((prev) => (prev.length === 0 ? [emptyItem()] : prev));
    setSeedDone(true);
  }, [seedDone, eligibleQuery.isLoading, eligibleDevices, itemParams, error]);

  const total = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.purchase_price) || 0), 0);
  }, [items]);

  const due = useMemo(() => {
    return Math.max(0, total - (Number(paid) || 0));
  }, [total, paid]);

  // The selected account's payment modes (computed before the validation
  // memo so the empty-modes guidance is part of the same render truth).
  const selectedBank = bankAccounts.find(b => b.id === bankAccountId);
  const applicableModes = paymentModes.filter(m => m.bank_account_id === bankAccountId);
  // A non-cash account with NO configured payment modes: the required mode
  // dropdown would otherwise have nothing to select — guide the user to add
  // one (the guidance is also the submit error, never "Select a payment
  // mode." with an empty list).
  const noModesAvailable = !!selectedBank && !selectedBank.is_cash && applicableModes.length === 0;

  const handleAddItem = () => {
    setItems([...items, emptyItem()]);
  };

  const handleSelectExisting = (device: PurchaseEligibleItem) => {
    setItems((prev) =>
      prev.some((it) => it.inventory_item_id === device.id) ? prev : [...prev, existingItemFrom(device)],
    );
  };

  const handleRemoveItem = (id: string) => {
    if (items.length === 1) return;
    setItems(items.filter(item => item.id !== id));
  };

  const handleItemChange = (id: string, field: keyof PhoneItem, value: string) => {
    setItems(items.map(item => {
      if (item.id !== id) return item;
      // An existing-device line's identity is fixed to its inventory record;
      // only the confirmed acquisition cost is editable.
      if (item.inventory_item_id && field !== 'purchase_price') return item;
      return { ...item, [field]: value };
    }));
  };

  // ── Validation (per field, computed each render; canonical validators) ──
  // A new-device row has exactly the inventory form's field set — the ONE
  // shared per-field validator. An existing-device row validates only its
  // confirmed cost (identity comes from the database record); its IMEI
  // still participates in the in-bill duplicate check below.
  const rowErrors = useMemo(() => {
    const map = new Map<string, InventoryFormErrors & { duplicate: string | null }>();
    const seen = new Map<string, number>();
    items.forEach((item, index) => {
      const base: InventoryFormErrors = item.inventory_item_id
        ? {
            brand: null,
            model: null,
            imei: null,
            ram_rom: null,
            color: null,
            purchase_price: Number(item.purchase_price) >= 0 && item.purchase_price !== '' && !Number.isNaN(Number(item.purchase_price))
              ? null
              : 'Enter a valid purchase price.',
            base_selling_price: null,
          }
        : validateInventoryForm(item);
      const trimmed = item.imei.trim();
      const firstIndex = seen.get(trimmed);
      const duplicate = trimmed && firstIndex !== undefined && firstIndex !== index
        ? 'This IMEI is already in the list.'
        : null;
      if (trimmed && firstIndex === undefined) seen.set(trimmed, index);
      map.set(item.id, { ...base, duplicate });
    });
    return map;
  }, [items]);

  const headerErrors = useMemo(() => ({
    date: !date ? 'Date is required.' : null,
    party: partyId ? null : 'Select a supplier.',
    paid: (() => {
      const nPaid = Number(paid) || 0;
      if (nPaid < 0) return 'Paid amount cannot be negative.';
      if (nPaid > total) return 'Paid amount cannot be greater than the invoice total.';
      return null;
    })(),
    account: (() => {
      const nPaid = Number(paid) || 0;
      if (nPaid <= 0) return null;
      if (!bankAccountId) return 'Select an account for the payment.';
      const bk = bankAccounts.find(b => b.id === bankAccountId);
      if (!bk?.is_cash && !paymentModeId) {
        return applicableModes.length === 0 ? 'Add a payment mode to this account first.' : 'Select a payment mode.';
      }
      return null;
    })(),
  }), [date, partyId, paid, total, bankAccountId, paymentModeId, bankAccounts, applicableModes.length]);

  const hasErrors =
    Object.values(headerErrors).some(Boolean) ||
    [...rowErrors.values()].some(e => !isInventoryFormValid(e) || e.duplicate);

  const handleSave = async () => {
    if (isHistorical) return; // read-only historical browse — no writes

    // Validate the complete form; show every field's error inline and focus
    // the first invalid field — no validation toast.
    fieldErrors.beginSubmit();
    if (hasErrors) { focusFirstInvalid(); return; }

    const nPaid = Number(paid) || 0;

    setIsSaving(true);
    try {
        const { purchaseId, billNumber } = await createPurchase({
          partyId,
          date,
          items,
          total,
          paid: nPaid,
          due,
          bankAccountId: bankAccountId || bankAccounts[0].id,
          paymentModeId,
        });

        success('Success', `Purchase ${billNumber} created!`);
        await Promise.all([
          invalidatePurchases(),
          invalidateInventory(),
        ]);

        // Successful save replaces the editor entry with the resulting
        // bill — Back from the detail returns to where the editor was
        // entered from (Purchases, …), never to the completed editor.
        navigate(`/purchases/${purchaseId}`, { replace: true });

    } catch (err: unknown) {
        setIsSaving(false);
        // P0001 business messages (including the acquisition-status
        // change rejection) pass through verbatim; the entered form stays.
        error('Error', err instanceof Error ? err.message : 'Failed to save purchase.');
    }
  };

  // (No whole-form loading state: the real form renders immediately; see
  //  the loading-contract note above.)
  return (
    <PageContainer variant="wide">
    <div className="space-y-5">
      <PageHeader
        title="New Purchase"
        subtitle="Add phones to inventory via purchase bill."
        backTo="/purchases"
        backLabel="Back to Purchases"
      />

      <div className="space-y-5">
        {/* Bill header */}
        <SectionCard title="Bill Details">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label="Date" required error={fieldErrors.show('date', headerErrors.date)}>
              <Input
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
                onBlur={() => fieldErrors.touch('date')}
              />
            </Field>
            <Field label="Supplier" required error={fieldErrors.show('party', headerErrors.party)}>
              <PartyCombobox
                value={partyId}
                onChange={v => setPartyId(v)}
                onNew={() => setIsPartyModalOpen(true)}
                placeholder="Search supplier…"
              />
            </Field>
          </div>
        </SectionCard>

        {/* Items — ONE section, blocks separated by quiet dividers. Row
            fields validate inline (same contracts as the inventory form);
            existing-device lines carry their record's identity read-only. */}
        <SectionCard title="Phones Received">
          <div className="divide-y divide-slate-100">
            {items.map((item, index) => {
              const err = rowErrors.get(item.id)!;
              const isExisting = !!item.inventory_item_id;
              const E = (field: keyof InventoryFormErrors | 'duplicate') =>
                fieldErrors.show(`${field}-${item.id}`, err[field]);
              return (
              <div key={item.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex items-center gap-2 mb-3">
                  <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold flex items-center justify-center">{index + 1}</span>
                  <span className="text-xs font-medium text-slate-700 truncate">
                    {item.brand.trim() ? `${item.brand} ${item.model}`.trim() : `Phone ${index + 1}`}
                  </span>
                  {isExisting && (
                    <span className={cn('inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider',
                      item.existingStatus === 'sold' ? 'bg-slate-100 text-slate-500' : 'bg-emerald-50 text-emerald-700')}>
                      Existing · {item.existingStatus === 'sold' ? 'Sold' : 'In Stock'}
                    </span>
                  )}
                  {items.length > 1 && (
                    <Tooltip label="Remove this phone">
                      <button
                        onClick={() => handleRemoveItem(item.id)}
                        aria-label={`Remove phone ${index + 1}`}
                        className="ml-auto inline-flex items-center gap-1 h-7 px-2 rounded-md text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                      >
                        <Trash2 className="h-3 w-3" /> Remove
                      </button>
                    </Tooltip>
                  )}
                </div>
                {isExisting ? (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <Field label="Brand">
                    <Input value={item.brand} disabled readOnly />
                  </Field>
                  <Field label="Model">
                    <Input value={item.model} disabled readOnly />
                  </Field>
                  <Field label="IMEI" className="col-span-2">
                    <Input value={item.imei} disabled readOnly className="font-mono" />
                  </Field>
                  <Field label="RAM / ROM">
                    <Input value={item.ram_rom} disabled readOnly />
                  </Field>
                  <Field label="Color">
                    <Input value={item.color} disabled readOnly />
                  </Field>
                  <Field
                    label="Purchase Price (Bill Cost)"
                    required
                    error={E('purchase_price')}
                    hint={item.recordedCost !== undefined
                      ? `Recorded inventory cost ${formatMoney(item.recordedCost)} — not yet billed. Enter the cost confirmed by the supplier bill.`
                      : undefined}
                  >
                    <MoneyInput placeholder="0.00" value={item.purchase_price} onBlur={() => fieldErrors.touch(`purchase_price-${item.id}`)} onChange={v => handleItemChange(item.id, 'purchase_price', v)} />
                  </Field>
                  <Field label="Selling Price / MRP" hint="From the inventory record">
                    <Input value={formatMoney(item.base_selling_price)} disabled readOnly />
                  </Field>
                </div>
                ) : (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <Field label="Brand" required error={E('brand')}>
                    <Input placeholder="Apple" value={item.brand} onBlur={() => fieldErrors.touch(`brand-${item.id}`)} onChange={e => handleItemChange(item.id, 'brand', e.target.value)} />
                  </Field>
                  <Field label="Model" required error={E('model')}>
                    <Input placeholder="iPhone 15" value={item.model} onBlur={() => fieldErrors.touch(`model-${item.id}`)} onChange={e => handleItemChange(item.id, 'model', e.target.value)} />
                  </Field>
                  <Field label="IMEI (15 digits)" required className="col-span-2"
                    error={E('imei') ?? E('duplicate')} hint={imeiProgress(item.imei)}>
                    <ImeiInput placeholder="123456789012345" value={item.imei} onBlur={() => fieldErrors.touch(`imei-${item.id}`)}
                      onChange={v => handleItemChange(item.id, 'imei', v)} className="font-mono" />
                  </Field>
                  <Field label="RAM / ROM" required error={E('ram_rom')} hint="Example: 12/256">
                    <RamRomInput placeholder="12/256" value={item.ram_rom} onBlur={() => fieldErrors.touch(`ram_rom-${item.id}`)}
                      onChange={v => handleItemChange(item.id, 'ram_rom', v)} />
                  </Field>
                  <Field label="Color" required error={E('color')}>
                    <Input placeholder="Black" value={item.color} onBlur={() => fieldErrors.touch(`color-${item.id}`)} onChange={e => handleItemChange(item.id, 'color', e.target.value)} />
                  </Field>
                  <Field label="Purchase Price" required error={E('purchase_price')}>
                    <MoneyInput placeholder="0.00" value={item.purchase_price} onBlur={() => fieldErrors.touch(`purchase_price-${item.id}`)} onChange={v => handleItemChange(item.id, 'purchase_price', v)} />
                  </Field>
                  <Field label="Selling Price / MRP" required error={E('base_selling_price')}>
                    <MoneyInput placeholder="0.00" value={item.base_selling_price} onBlur={() => fieldErrors.touch(`base_selling_price-${item.id}`)} onChange={v => handleItemChange(item.id, 'base_selling_price', v)} />
                  </Field>
                </div>
                )}
              </div>
              );
            })}
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Button variant="outline" onClick={handleAddItem} className="w-full border-dashed text-indigo-600 bg-indigo-50/30 hover:bg-indigo-50">
              <Plus className="h-4 w-4" /> Add Another Phone
            </Button>
            <Button variant="outline" onClick={() => setIsPickerOpen(true)} className="w-full border-dashed text-indigo-600 bg-indigo-50/30 hover:bg-indigo-50">
              <Search className="h-4 w-4" /> Add Existing Device
            </Button>
          </div>
        </SectionCard>

        {/* Payment & Summary — the same field system and totals rhythm as the
            sale editor's sidebar, laid out for this full-width page */}
        <SectionCard title="Payment & Summary">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Payment details */}
            <div className="space-y-3">
              <Field label="Paid Now" className="max-w-[220px]" error={fieldErrors.show('paid', headerErrors.paid)}>
                <MoneyInput placeholder="0.00" value={paid} onBlur={() => fieldErrors.touch('paid')} onChange={setPaid} />
              </Field>
              {Number(paid) > 0 && (
                <div className="space-y-3 rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <Field label="From Account" required error={fieldErrors.show('account', headerErrors.account)}>
                    {/* Only this control waits for its query — disabled with
                        a Loading… placeholder while the accounts land. */}
                    <Select
                      value={bankAccountId}
                      onChange={v => {
                        setBankAccountId(v);
                        setPaymentModeId('');
                      }}
                      disabled={bankQuery.isLoading}
                      placeholder={bankQuery.isLoading ? 'Loading…' : undefined}
                      options={bankQuery.isLoading ? [] : [{ value: '', label: 'Select Account' }, ...bankAccounts.map(b => ({ value: b.id, label: `${b.name}${b.is_cash ? ' (Cash)' : ''}` }))]}
                    />
                  </Field>
                  {selectedBank && !selectedBank.is_cash && (
                    <Field
                      label="Payment Mode"
                      required
                      hint={noModesAvailable ? 'Add a payment mode to this account first.' : undefined}
                      error={fieldErrors.show('mode', headerErrors.account)}
                    >
                      <Select
                        value={paymentModeId}
                        onChange={v => setPaymentModeId(v)}
                        disabled={modeQuery.isLoading}
                        placeholder={modeQuery.isLoading ? 'Loading…' : undefined}
                        options={modeQuery.isLoading ? [] : [{ value: '', label: 'Select' }, ...applicableModes.map(m => ({ value: m.id, label: m.name }))]}
                      />
                    </Field>
                  )}
                </div>
              )}
            </div>

            {/* Totals — the soft inset panel (the sale sidebar's surface) */}
            <div className="space-y-3 rounded-lg border border-slate-100 bg-slate-50 p-3 md:self-start">
              <SummaryLine label="Items" value={items.length} valueClassName="font-medium" />
              <SummaryLine label="Paid" value={`- ${(Number(paid) || 0).toFixed(2)} Rs.`} labelClassName="text-emerald-700" valueClassName="font-medium text-emerald-700" />
              <SummaryLine
                label="Total"
                value={`${total.toFixed(2)} Rs.`}
                className="pt-2.5 border-t border-slate-200"
                labelClassName="text-sm font-bold text-slate-900"
                valueClassName="text-lg font-bold"
              />
              <SummaryLine
                label="Balance Due"
                value={`${due.toFixed(2)} Rs.`}
                labelClassName="font-bold text-slate-700"
                valueClassName={cn('text-lg font-bold', due > 0 ? 'text-rose-600' : 'text-slate-400')}
              />
            </div>
          </div>

          {/* Historical browse: a closed year is read-only — writes are
              rejected. The backend also rejects when no year is open. */}
          {isHistorical && (
            <div className="mt-5 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600 mt-px shrink-0" />
              <p className="text-[11px] text-amber-800 leading-snug">
                Historical year — new documents can only be created in the open financial year. Return to the current FY to create a purchase.
              </p>
            </div>
          )}

          <div className="mt-5 pt-4 border-t border-slate-100 flex justify-end gap-3">
            <Button variant="outline" onClick={() => navigate('/purchases')} disabled={isSaving}>Cancel</Button>
            <Button onClick={handleSave} isLoading={isSaving} disabled={isHistorical || bankQuery.isLoading} className="min-w-[140px] font-semibold">Save Purchase</Button>
          </div>
        </SectionCard>
      </div>

      <PartyFormModal
        isOpen={isPartyModalOpen}
        onClose={() => setIsPartyModalOpen(false)}
        onSuccess={(party) => {
          void invalidateParties();
          setPartyId(party.id);
        }}
      />

      <ExistingDevicePickerModal
        isOpen={isPickerOpen}
        onClose={() => setIsPickerOpen(false)}
        devices={eligibleDevices}
        excludeIds={items.map((it) => it.inventory_item_id).filter((v): v is string => !!v)}
        onSelect={handleSelectExisting}
      />
    </div>
    </PageContainer>
  );
}
