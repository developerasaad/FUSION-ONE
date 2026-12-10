// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Edit Quotation — the ProformaEditor in edit mode. Only ACTIVE
 * quotations in an open financial year are editable; saving is ONE
 * transactional RPC (update_proforma) that replaces the quoted lines and
 * proposed trade-ins wholesale and recomputes totals server-side. The
 * bill number is preserved (a revision, not a new document).
 */
import { useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useToast } from '@/components/ui/Toast';
import { PageHeader } from '@/components/PageHeader';
import { PageContainer } from '@/components/ui/PageContainer';
import { PartyFormModal } from '@/components/parties/PartyFormModal';
import { ProformaEditor } from '@/components/proformas/ProformaEditor';
import type { QuotedItemDraft, ProposedTradeInDraft } from '@/components/proformas/ProformaEditor';
import { useProformaEditView } from '@/features/proformas/api';
import type { ProformaItemRow } from '@/features/proformas/api';
import { updateProforma } from '@/features/proformas/mutations';
import { invalidateProformas, invalidateParties } from '@/features/invalidate';

/** Map the cached EDITABLE rows to editor drafts. Inventory-backed lines
 *  load their quoted price; legacy free-text lines load unmapped (the
 *  editor requires an explicit device selection before saving). Seeded
 *  ONLY from the editable representation (GET /api/proformas/{id}/edit) —
 *  the compact detail carries no per-line rows, so it can never
 *  initialize (or silently empty) a draft. */
function toDrafts(items: ProformaItemRow[] | undefined): {
  items: QuotedItemDraft[];
} {
  return {
    items: (items ?? []).map((item) => ({
      key: item.id,
      inventory_item_id: item.inventory_item_id ?? null,
      brand: item.inventory_items?.brand ?? '',
      model: item.inventory_items?.model ?? '',
      imei: item.inventory_items?.imei ?? '',
      ram_rom: item.inventory_items?.ram_rom ?? '',
      color: item.inventory_items?.color ?? '',
      base_selling_price: item.inventory_items
        ? String(item.inventory_items.base_selling_price ?? '')
        : '',
      rate: String(item.rate ?? ''),
      legacyDescription: item.inventory_item_id ? undefined : (item.description ?? undefined),
    })),
  };
}

export default function EditProformaPage() {
  const { id } = useParams() as { id: string };
  const navigate = useNavigate();
  // update_proforma posts into the quotation's OWN financial year, which
  // must be the OPEN one (the RPC rejects closed and upcoming years) — the
  // single open year is openYear, so the editor's bounds follow it and the
  // save is available only when the quotation lives there.
  const { isHistorical } = useHistoricalFY();
  const { error, success } = useToast();

  // The EDITABLE representation (GET /api/proformas/{id}/edit) — the one
  // view that carries the quoted lines and proposed trade-ins. The editor
  // seeds its drafts from THIS and only this; the save gate holds
  // submission until it has loaded (the compact detail view can never
  // initialize a draft — the data-loss guard this page enforces).
  const editQuery = useProformaEditView(id);
  const editable = editQuery.data;
  const proforma = editable?.proforma ?? null;

  const [isSaving, setIsSaving] = useState(false);
  const [isPartyModalOpen, setIsPartyModalOpen] = useState(false);
  const [partyId, setPartyId] = useState('');
  const [partyInitialized, setPartyInitialized] = useState(false);

  // Initialize the controlled party selection once the detail loads.
  if (!partyInitialized && proforma) {
    setPartyId(proforma.party_id);
    setPartyInitialized(true);
  }

  const drafts = useMemo(() => toDrafts(editable?.items), [editable?.items]);
  const tradeInDrafts = useMemo<ProposedTradeInDraft[]>(
    () =>
      (editable?.tradeIns ?? []).map((ti) => ({
        key: ti.id,
        description: ti.description,
        qty: ti.qty === null ? '' : String(ti.qty),
        rate: String(ti.rate ?? ''),
      })),
    [editable?.tradeIns],
  );

  // Guards: only an ACTIVE quotation can be edited.
  if (editQuery.isSuccess && proforma && proforma.status !== 'active') {
    error('Cannot Edit', `This quotation is ${proforma.status} and can no longer be edited.`);
    navigate(`/proformas/${id}`, { replace: true });
  }

  // Read-only presentation hint: historical browse (a closed year) is
  // read-only. The backend derives the FY from the quotation and rejects
  // edits to closed-year quotations authoritatively regardless.
  const isReadOnly = isHistorical;

  // Loading contract: the REAL editor renders from the first frame — the
  // whole form is held read-only while the EDITABLE representation
  // resolves (a <fieldset disabled> over the editor: inputs render with
  // their empty/pending values, every control disabled). The editor seeds
  // its values from `initial` at mount, so the remount key re-runs that
  // exact mechanism the moment the editable view arrives (a later refetch
  // of the same id never remounts — in-progress edits are never
  // clobbered). Save stays unavailable until the editable representation
  // has loaded — an editor seeded from anything less would silently
  // wholesale-replace the recorded lines with an empty draft.
  const editorPending = editQuery.isLoading || !editable;

  const handleSave = async (value: {
    partyId: string;
    date: string;
    discount: number;
    items: Array<{ inventory_item_id: string; rate: number }>;
    tradeIns: Array<{ description: string; qty: number | null; rate: number }>;
  }) => {
    // THE data-loss gate: saving requires the loaded EDITABLE
    // representation (the drafts' seed). Without it the PUT would
    // wholesale-replace the recorded lines with an unseeded draft.
    if (!editable || !proforma || isHistorical) return; // read-only historical browse — no writes
    setIsSaving(true);
    try {
      await updateProforma({
        proformaId: id,
        partyId: value.partyId,
        date: value.date,
        discount: value.discount,
        items: value.items,
        tradeIns: value.tradeIns,
      });
      await invalidateProformas(undefined, id);
      success('Saved', 'Quotation updated.');
      // Successful save replaces the editor entry with the resulting
      // quotation — Back from the detail follows the user's real history
      // (the quotation, or wherever the editor was entered from), never
      // back into the completed editor.
      navigate(`/proformas/${id}`, { replace: true });
    } catch (err: any) {
      error('Error', err.message || 'Failed to update the quotation.');
      setIsSaving(false);
    }
  };

  const saveUnavailableReason = editorPending
    ? 'Loading the quotation…'
    : isReadOnly
      ? 'Historical year — this quotation is read-only. Return to the current financial year to edit it.'
      : undefined;

  return (
    <PageContainer variant="wide">
      <div className="space-y-5">
        <PageHeader
          title={
            proforma ? (
              `Edit Quotation — ${proforma.bill_number}`
            ) : (
              <>
                Edit Quotation — <span className="text-slate-300" aria-label="Loading…">—</span>
              </>
            )
          }
          subtitle="Revise the quoted devices, prices, or proposed exchange terms."
          backTo={`/proformas/${id}`}
          backLabel="Back to Quotation"
        />

        {/* The real editor from frame 1, read-only while the row resolves —
            the remount key re-seeds from `initial` when it lands. */}
        <fieldset disabled={editorPending}>
          <ProformaEditor
            key={proforma ? `loaded-${id}` : `pending-${id}`}
            mode="edit"
            fy={null}
            isSaving={isSaving}
            submitLabel="Save Changes"
            saveUnavailableReason={saveUnavailableReason}
            partyId={partyId}
            onPartyChange={setPartyId}
            initial={
              proforma
                ? {
                    date: proforma.date,
                    discount: String(proforma.discount ?? '0'),
                    items: drafts.items,
                    tradeIns: tradeInDrafts,
                  }
                : undefined
            }
            onSubmit={handleSave}
            onPartyModalOpen={() => setIsPartyModalOpen(true)}
          />
        </fieldset>

        <PartyFormModal
          isOpen={isPartyModalOpen}
          onClose={() => setIsPartyModalOpen(false)}
          onSuccess={(party) => {
            void invalidateParties();
            setPartyId(party.id);
          }}
        />
      </div>
    </PageContainer>
  );
}
