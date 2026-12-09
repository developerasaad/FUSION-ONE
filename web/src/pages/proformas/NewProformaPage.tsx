// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * New Quotation — the ProformaEditor in create mode. Quotations quote
 * REAL in-stock devices at quoted prices; creating one never touches
 * inventory, payments, or accounting.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useToast } from '@/components/ui/Toast';
import { PageHeader } from '@/components/PageHeader';
import { PageContainer } from '@/components/ui/PageContainer';
import { PartyFormModal } from '@/components/parties/PartyFormModal';
import { ProformaEditor } from '@/components/proformas/ProformaEditor';
import { createProforma } from '@/features/proformas/mutations';
import { invalidateProformas, invalidateParties } from '@/features/invalidate';

export default function NewProformaPage() {
  const navigate = useNavigate();
  // New quotations post into the single OPEN year — the backend resolves it
  // authoritatively (no frontend FY-list prerequisite). Historical browse
  // (a closed year) is read-only — writes are rejected.
  const { isHistorical } = useHistoricalFY();
  const { error, success } = useToast();

  const [isSaving, setIsSaving] = useState(false);
  const [isPartyModalOpen, setIsPartyModalOpen] = useState(false);
  const [partyId, setPartyId] = useState('');

  const handleSave = async (value: {
    partyId: string;
    date: string;
    discount: number;
    items: Array<{ inventory_item_id: string; rate: number }>;
    tradeIns: Array<{ description: string; qty: number | null; rate: number }>;
  }) => {
    if (isHistorical) return; // read-only historical browse — no writes
    setIsSaving(true);
    try {
      // One transactional RPC: counter + quotation + quoted items +
      // proposed trade-ins (totals computed server-side). The backend
      // resolves the open year (no financial_year_id in the payload).
      const { proformaId, billNumber } = await createProforma({
        partyId: value.partyId,
        date: value.date,
        discount: value.discount,
        items: value.items,
        tradeIns: value.tradeIns,
      });

      success('Success', `Quotation ${billNumber} created!`);

      await invalidateProformas();

      // Successful save replaces the editor entry with the resulting
      // quotation — Back from the detail returns to where the editor was
      // entered from (Proformas, …), never to the completed editor.
      navigate(`/proformas/${proformaId}`, { replace: true });
    } catch (err: any) {
      error('Error', err.message || 'Failed to create quotation.');
      setIsSaving(false);
    }
  };

  // Loading contract: there is no detail query here — the REAL editor
  // renders from frame 1. The backend resolves the open year; the date is
  // validated server-side. Only historical browse blocks the save.

  const saveUnavailableReason = isHistorical
    ? 'Historical year — new documents can only be created in the open financial year.'
    : undefined;

  return (
    <PageContainer variant="wide">
      <div className="space-y-5">
        <PageHeader
          title="New Quotation"
          subtitle="Quote in-stock devices with their prices and proposed exchange terms."
          backTo="/proformas"
          backLabel="Back to Proforma"
        />

        <ProformaEditor
          mode="create"
          fy={null}
          isSaving={isSaving}
          submitLabel="Save Quotation"
          saveUnavailableReason={saveUnavailableReason}
          partyId={partyId}
          onPartyChange={setPartyId}
          onSubmit={handleSave}
          onPartyModalOpen={() => setIsPartyModalOpen(true)}
        />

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
