// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Quotation detail — the document view plus its lifecycle actions:
 * Convert (the atomic conversion dialog), Edit (active only) and Void
 * (active only). A CONVERTED quotation is immutable history, linked to
 * its resulting sale.
 */
import { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useProformaDetail } from '@/features/proformas/api';
import { voidProforma } from '@/features/proformas/mutations';
import { invalidateProformas } from '@/features/invalidate';
import { ConvertProformaDialog } from '@/components/proformas/ConvertProformaDialog';
import { ShoppingCart, Pencil, Ban, X, FileText, ExternalLink } from 'lucide-react';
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
import { Button } from '@/components/ui/Button';

export default function ProformaViewPage() {
  const navigate = useNavigate();
  const { id } = useParams() as { id: string };
  const { error: toastError, success: toastSuccess } = useToast();
  // The quotation's lifecycle actions (edit / void / convert) post into its
  // OWN financial year; the backend re-validates authoritatively on every
  // write. In normal mode the quotation's own FY is the operating (open)
  // year; only a deliberate historical browse (`?fy=<closed-id>`) makes
  // the surface read-only.
  const { isHistorical } = useHistoricalFY();

  // Cached detail query (all four fetches parallel — fixes audit D15).
  const detailQuery = useProformaDetail(id);
  const pData = detailQuery.data?.proforma ?? null;
  // The converted-sale link comes with the detail response itself (§43) —
  // no separate full-FY sales scan.
  const convertedSale = detailQuery.data?.convertedSale ?? null;
  // The AUTHORITATIVE action capabilities + the honest recorded-line counts
  // (the compact view's contract: counts + actions, never per-line rows).
  const actions = detailQuery.data?.actions ?? null;
  const counts = detailQuery.data?.counts ?? null;
  // The quotation row is unresolved until the detail query delivers it. The
  // REAL page always renders: only the header's title/badge and the
  // sidebar's metadata VALUES are placeholder bars while `!pData`, and the
  // data-dependent actions are disabled.
  const isRowUnresolved = !pData;

  // The invoice PDF — the EXISTING pipeline, presented in the viewer.
  const pdf = useInvoicePdf(id, 'proforma', detailQuery.data?.document?.version);

  // The document actions (Save PDF · Share · Print) — the ONE canonical
  // action layer, consuming the SAME artifact the viewer acquired: the
  // authoritative version is threaded through, so once the document is on
  // screen every action is an exact-version cache hit — zero backend PDF
  // requests. Share stays disabled until the artifact is in hand (the
  // native share sheet must open within the click's user activation).
  const documentActions = useInvoiceDocumentActions();
  const documentTarget = pData && id ? {
    invoiceId: id,
    invoiceType: 'proforma' as const,
    version: detailQuery.data?.document?.version ?? null,
    isArtifactReady: pdf.status === 'ready' && !pdf.isRefreshing,
  } : null;

  // Dev-only trace point (no-op in production).
  useEffect(() => { perfTraceMount('mount'); }, []);

  useEffect(() => {
    if (pdf.error) toastError('Refresh Failed', pdf.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf.error]);

  // Lifecycle dialogs / actions.
  const [isConvertOpen, setIsConvertOpen] = useState(false);
  const [showVoidDialog, setShowVoidDialog] = useState(false);
  const [isVoiding, setIsVoiding] = useState(false);


  const handleVoid = async () => {
    setIsVoiding(true);
    try {
      await voidProforma(id);
      // Voiding affects the quotation's own year's surfaces.
      await invalidateProformas(undefined, id);
      toastSuccess('Voided', `${pData?.bill_number} has been voided.`);
      setShowVoidDialog(false);
    } catch (err: any) {
      // Deterministic domain error from the RPC — surfaced, never swallowed.
      toastError('Cannot Void', err.message || 'Failed to void the quotation.');
    } finally {
      setIsVoiding(false);
    }
  };

  const statusKey = deriveInvoiceStatus(pData?.status, 0, 0);
  const isActive = pData?.status === 'active';
  // Read-only presentation hint: historical browse (a closed year) is
  // read-only. In normal mode the quotation's own FY is the operating (open)
  // year; the backend re-validates every write authoritatively regardless.
  const isReadOnly = isHistorical;
  // The AUTHORITATIVE capability surface gates the actions (the server
  // computes convert/edit/void from the status + the record's own FY
  // state; the client never second-guesses) — the sales/purchases detail
  // surfaces' discipline, mirrored. The historical-browse hint stays a
  // presentation guard on top.
  const canConvert = (actions?.convert ?? false) && !isReadOnly;
  const canEdit = (actions?.edit ?? false) && !isReadOnly;
  const canVoid = (actions?.void ?? false) && !isReadOnly;
  // Any authoritative action available at all (an ACTIVE quotation in an
  // OPEN year) — drives the "year not open" notice when it is not.
  const canManage = canConvert || canEdit || canVoid;
  // The compact view's honest recorded-line summary (the per-line rows
  // live on the quotation PDF and in the editable representation).
  const recordedSummary =
    counts == null
      ? null
      : `${counts.items} quoted item${counts.items === 1 ? '' : 's'}${
          counts.trade_ins > 0 ? ` · ${counts.trade_ins} proposed trade-in${counts.trade_ins === 1 ? '' : 's'}` : ''
        }`;

  if (detailQuery.isError) {
    return (
      <InvoiceViewLayout
        header={
          <PageHeader
            title="Quotation"
            subtitle="Proforma quotation"
            backTo="/proformas"
            backLabel="Back to Proforma"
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
    <InvoiceViewLayout
      /* ── Page header — the shared PageHeader pattern (Party Detail): the
          quotation number is the title with its status as the inline badge;
          kind + customer form the subtitle. While the quotation row is
          unresolved the title shows a static "—" and the badge is omitted
          (the static subtitle renders immediately and the customer name
          simply completes it). ── */
      header={
        <PageHeader
          title={
            <span className="font-mono">
              {pData?.bill_number ?? <span className="text-slate-300">—</span>}
            </span>
          }
          badge={
            pData
              ? <InvoiceStatusPill status={statusKey} />
              : null
          }
          subtitle={
            (pData?.parties as any)?.name
              ? `Quotation · ${(pData?.parties as any).name}`
              : 'Quotation'
          }
          backTo="/proformas"
          backLabel="Back to Proforma"
        />
      }
      /* ── Action sidebar — stationary beside the document ── */
      sidebar={
        <InvoiceSidebar
          invoiceId={id}
          invoiceType="proforma"
          invoiceNumber={pData?.bill_number}
          customer={isRowUnresolved ? '—' : ((pData?.parties as any)?.name ?? null)}
          date={isRowUnresolved ? '—' : pData?.date}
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
          {/* The recorded-line summary — the compact view's honest COUNTS
              (the per-line device rows live on the quotation PDF and in
              the editable representation, never on this view). */}
          {!isRowUnresolved && recordedSummary != null && (
            <div className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium rounded-md bg-slate-50 text-slate-600 border border-slate-200">
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{recordedSummary}</span>
            </div>
          )}

          {/* The Quotation section's shape is status-dependent (active /
              converted / voided) — while the row is unresolved the REAL
              active-state buttons render disabled; the true state appears
              once the row resolves (same as the loaded behavior). */}
          <SidebarSectionLabel>Quotation</SidebarSectionLabel>
          {isRowUnresolved ? (
            <>
              <SidebarButton
                icon={ShoppingCart}
                label="Convert to Sale"
                onClick={() => setIsConvertOpen(true)}
                variant="primary"
                disabled
              />
              <SidebarButton icon={Pencil} label="Edit Quotation" onClick={() => navigate(`/proformas/${id}/edit`)} disabled />
              <SidebarButton icon={Ban} label="Void Quotation" onClick={() => setShowVoidDialog(true)} disabled />
            </>
          ) : isActive ? (
            canManage ? (
              <>
                <SidebarButton
                  icon={ShoppingCart}
                  label="Convert to Sale"
                  onClick={() => setIsConvertOpen(true)}
                  variant="primary"
                  disabled={!canConvert}
                />
                <SidebarButton
                  icon={Pencil}
                  label="Edit Quotation"
                  onClick={() => navigate(`/proformas/${id}/edit`)}
                  disabled={!canEdit}
                />
                <SidebarButton
                  icon={Ban}
                  label="Void Quotation"
                  onClick={() => setShowVoidDialog(true)}
                  disabled={!canVoid}
                />
              </>
            ) : (
              <div className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-slate-50 text-slate-500 border border-slate-200">
                <Ban className="h-3.5 w-3.5 shrink-0" />
                Financial year not open
              </div>
            )
          ) : pData?.status === 'converted' ? (
            <div className="space-y-2 w-full">
              <div className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-emerald-50 text-emerald-700 border border-emerald-100">
                <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
                Converted to Sale
              </div>
              {convertedSale && (
                <Link
                  to={`/sales/${convertedSale.id}`}
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium rounded-md bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100 hover:text-slate-800 transition-colors"
                >
                  <FileText className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-mono truncate">{convertedSale.bill_number}</span>
                  <ExternalLink className="h-3 w-3 ml-auto shrink-0" />
                </Link>
              )}
            </div>
          ) : (
            <div className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-rose-50 text-rose-700 border border-rose-100">
              <Ban className="h-3.5 w-3.5 shrink-0" />
              Voided Quotation
            </div>
          )}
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

      {/* ── Conversion (atomic, dialog-driven) — the dialog gates on the
          AUTHORITATIVE actions.convert and loads the editable
          representation (the recorded lines) when it opens. */}
      {detailQuery.data && (canConvert || isConvertOpen) && (
        <ConvertProformaDialog
          open={isConvertOpen}
          onClose={() => setIsConvertOpen(false)}
          detail={detailQuery.data}
        />
      )}

      {/* ── Void confirmation ── */}
      {showVoidDialog && pData && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4 dialog-fade-in">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 dialog-fade-in">
            <div className="flex items-start gap-4 mb-5">
              <div className="h-10 w-10 rounded-full bg-rose-100 flex items-center justify-center shrink-0">
                <Ban className="h-5 w-5 text-rose-700" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Void {pData.bill_number}?</h3>
                <p className="text-xs text-slate-500 mt-1">
                  The quotation will be permanently marked void. It cannot be converted or edited afterwards.
                  No inventory, payment, or accounting records are affected — a quotation never had any.
                </p>
              </div>
              <button onClick={() => setShowVoidDialog(false)} className="ml-auto text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowVoidDialog(false)}
                disabled={isVoiding}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                Keep Quotation
              </button>
              <Button onClick={handleVoid} isLoading={isVoiding} className="bg-rose-600 hover:bg-rose-700 text-xs h-9 px-5">
                Void Quotation
              </Button>
            </div>
          </div>
        </div>
      )}
    </InvoiceViewLayout>
  );
}
