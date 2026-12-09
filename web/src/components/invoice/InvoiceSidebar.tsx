// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * InvoiceSidebar — the Invoice View action panel.
 *
 * ONE coherent panel (a single card with section dividers — not a stack of
 * floating cards) exposing the invoice's existing actions:
 *
 *   Invoice   → customer, date (the invoice NUMBER is the page title and the
 *               payment STATUS is its inline badge — both live in the shared
 *               page header; this panel carries only the remaining metadata)
 *   Export    → Save PDF · Share · Print (the existing download/share/print
 *               implementations — one PDF artifact behind all of them)
 *   WhatsApp  → Send via WhatsApp (the existing share-by-reference action)
 *   …children → module sections (Payment, Invoice, Quotation …)
 *
 * The implementations are wired by the page — this component only presents
 * them. It renders no invoice data of its own.
 *
 * LOADING CONTRACT (premium restraint): the page always renders this REAL
 * panel — section labels, button shells, icons and the card container appear
 * immediately. While the invoice row is unresolved the page passes a static
 * "—" as the metadata VALUES (`customer` / `date` accept ReactNode) and
 * disables the actions that need the row; the metadata block carries
 * `aria-busy` for assistive tech, but NO animated placeholder bars — small
 * text values (a name, a date) do not shimmer. The values simply complete
 * the rows when they arrive.
 */
import type { ReactNode } from 'react';
import { FileDown, Printer, Share2 } from 'lucide-react';
import { cn } from '@/components/ui/utils';
import { Spinner } from '@/components/ui/Skeleton';
import type { InvoiceType } from '@/features/invoice/types';
import { InvoiceWhatsAppShare } from './InvoiceWhatsAppShare';
import { isSendableInvoice } from '@/features/invoice/types';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface InvoiceSidebarProps {
  invoiceId: string;
  invoiceType: InvoiceType;
  invoiceNumber?: string;
  /** Info section (all optional — omitted rows simply don't render).
   *  The values accept arbitrary nodes so the page can pass a static "—"
   *  while the invoice row is unresolved (a placeholder node is truthy, so
   *  both rows and the section label keep rendering while loading). The
   *  payment status is NOT part of this panel — it is a document-level
   *  attribute rendered as the page header's badge. */
  customer?: ReactNode;
  date?: ReactNode;
  /** True while the metadata values above are unresolved — marks the
   *  metadata block `aria-busy` for assistive tech (no animated bars). */
  isInfoLoading?: boolean;
  /** Export actions — the page's existing download / share / print handlers. */
  onDownloadPdf: () => void;
  isPdfLoading?: boolean;
  /** True while the invoice row is unresolved (the page keeps Save disabled
   *  until its document target exists — the handler would null-guard
   *  anyway, but disabling communicates it). */
  isPdfDisabled?: boolean;
  /** Native platform share of the same PDF artifact (optional — wired
   *  wherever the platform share action is exposed). Disabled until the
   *  document artifact is in hand: the native share sheet must open within
   *  the click's transient user activation, so the artifact may never be
   *  fetched after the click. */
  onSharePdf?: () => void;
  isShareLoading?: boolean;
  isShareDisabled?: boolean;
  onPrintPdf?: () => void;
  isPrintLoading?: boolean;
  /** True while the invoice row is unresolved (same contract as
   *  `isPdfDisabled`). */
  isPrintDisabled?: boolean;
  /** Module sections: Payment, Invoice, Quotation … */
  children?: ReactNode;
}

/** The document date in the app's standard short format ("12 Mar 2026").
 *  Non-string values (placeholder nodes) pass through untouched. */
function formatInvoiceDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(`${value}T00:00:00`);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A `date` prop value normalized for rendering: strings are formatted,
 *  placeholder nodes are returned as-is. */
function normalizeDateNode(value: ReactNode): ReactNode {
  return typeof value === 'string' ? formatInvoiceDate(value) : value;
}

// ── Section label ────────────────────────────────────────────────────────────

export function SidebarSectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="text-[9px] font-black uppercase tracking-[0.15em] text-slate-400 px-0.5 mb-1">
      {children}
    </p>
  );
}

// ── Action button ────────────────────────────────────────────────────────────

export function SidebarButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  variant = 'default',
  loading,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'default' | 'primary';
  loading?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled || loading}
      className={cn(
        'w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
        variant === 'primary'
          ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm'
          : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50',
      )}
    >
      {loading
        ? <Spinner className="shrink-0 border-[1.5px] border-current border-t-transparent" />
        : <Icon className="h-3.5 w-3.5 shrink-0" />}
      {label}
    </button>
  );
}

// ── Info row ─────────────────────────────────────────────────────────────────

function InfoRow({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-[11px]">
      <span className="text-slate-400 shrink-0">{label}</span>
      <span className={cn('text-slate-700 text-right truncate', mono && 'font-mono')}>{value}</span>
    </div>
  );
}

// ── Main panel ───────────────────────────────────────────────────────────────

export function InvoiceSidebar({
  invoiceId,
  invoiceType,
  invoiceNumber,
  customer,
  date,
  isInfoLoading = false,
  onDownloadPdf,
  isPdfLoading = false,
  isPdfDisabled = false,
  onSharePdf,
  isShareLoading = false,
  isShareDisabled = false,
  onPrintPdf,
  isPrintLoading = false,
  isPrintDisabled = false,
  children,
}: InvoiceSidebarProps) {
  const dateValue = normalizeDateNode(date);
  return (
    <div className="w-full rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden print:hidden">
      {/* ── Invoice info — the metadata panel (customer · date). The invoice
          number is the page header's title and its status the header's badge;
          neither is repeated here. ── */}
      {(customer || dateValue) && (
        <div className="p-4 border-b border-slate-100">
          <SidebarSectionLabel>Invoice</SidebarSectionLabel>
          {/* The metadata block: real layout (same classes) in both states.
              While the values are unresolved the block carries `aria-busy`
              for assistive tech; the page passes a static "—" so the rows
              read as complete structure (a name and a date do not shimmer).
              Identical geometry in both states — no layout shift. */}
          <div className="mt-2 space-y-1.5" aria-busy={isInfoLoading || undefined}>
            {customer && <InfoRow label="Customer" value={customer} />}
            {dateValue && <InfoRow label="Date" value={dateValue} />}
          </div>
        </div>
      )}

      {/* ── Export — every action consumes the ONE PDF artifact ── */}
      <div className="p-3 space-y-2">
        <SidebarSectionLabel>Export</SidebarSectionLabel>
        <SidebarButton
          icon={FileDown}
          label={isPdfLoading ? 'Generating…' : 'Save PDF'}
          onClick={onDownloadPdf}
          loading={isPdfLoading}
          disabled={isPdfDisabled}
          variant="primary"
        />
        {onSharePdf && (
          <SidebarButton
            icon={Share2}
            label={isShareLoading ? 'Preparing…' : 'Share'}
            onClick={onSharePdf}
            loading={isShareLoading}
            disabled={isShareDisabled}
          />
        )}
        {onPrintPdf && (
          <SidebarButton
            icon={Printer}
            label={isPrintLoading ? 'Preparing…' : 'Print'}
            onClick={onPrintPdf}
            loading={isPrintLoading}
            disabled={isPrintDisabled}
          />
        )}
      </div>

      {/* ── WhatsApp (the existing share action, by reference) ── */}
      {isSendableInvoice(invoiceType) && (
        <div className="p-3 pt-0">
          <SidebarSectionLabel>WhatsApp</SidebarSectionLabel>
          <InvoiceWhatsAppShare invoiceId={invoiceId} invoiceType={invoiceType} invoiceNumber={invoiceNumber} />
        </div>
      )}

      {/* ── Module sections (Payment · Invoice · Quotation …) ── */}
      {children && (
        <div className="p-3 pt-0 space-y-2">
          {children}
        </div>
      )}
    </div>
  );
}
