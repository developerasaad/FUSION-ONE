// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { usePurchaseDetail } from '@/features/purchases/api';
import { Wallet, ClipboardList } from 'lucide-react';
import { useInvoicePdf } from '@/features/invoice/useInvoicePdf';
import { useInvoiceDocumentActions } from '@/features/invoice/useInvoiceDocumentActions';
import { perfTraceMount } from '@/platform/perf';
import { InvoicePdfViewer } from '@/components/invoice/InvoicePdfViewer';
import { InvoiceViewLayout } from '@/components/invoice/InvoiceViewLayout';
import { InvoiceViewError } from '@/components/invoice/InvoiceViewError';
import { InvoiceSidebar, SidebarButton, SidebarSectionLabel } from '@/components/invoice/InvoiceSidebar';
import { deriveInvoiceStatus, InvoiceStatusPill } from '@/components/invoice/invoiceStatus';
import { PageHeader } from '@/components/PageHeader';
import { useHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import { useToast } from '@/components/ui/Toast';
import { PaymentDialog } from '@/components/payments/PaymentDialog';
import type { PaymentDialogInvoice } from '@/components/payments/PaymentDialog';
import { PaymentsDialog } from '@/components/payments/PaymentsDialog';

export default function PurchaseViewPage() {
  const { id } = useParams() as { id: string };
  const { isHistorical } = useHistoricalFY();
  const { error: toastError } = useToast();

  // The purchase detail — ONE cached query (fixes audit D5).
  const detailQuery = usePurchaseDetail(id);
  const purchase = detailQuery.data?.purchase ?? null;
  // The invoice row is unresolved until the detail query delivers it. The
  // REAL page always renders: only the header's title/badge and the
  // sidebar's metadata VALUES are placeholder bars while `!purchase`, and
  // the data-dependent actions are disabled.
  const isRowUnresolved = !purchase;

  // The invoice PDF — the EXISTING pipeline, presented in the viewer.
  const pdf = useInvoicePdf(id, 'purchase', detailQuery.data?.document?.version);

  // The document actions (Save PDF · Share · Print) — the ONE canonical
  // action layer, consuming the SAME artifact the viewer acquired: the
  // authoritative version is threaded through, so once the document is on
  // screen every action is an exact-version cache hit — zero backend PDF
  // requests. Share stays disabled until the artifact is in hand (the
  // native share sheet must open within the click's user activation).
  const documentActions = useInvoiceDocumentActions();
  const documentTarget = purchase && id ? {
    invoiceId: id,
    invoiceType: 'purchase' as const,
    version: detailQuery.data?.document?.version ?? null,
    isArtifactReady: pdf.status === 'ready' && !pdf.isRefreshing,
  } : null;

  // Dev-only trace point (no-op in production).
  useEffect(() => { perfTraceMount('mount'); }, []);

  useEffect(() => {
    if (pdf.error) toastError('Refresh Failed', pdf.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf.error]);

  // Pay — the SAME shared payment dialog the purchases list uses.
  // Same rule as the list row's PAY action: not cancelled, due > 0, and
  // NOT in historical (read-only) browse. Paying is decoupled from the
  // working year — a closed-year bill is still payable through the
  // open-year payment workflow (cross-year collection, 0023); only
  // historical browse hides the action. The backend authorizes the actual
  // payment.
  const isCancelled = purchase?.status === 'cancelled';
  const canPay = !isCancelled && Number(purchase?.due ?? 0) > 0 && !isHistorical;
  const [isPayOpen, setIsPayOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<PaymentDialogInvoice | null>(null);

  // Payments — the bill's payment history dialog (per-payment Send Receipt
  // + Send Payment Statement). Available for any bill, any year view.
  const [isPaymentsOpen, setIsPaymentsOpen] = useState(false);

  const openPay = () => {
    if (!purchase) return;
    setPayTarget({
      id: purchase.id,
      billNumber: purchase.bill_number,
      partyName: purchase.parties?.name ?? null,
      total: Number(purchase.total),
      paid: Number(purchase.paid),
      due: Number(purchase.due),
      date: purchase.date,
      status: purchase.status,
      financialYearId: purchase.financial_year_id,
    });
    setIsPayOpen(true);
  };

  const statusKey = deriveInvoiceStatus(
    purchase?.status,
    Number(purchase?.paid ?? 0),
    Number(purchase?.due ?? 0),
  );

  if (detailQuery.isError) {
    return (
      <InvoiceViewLayout
        header={
          <PageHeader
            title="Bill"
            subtitle="Purchase bill"
            backTo="/purchases"
            backLabel="Back to Purchases"
          />
        }
      >
        <div className="h-full min-h-0 flex items-center justify-center p-4 sm:p-6">
          <InvoiceViewError
            message="The invoice could not be loaded. Please try again."
            onRetry={() => detailQuery.refetch()}
          />
        </div>
      </InvoiceViewLayout>
    );
  }

  return (
    <>
    <InvoiceViewLayout
      /* ── Page header — the shared PageHeader pattern (Party Detail): the
          bill number is the title with the payment status as its inline
          badge; kind + supplier form the subtitle. While the invoice row is
          unresolved the title shows a static "—" and the badge is omitted
          (the static subtitle renders immediately and the supplier name
          simply completes it). ── */
      header={
        <PageHeader
          title={
            <span className="font-mono">
              {purchase?.bill_number ?? <span className="text-slate-300">—</span>}
            </span>
          }
          badge={
            purchase
              ? <InvoiceStatusPill status={statusKey} />
              : null
          }
          subtitle={
            purchase?.parties?.name
              ? `Purchase bill · ${purchase.parties.name}`
              : 'Purchase bill'
          }
          backTo="/purchases"
          backLabel="Back to Purchases"
        />
      }
      /* ── Action sidebar — stationary beside the document ── */
      sidebar={
        <InvoiceSidebar
          invoiceId={id}
          invoiceType="purchase"
          invoiceNumber={purchase?.bill_number}
          customer={isRowUnresolved ? '—' : (purchase.parties?.name ?? null)}
          date={isRowUnresolved ? '—' : purchase.date}
          isInfoLoading={isRowUnresolved}
          onDownloadPdf={() => { if (documentTarget) void documentActions.save(documentTarget); }}
          isPdfLoading={documentActions.isSaving}
          isPdfDisabled={!documentTarget}
          onSharePdf={() => { if (documentTarget) void documentActions.share(documentTarget); }}
          isShareLoading={documentActions.isSharing}
          isShareDisabled={!documentActions.canShare(documentTarget)}
          onPrintPdf={() => { if (documentTarget) void documentActions.print(documentTarget); }}
          isPrintLoading={documentActions.isPrinting}
          isPrintDisabled={!documentTarget}
        >
          {/* Payments — decoupled from the working year: an old bill is
              payable (and its history viewable) from ANY year view; the
              payment itself is recorded in the OPEN year. Pay needs the
              bill row — while it is unresolved the REAL button renders
              disabled; once resolved today's exact availability rule
              applies (not cancelled, due > 0, open year). */}
          <SidebarSectionLabel>Payment</SidebarSectionLabel>
          {(canPay || isRowUnresolved) && (
            <SidebarButton icon={Wallet} label="Pay Party" onClick={openPay} disabled={isRowUnresolved} />
          )}
          {/* The bill's payment history: every payment (including the
              initial one) + per-payment Send Receipt + Send Payment
              Statement. Needs the row. */}
          <SidebarButton icon={ClipboardList} label="Payments" onClick={() => setIsPaymentsOpen(true)} disabled={isRowUnresolved} />
        </InvoiceSidebar>
      }
    >
      {/* The PDF is the invoice — the workspace's only scrollable area. The
          regenerate action lives in the preview controls (invoice-specific,
          never a page-level Refresh). */}
      <InvoicePdfViewer
        blob={pdf.blob}
        status={pdf.status}
        error={pdf.error}
        onRetry={pdf.refresh}
        isRefreshing={pdf.isRefreshing}
        onRegenerate={pdf.refresh}
      />
    </InvoiceViewLayout>

      {/* ── Pay (shared with the purchases list) ── */}
      <PaymentDialog open={isPayOpen} onClose={() => setIsPayOpen(false)} invoiceType="purchase" invoice={payTarget} />

      {/* ── Payments (the bill's payment history + receipt/statement
          message actions) ── */}
      <PaymentsDialog
        open={isPaymentsOpen}
        onClose={() => setIsPaymentsOpen(false)}
        invoiceType="purchase"
        invoice={purchase ? {
          id: purchase.id,
          billNumber: purchase.bill_number,
          partyName: purchase.parties?.name ?? null,
          total: Number(purchase.total),
          paid: Number(purchase.paid),
          due: Number(purchase.due),
        } : null}
      />
    </>
  );
}
