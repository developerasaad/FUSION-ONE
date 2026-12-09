// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FinancialYearPage — the financial-year lifecycle surface (migration 0021).
 *
 * The three-state model replaces the old active/closed pair and the
 * "set default" pointer action (the store pointer now moves ONLY through
 * open_financial_year):
 *   - upcoming: created in advance; shows an owner-gated "Open year" action
 *     once its start date has arrived (opening applies the opening balances
 *     derived from the predecessor's closing record);
 *   - open: the single operating year; "Review & close" opens the readiness
 *     review (get_closing_readiness), whose Confirm Close is enabled only
 *     when the year is actually closable;
 *   - closed: read-only history; "View closing record" shows the PERSISTED
 *     closing record. There is no reopen of any kind.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '@/components/providers/SessionProvider';
import { useFinancialYears } from '@/features/financial-year/api';
import { useHistoricalFY, withHistoricalFY } from '@/features/financial-year/useHistoricalFY';
import type { FinancialYear } from '@/features/types';
import { useToast } from '@/components/ui/Toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { ArrowRightLeft, Lock, Plus } from 'lucide-react';

import { DataTable, RowActions } from '@/components/ui/tables';
import type { DataTableColumn } from '@/components/ui/tables';
import {
  closeFinancialYear,
  createFinancialYear,
  fetchClosingReadiness,
  openFinancialYear,
} from '@/features/financial-year/mutations';
import type {
  CloseFinancialYearResult,
  ClosingFinding,
  ClosingRecordSummary,
} from '@/features/financial-year/mutations';
import { invalidateFinancialYears } from '@/features/invalidate';
import { formatMoney } from '@/features/validation/fields';
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors';
import { PageContainer } from '@/components/ui/PageContainer';

// ── Small shared helpers ─────────────────────────────────────────────────────

function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Friendly English for the create RPC's overlap / Indian-FY-shape rejections;
 *  any other error surfaces verbatim. */
function friendlyCreateError(err: unknown): string {
  const message = toMessage(err);
  const m = message.toLowerCase();
  if (m.includes('overlap')) return 'This range overlaps with an existing financial year.';
  if (m.includes('april') || m.includes('exactly one year') || m.includes('indian financial year')) {
    return 'A financial year must run from 1 April to 31 March and span exactly one year.';
  }
  return message;
}

/** Today as a local ISO date — the client-side half of the "start date has
 *  arrived" rule (open_financial_year re-checks it authoritatively). */
function todayISO(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function hasArrived(fy: FinancialYear): boolean {
  return fy.start_date <= todayISO();
}

function formatClosedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function fyLabel(startDate: string, endDate: string) {
  const s = new Date(startDate).getFullYear();
  const e = new Date(endDate).getFullYear();
  return `FY ${s}–${e}`;
}

// ── Readiness / closing-record display pieces ────────────────────────────────

const SEVERITY_BADGE: Record<ClosingFinding['severity'], string> = {
  blocking: 'bg-rose-50 text-rose-700 border-rose-200',
  warning: 'bg-amber-50 text-amber-700 border-amber-200',
  info: 'bg-sky-50 text-sky-700 border-sky-200',
};

const SEVERITY_GROUPS: Array<{ severity: ClosingFinding['severity']; title: string }> = [
  { severity: 'blocking', title: 'Blocking' },
  { severity: 'warning', title: 'Warnings' },
  { severity: 'info', title: 'Informational' },
];

/** Findings grouped by severity — the shared display for BOTH the pre-close
 *  review and the persisted closing-record viewer. */
function FindingsList({ findings }: { findings: ClosingFinding[] }) {
  if (findings.length === 0) {
    return <p className="text-xs text-slate-400">No findings recorded.</p>;
  }
  return (
    <div className="space-y-3">
      {SEVERITY_GROUPS.map(({ severity, title }) => {
        const rows = findings.filter((f) => f.severity === severity);
        if (rows.length === 0) return null;
        return (
          <div key={severity} className="space-y-1.5">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{title} ({rows.length})</p>
            {rows.map((f, i) => (
              <div key={`${severity}-${f.code}-${i}`} className="flex items-start gap-2">
                <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border shrink-0 ${SEVERITY_BADGE[f.severity]}`}>{f.severity}</span>
                <span className="text-[11px] font-mono text-slate-500 shrink-0">{f.code}</span>
                <span className="text-xs text-slate-700">{f.message}</span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function SummaryCounts({ blocking, warnings, info }: { blocking: number; warnings: number; info: number }) {
  return (
    <p className="text-[11px] text-slate-500">
      Summary — {blocking} blocking · {warnings} warnings · {info} informational
    </p>
  );
}

/** The close eligibility line: ready, or the RPC's reason it is not. */
function EligibilityLine({ canClose, reason }: { canClose: boolean; reason?: string | null }) {
  return canClose ? (
    <p className="text-sm font-semibold text-emerald-700">Ready to close</p>
  ) : (
    <p className="text-sm font-semibold text-rose-600">{reason || 'This year cannot be closed yet.'}</p>
  );
}

/** The success summary shown after closeFinancialYear resolves — every figure
 *  comes from the RPC result, never recomputed client-side. */
function CloseSuccessSummary({ result }: { result: CloseFinancialYearResult }) {
  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-emerald-700">Financial year closed.</p>
      <ul className="space-y-1.5 text-xs text-slate-600">
        <li>{result.warnings} warning(s) and {result.info} informational note(s) recorded in the closing record.</li>
        <li>Receivables frozen at ₹{formatMoney(result.total_receivables)}; payables frozen at ₹{formatMoney(result.total_payables)}.</li>
        <li>Closing inventory: {result.closing_inventory_count} devices valued at ₹{formatMoney(result.closing_inventory_value)}.</li>
        <li>The next financial year is prepared as UPCOMING — open it when its start date arrives.</li>
      </ul>
    </div>
  );
}

/** Header facts of the PERSISTED closing record (the closed-year viewer). */
function ClosingRecordFacts({ record }: { record: ClosingRecordSummary }) {
  return (
    <div className="space-y-1.5 text-xs">
      <div className="flex justify-between gap-4"><span className="text-slate-500">Closed on</span><span className="font-medium text-slate-900">{formatClosedAt(record.closed_at)}</span></div>
      <div className="flex justify-between gap-4"><span className="text-slate-500">Receivables frozen</span><span className="font-mono tabular-nums font-medium text-slate-900">₹{formatMoney(record.total_receivables)}</span></div>
      <div className="flex justify-between gap-4"><span className="text-slate-500">Payables frozen</span><span className="font-mono tabular-nums font-medium text-slate-900">₹{formatMoney(record.total_payables)}</span></div>
      <div className="flex justify-between gap-4"><span className="text-slate-500">Closing inventory</span><span className="font-medium text-slate-900">{record.closing_inventory_count} devices · ₹{formatMoney(record.closing_inventory_value)}</span></div>
      <div className="flex justify-between gap-4"><span className="text-slate-500">Documents at close</span><span className="font-medium text-slate-900">{record.sale_counter} sales · {record.purchase_counter} purchases · {record.proforma_counter} proformas</span></div>
      {record.synthesized && (
        <p className="pt-2 text-[11px] leading-relaxed text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          This record was synthesized by migration 0021 from live data — the original close time and actor are unknown and are not fabricated.
        </p>
      )}
    </div>
  );
}

// ── Readiness review dialog (OPEN years) ─────────────────────────────────────

/**
 * The pre-close review, powered by the shared get_closing_readiness RPC —
 * the same validation the close RPC reruns transactionally, so the preview
 * and the final close can never disagree. Confirm Close is enabled ONLY
 * when the review says can_close; after a successful close the dialog shows
 * the RPC's result summary.
 */
function ReadinessDialog({
  fy,
  onClose,
  refresh,
}: {
  fy: FinancialYear;
  onClose: () => void;
  refresh: () => Promise<void>;
}) {
  const { error, success } = useToast();
  const [isClosing, setIsClosing] = useState(false);
  const [closeResult, setCloseResult] = useState<CloseFinancialYearResult | null>(null);
  const readiness = useQuery({
    queryKey: ['closing', 'readiness', fy.id],
    queryFn: ({ signal }) => fetchClosingReadiness(fy.id, signal),
  });
  const data = readiness.data;

  const handleConfirmClose = async () => {
    if (!data?.can_close) return;
    setIsClosing(true);
    try {
      const result = await closeFinancialYear(fy.id);
      await invalidateFinancialYears();
      await refresh();
      setCloseResult(result);
      success('Success', `Financial year closed — ${result.warnings} warning(s), ${result.info} info note(s). The next financial year is prepared as UPCOMING — open it when its start date arrives.`);
    } catch (err) {
      error('Error', toMessage(err));
    } finally {
      setIsClosing(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={() => { if (!isClosing) onClose(); }}
      hideClose
      title="Review & Close Financial Year"
      description={`${fy.start_date} → ${fy.end_date}`}
      footer={
        closeResult ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose} disabled={isClosing}>Cancel</Button>
            <Button variant="danger" onClick={handleConfirmClose} isLoading={isClosing} disabled={!data?.can_close}>
              Confirm Close
            </Button>
          </>
        )
      }
    >
      {closeResult ? (
        <CloseSuccessSummary result={closeResult} />
      ) : readiness.isPending ? (
        <p className="py-4 text-xs text-slate-400">Reviewing readiness…</p>
      ) : readiness.isError ? (
        <p className="py-4 text-xs text-rose-600">Could not load the readiness review: {toMessage(readiness.error)}</p>
      ) : data ? (
        <div className="space-y-4">
          <EligibilityLine canClose={data.can_close} reason={data.close_blocked_reason} />
          <FindingsList findings={data.findings} />
          {data.summary && <SummaryCounts blocking={data.summary.blocking} warnings={data.summary.warnings} info={data.summary.info} />}
          <p className="text-[11px] text-slate-400">Closing a year is permanent — a closed year cannot be reopened.</p>
        </div>
      ) : null}
    </Modal>
  );
}

// ── Closing-record viewer (CLOSED years) ─────────────────────────────────────

/**
 * The read-only viewer for a closed year's PERSISTED closing record — the
 * same get_closing_readiness RPC in its 'closed' form (record + findings
 * from the record). No reopen action exists anywhere.
 */
function ClosingRecordDialog({ fy, onClose }: { fy: FinancialYear; onClose: () => void }) {
  const record = useQuery({
    queryKey: ['closing', 'readiness', fy.id],
    queryFn: ({ signal }) => fetchClosingReadiness(fy.id, signal),
  });
  const data = record.data;
  const closing = data?.closing_record ?? null;

  return (
    <Modal isOpen onClose={onClose} title="Closing Record" description={`${fy.start_date} → ${fy.end_date}`}>
      {record.isPending ? (
        <p className="py-4 text-xs text-slate-400">Loading closing record…</p>
      ) : record.isError ? (
        <p className="py-4 text-xs text-rose-600">Could not load the closing record: {toMessage(record.error)}</p>
      ) : data ? (
        <div className="space-y-4">
          {closing ? (
            <ClosingRecordFacts record={closing} />
          ) : (
            <p className="text-xs text-rose-600">No closing record is attached to this financial year.</p>
          )}
          <FindingsList findings={data.findings} />
          {closing && (
            <SummaryCounts blocking={closing.blocking_error_count} warnings={closing.warning_count} info={closing.info_count} />
          )}
        </div>
      ) : null}
    </Modal>
  );
}

// ── The page ─────────────────────────────────────────────────────────────────

function StatusCell({ fy }: { fy: FinancialYear }) {
  if (fy.status === 'open') {
    return <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">Open</span>;
  }
  if (fy.status === 'upcoming') {
    return <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">Upcoming</span>;
  }
  return (
    <div>
      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
        <Lock className="h-2.5 w-2.5" />Closed
      </span>
      {fy.closed_at && <div className="mt-1 text-[10px] text-slate-400">{formatClosedAt(fy.closed_at)}</div>}
    </div>
  );
}

export default function FinancialYearPage() {
  // The FY list query — THIS page is one of the genuine FY-list surfaces
  // (lifecycle management + the historical-entry point). Normal business
  // pages never fetch it.
  const financialYearsQuery = useFinancialYears();
  const financialYears = financialYearsQuery.data ?? [];
  // The working year IS the single open year (the backend resolves it for
  // every normal request; this display is informational).
  const openYear = financialYears.find((y) => y.status === 'open') ?? null;
  // The historical-mode entry point: browsing a closed year sets the explicit
  // `?fy=<id>` URL context (preserved across FY-scoped navigation).
  const { isHistorical, enterHistorical } = useHistoricalFY();
  const navigate = useNavigate();

  const { error, success } = useToast();
  const { isOwner } = useSession();
  const [isLoading, setIsLoading] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<FinancialYear | null>(null);
  const [recordTarget, setRecordTarget] = useState<FinancialYear | null>(null);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  // Inline field errors — the app-wide interaction model (untouched →
  // quiet, blurred → validate, Create → validate all + focus first invalid).
  const fieldErrors = useFieldErrors();

  const handleCreate = async () => {
    // Inline field errors — show every error, focus the first invalid field.
    fieldErrors.beginSubmit();
    if (!startDate || !endDate || new Date(startDate) >= new Date(endDate)) { focusFirstInvalid(); return; }
    setIsLoading(true);
    try {
      await createFinancialYear(startDate, endDate);
      await invalidateFinancialYears();
      success('Success', 'Financial year created as upcoming');
      setIsModalOpen(false); setStartDate(''); setEndDate('');
      fieldErrors.reset();
    } catch (err) {
      error('Error', friendlyCreateError(err));
    } finally { setIsLoading(false); }
  };

  // The historical-mode entry point (mandate §8): choosing a closed FY sets
  // the explicit `?fy=<id>` URL context and navigates into the FY-scoped
  // Sales register. The banner + read-only enforcement follow from there.
  // Upcoming years are never browsable; the open year needs no entry.
  const handleBrowse = (fy: FinancialYear) => {
    enterHistorical(fy.id);
    navigate(withHistoricalFY('/sales', fy.id));
  };

  const handleOpenYear = async (fy: FinancialYear) => {
    setIsLoading(true);
    try {
      const result = await openFinancialYear(fy.id);
      await invalidateFinancialYears();
      success('Success', `Financial year opened — opening balances applied from the closing record (${result.accounts_applied} accounts)`);
    } catch (err) {
      // The RPC's rejections are clear English sentences — surface verbatim.
      error('Could not open financial year', toMessage(err));
    } finally { setIsLoading(false); }
  };

  const columns: Array<DataTableColumn<FinancialYear>> = [
    {
      id: 'period',
      header: 'Period',
      mobile: 'identity',
      render: fy => {
        const isCurrent = fy.status === 'open';
        return (
          <span className="text-xs font-semibold text-slate-900 tabular-nums">
            {fy.start_date} → {fy.end_date}
            {isCurrent && <span className="ml-2 text-[10px] font-bold text-indigo-600 uppercase">● Current</span>}
          </span>
        );
      },
    },
    {
      id: 'status',
      header: 'Status',
      mobile: 'meta',
      render: fy => <StatusCell fy={fy} />,
    },
    {
      id: 'actions',
      header: 'Actions',
      align: 'right',
      mobile: 'actions',
      render: fy => {
        return (
          <RowActions>
            <div className="flex items-center gap-2">
              {/* Historical entry (mandate §8): a CLOSED year is browsable
                  read-only via the explicit `?fy=` URL context. An UPCOMING
                  year is never selectable as a working/historical context.
                  The OPEN year is the working year — no entry needed. */}
              {fy.status === 'closed' && (
                <button onClick={() => handleBrowse(fy)} className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 transition-colors">
                  Browse history
                </button>
              )}
              {fy.status === 'open' && (
                <button onClick={() => setReviewTarget(fy)} disabled={isLoading} className="text-xs font-semibold text-rose-600 hover:text-rose-800 disabled:opacity-50 transition-colors">
                  Review &amp; close
                </button>
              )}
              {fy.status === 'closed' && (
                <button onClick={() => setRecordTarget(fy)} className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 transition-colors">
                  View closing record
                </button>
              )}
              {fy.status === 'upcoming' && hasArrived(fy) && isOwner && (
                <button onClick={() => handleOpenYear(fy)} disabled={isLoading} className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 disabled:opacity-50 transition-colors">
                  Open year
                </button>
              )}
            </div>
          </RowActions>
        );
      },
    },
  ];

  return (
    <PageContainer variant="standard">
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight leading-none">Financial Years</h1>
            <p className="text-[11px] text-slate-400 mt-1">Manage financial periods, review closings, and browse closed-year history</p>
          </div>
          <Button size="sm" onClick={() => setIsModalOpen(true)} className="gap-1.5 text-xs h-8 bg-indigo-600 hover:bg-indigo-700">
            <Plus className="h-3.5 w-3.5" /> Create Year
          </Button>
        </div>

      {/* Current working year indicator (informational — the backend resolves
          it for every normal request). While a closed year is being browsed,
          show the browsing state with the return-to-current action. */}
      {openYear && !isHistorical && (
        <div className="flex items-center gap-2 px-4 py-2.5 bg-indigo-50 border border-indigo-100 rounded-lg">
          <ArrowRightLeft className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
          <span className="text-xs font-medium text-indigo-700">
            Working year: <span className="font-bold">{fyLabel(openYear.start_date, openYear.end_date)}</span>
          </span>
        </div>
      )}
      {isHistorical && (
        <div className="flex items-center gap-2 px-4 py-2.5 bg-amber-50 border border-amber-200 rounded-lg">
          <Lock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
          <span className="text-xs font-medium text-amber-800">
            Browsing a closed year read-only
          </span>
          <button
            onClick={() => navigate('/sales')}
            className="ml-1 text-xs font-semibold text-amber-900 hover:text-amber-950 hover:underline"
          >
            Return to current FY
          </button>
        </div>
      )}

      {/* Data arrives synchronously from the provider — no loading skeleton
          and no toolbar on this list. */}
      <DataTable
        columns={columns}
        rows={financialYears}
        rowKey={fy => fy.id}
        emptyMessage="No financial years found."
        rowClassName={fy => (fy.status === 'open' ? 'bg-indigo-50/30' : undefined)}
      />

      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title="Create Financial Year"
      hideClose
        footer={<><Button variant="outline" onClick={() => setIsModalOpen(false)}>Cancel</Button><Button onClick={handleCreate} isLoading={isLoading} disabled={!startDate || !endDate}>Create</Button></>}>
        <div className="space-y-3">
          <div className="space-y-1"><label className="text-xs font-medium text-slate-600">Start Date</label><Input type="date" value={startDate} onBlur={() => fieldErrors.touch('fyStart')} onChange={e => setStartDate(e.target.value)} error={!!fieldErrors.show('fyStart', startDate ? null : 'Start date is required.')} className="text-xs" />
          {fieldErrors.show('fyStart', startDate ? null : 'Start date is required.') && (
            <p role="alert" className="text-[10px] font-medium text-rose-600">Start date is required.</p>
          )}</div>
          <div className="space-y-1"><label className="text-xs font-medium text-slate-600">End Date</label><Input type="date" value={endDate} onBlur={() => fieldErrors.touch('fyEnd')} onChange={e => setEndDate(e.target.value)} error={!!fieldErrors.show('fyEnd', endDate && new Date(startDate) < new Date(endDate) ? null : 'End date must be after the start date.')} className="text-xs" />
          {fieldErrors.show('fyEnd', endDate && new Date(startDate) < new Date(endDate) ? null : 'End date must be after the start date.') && (
            <p role="alert" className="text-[10px] font-medium text-rose-600">End date must be after the start date.</p>
          )}</div>
          <p className="text-[10px] text-slate-400">Financial years run from 1 April to 31 March and span exactly one year — the server rejects any other shape or an overlapping range.</p>
        </div>
      </Modal>

      {/* Readiness review — an OPEN year's pre-close review (Confirm Close
          is enabled only when the shared validation says can_close). */}
      {reviewTarget && (
        <ReadinessDialog fy={reviewTarget} onClose={() => setReviewTarget(null)} refresh={async () => { await financialYearsQuery.refetch(); }} />
      )}

      {/* Closing-record viewer — a CLOSED year's persisted record, read-only.
          No reopen action of any kind exists. */}
      {recordTarget && (
        <ClosingRecordDialog fy={recordTarget} onClose={() => setRecordTarget(null)} />
      )}
      </div>
    </PageContainer>
  );
}
