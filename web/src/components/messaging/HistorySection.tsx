// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * HistorySection — the durable message job history: a status-filterable list
 * with a details surface that shows BOTH the job state and its WhatsApp
 * delivery attempts (Job: X / WhatsApp: Y), wamid, error codes, and the
 * owner's Retry / Cancel actions.
 *
 * Data: GET /api/message/jobs (keyset-paginated) + GET /api/message/jobs/:id
 * for the open details surface (refreshed by mutations and on mount —
 * the durable job state is the source of truth). Retry requires an explicit
 * confirmation; AMBIGUOUS retries
 * additionally warn about the duplicate-send risk.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Clock,
  FileText,
  Loader2,
  RotateCcw,
  Send,
} from 'lucide-react';
import { cn } from '@/components/ui/utils';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton';
import { useSession } from '@/components/providers/SessionProvider';
import { useToast } from '@/components/ui/Toast';
import { Tooltip } from '@/components/ui/Tooltip';
import {
  useCancelMessageJob,
  useMessageJob,
  useMessageJobs,
  useRetryMessageJob,
} from '@/features/messaging/queries';
import type { MessageJob, MessageJobStatus } from '@/platform/messaging/types';
import {
  DeliveryStatusBadge,
  JOB_TYPE_LABELS,
  JobStatusBadge,
  TRIGGER_LABELS,
  formatWhen,
  jobRefLabel,
} from './status';

/** The filter chips — statuses + All. */
const STATUS_FILTERS: ReadonlyArray<{ value: MessageJobStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'processing', label: 'Processing' },
  { value: 'awaiting_delivery', label: 'Awaiting delivery' },
  { value: 'succeeded', label: 'Succeeded' },
  { value: 'failed', label: 'Failed' },
  { value: 'ambiguous', label: 'Ambiguous' },
  { value: 'cancelled', label: 'Cancelled' },
];

/** One label/value row in the details dialog. */
function DetailField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="shrink-0 text-xs text-slate-400">{label}</dt>
      <dd className="min-w-0 break-words text-right text-xs text-slate-900">{children}</dd>
    </div>
  );
}

// ─── Job details dialog ──────────────────────────────────────────────────────

function JobDetailsDialog({
  jobId,
  onClose,
}: {
  jobId: string | null;
  onClose: () => void;
}) {
  const { isOwner } = useSession();
  const { success, error } = useToast();
  const jobQuery = useMessageJob(jobId);
  const retryMutation = useRetryMessageJob();
  const cancelMutation = useCancelMessageJob();

  const [confirmRetry, setConfirmRetry] = useState(false);
  const detailsShimmering = useSkeletonDelay(jobQuery.isPending);

  const job = jobQuery.data?.job ?? null;

  const retryable =
    job !== null && (job.status === 'failed' || job.status === 'ambiguous' || job.status === 'cancelled');
  const cancellable = job !== null && job.status === 'pending';

  const handleRetry = () => {
    if (!job) return;
    retryMutation.mutate(job.id, {
      onSuccess: (result) => {
        setConfirmRetry(false);
        success('Retry queued', `The message job is ${result.status}.`);
      },
      onError: (cause) => {
        setConfirmRetry(false);
        error('Retry failed', cause instanceof Error ? cause.message : 'The job could not be retried.');
      },
    });
  };

  const handleCancel = () => {
    if (!job) return;
    cancelMutation.mutate(job.id, {
      onSuccess: () => success('Cancelled', 'The pending message job was cancelled.'),
      onError: (cause) => {
        error('Cancel failed', cause instanceof Error ? cause.message : 'The job could not be cancelled.')
      },
    });
  };

  return (
    <>
      <Modal
        isOpen={jobId !== null}
        onClose={onClose}
        title="Message details"
        description={job ? jobRefLabel(job) : undefined}
      >
        {jobQuery.isPending || !job ? (
          <div
            className={cn('space-y-3 py-2', detailsShimmering && 'skeleton-shimmer')}
            role="status"
            aria-live="polite"
          >
            <span className="sr-only">Loading message details…</span>
            {/* A few quiet lines at the loaded field list's rhythm — not a
                wall of equal bars. */}
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : (
          <div className="space-y-5">
            {/* Job + WhatsApp state — the two axes side by side. */}
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Job</p>
                <div className="mt-1.5">
                  <JobStatusBadge status={job.status} />
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">WhatsApp</p>
                <div className="mt-1.5">
                  {job.deliveries.length > 0 ? (
                    <DeliveryStatusBadge status={job.deliveries[job.deliveries.length - 1].status} />
                  ) : (
                    <span className="text-[11px] text-slate-400">No attempt yet</span>
                  )}
                </div>
              </div>
            </div>

            <dl className="m-0 divide-y divide-slate-50">
              <DetailField label="Type">{JOB_TYPE_LABELS[job.job_type] ?? job.job_type}</DetailField>
              <DetailField label="Trigger">{TRIGGER_LABELS[job.trigger_source] ?? job.trigger_source}</DetailField>
              <DetailField label="Created">{formatWhen(job.created_at)}</DetailField>
              {job.submitted_at && <DetailField label="Submitted">{formatWhen(job.submitted_at)}</DetailField>}
              {job.completed_at && <DetailField label="Completed">{formatWhen(job.completed_at)}</DetailField>}
              <DetailField label="Attempts">
                {job.attempts} of {job.max_attempts}
              </DetailField>
              {(job.last_error_code || job.last_error_message) && (
                <DetailField label="Last error">
                  <span className="text-rose-600">
                    {job.last_error_code ? `${job.last_error_code} — ` : ''}
                    {job.last_error_message ?? job.last_error_category ?? 'message error'}
                  </span>
                </DetailField>
              )}
              <DetailField label="Job ID">
                <span className="font-mono text-[10px] text-slate-500 break-all">{job.id}</span>
              </DetailField>
            </dl>

            {/* Delivery attempt history. */}
            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                WhatsApp delivery attempts
              </p>
              {job.deliveries.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-3 text-center text-[11px] text-slate-400">
                  No delivery attempt has been made yet.
                </p>
              ) : (
                <ul className="m-0 list-none space-y-2">
                  {job.deliveries.map((delivery) => (
                    <li key={delivery.id} className="rounded-lg border border-slate-200 bg-white p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-semibold text-slate-700">
                          Attempt {delivery.attempt_number}
                        </span>
                        <DeliveryStatusBadge status={delivery.status} />
                        <span className="ml-auto font-mono text-[10px] text-slate-400">
                          {delivery.recipient}
                        </span>
                      </div>
                      {delivery.wamid && (
                        <p className="mt-1.5 break-all font-mono text-[10px] text-slate-400">
                          wamid {delivery.wamid}
                        </p>
                      )}
                      {(delivery.meta_error_code || delivery.meta_error_message) && (
                        <p className="mt-1 text-[11px] leading-relaxed text-rose-600">
                          {delivery.meta_error_code ? `${delivery.meta_error_code} — ` : ''}
                          {delivery.meta_error_message ?? 'WhatsApp error'}
                        </p>
                      )}
                      {delivery.meta_template_name && (
                        <p className="mt-1 text-[10px] text-slate-400">
                          Template {delivery.meta_template_name}
                          {delivery.document_filename ? ` · ${delivery.document_filename}` : ''}
                        </p>
                      )}
                      <p className="mt-1 text-[10px] text-slate-400">
                        {delivery.submitted_at ? `Submitted ${formatWhen(delivery.submitted_at)}` : 'Not submitted'}
                        {delivery.delivered_at ? ` · Delivered ${formatWhen(delivery.delivered_at)}` : ''}
                        {delivery.read_at ? ` · Read ${formatWhen(delivery.read_at)}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Actions. */}
            {isOwner && (retryable || cancellable) && (
              <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
                {cancellable && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleCancel}
                    isLoading={cancelMutation.isPending}
                    className="gap-1.5 text-xs"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    Cancel job
                  </Button>
                )}
                {retryable && (
                  <Button size="sm" onClick={() => setConfirmRetry(true)} className="gap-1.5 text-xs">
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry send
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Retry confirmation — ambiguous retries carry the duplicate warning. */}
      <Modal
        isOpen={confirmRetry}
        onClose={() => setConfirmRetry(false)}
        title={job?.status === 'ambiguous' ? 'Retry an ambiguous send?' : 'Retry this send?'}
        hideClose
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmRetry(false)} className="text-xs">
              Cancel
            </Button>
            <Button
              variant={job?.status === 'ambiguous' ? 'danger' : 'primary'}
              onClick={handleRetry}
              isLoading={retryMutation.isPending}
              className="text-xs"
            >
              Retry send
            </Button>
          </>
        }
      >
        {job?.status === 'ambiguous' ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3">
              <AlertTriangle className="mt-px h-4 w-4 shrink-0 text-rose-600" />
              <p className="text-[11px] leading-relaxed text-rose-700">
                <span className="font-semibold">This message may already have been delivered.</span>{' '}
                The previous attempt ended ambiguously — retrying sends it again, so the customer
                could receive it twice. Only continue if you have confirmed it never arrived.
              </p>
            </div>
            <p className="text-xs leading-relaxed text-slate-600">
              A new delivery attempt is created and the old attempt&rsquo;s history is preserved.
            </p>
          </div>
        ) : (
          <div className="text-xs leading-relaxed text-slate-600">
            The message will be recomposed from the document&rsquo;s current state and sent again.
          </div>
        )}
      </Modal>
    </>
  );
}

// ─── One job row ─────────────────────────────────────────────────────────────

function JobRow({ job, onOpen }: { job: MessageJob; onOpen: (jobId: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(job.id)}
      className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50/60 sm:px-5"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-xs font-semibold text-slate-900">{jobRefLabel(job)}</p>
          <span className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
            {TRIGGER_LABELS[job.trigger_source] ?? job.trigger_source}
          </span>
        </div>
        <p className="mt-0.5 text-[11px] text-slate-500">
          {formatWhen(job.created_at)}
          {job.submitted_at ? ` → submitted ${formatWhen(job.submitted_at)}` : ''}
          {job.completed_at ? ` → ${formatWhen(job.completed_at)}` : ''}
          {' · '}
          {job.attempts} attempt{job.attempts === 1 ? '' : 's'}
        </p>
        {job.last_error_message && (
          <Tooltip label={job.last_error_message} whenTruncated>
            <p className="mt-0.5 truncate text-[11px] text-rose-600">
              {job.last_error_code ? `${job.last_error_code}: ` : ''}
              {job.last_error_message}
            </p>
          </Tooltip>
        )}
      </div>
      <JobStatusBadge status={job.status} className="mt-0.5 shrink-0" />
    </button>
  );
}

/** One job row's skeleton — the loaded row's exact geometry. */
function JobRowSkeleton() {
  return (
    <div className="flex items-start gap-3 px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1 space-y-2 py-0.5">
        <Skeleton className="h-3.5 w-48 max-w-full" />
        <Skeleton className="h-3 w-64 max-w-full" />
      </div>
      <Skeleton className="mt-0.5 h-5 w-20 shrink-0 rounded-full" />
    </div>
  );
}

// ─── Section ─────────────────────────────────────────────────────────────────

export interface HistorySectionProps {
  /** An externally-requested status filter (e.g. the Delivery health
   *  card's "Show failed messages" action). When set, the section adopts
   *  the filter; the caller clears it via onStatusConsumed once the
   *  history has consumed it. The user's own filter changes afterward
   *  take precedence (the one-shot is consumed). */
  requestedStatus?: MessageJobStatus | null
  /** Called once when the requestedStatus has been applied to the internal
   *  filter state, so the caller can clear its one-shot. */
  onStatusConsumed?: () => void
}

export function HistorySection({ requestedStatus, onStatusConsumed }: HistorySectionProps = {}) {
  const [statusFilter, setStatusFilter] = useState<MessageJobStatus | 'all'>('all');
  const [openJobId, setOpenJobId] = useState<string | null>(null);

  // Consume an externally-requested filter exactly once: adopt it, then
  // notify the caller to clear its one-shot. A subsequent user change is
  // never overridden (the effect only fires when requestedStatus changes
  // to a non-null value).
  useEffect(() => {
    if (requestedStatus) {
      setStatusFilter(requestedStatus);
      onStatusConsumed?.();
    }
  }, [requestedStatus, onStatusConsumed]);

  const jobsQuery = useMessageJobs({
    statuses: statusFilter === 'all' ? undefined : [statusFilter],
  });
  const rows = useMemo(
    () => (jobsQuery.data?.pages ?? []).flatMap((page) => page.jobs),
    [jobsQuery.data],
  );
  const shimmering = useSkeletonDelay(jobsQuery.isPending);

  return (
    <div className="space-y-4">
      {/* Status filter chips. */}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter messages by status">
        {STATUS_FILTERS.map((filter) => (
          <button
            key={filter.value}
            type="button"
            onClick={() => setStatusFilter(filter.value)}
            aria-pressed={statusFilter === filter.value}
            className={cn(
              'inline-flex h-8 items-center rounded-full border px-3 text-[11px] font-semibold transition-colors',
              statusFilter === filter.value
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900',
            )}
          >
            {filter.label}
          </button>
        ))}
      </div>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="shrink-0 border-b border-slate-100 px-4 py-3 sm:px-5">
          <h2 className="text-sm font-semibold text-slate-900">Message history</h2>
          <p className="text-[11px] text-slate-400">
            Durable message jobs — newest first. Select a row for the full delivery history.
          </p>
        </div>

        {jobsQuery.isPending ? (
          <div
            className={cn('divide-y divide-slate-50', shimmering && 'skeleton-shimmer')}
            role="status"
            aria-live="polite"
          >
            <span className="sr-only">Loading message history…</span>
            {/* A quiet preview — four rows, not a wall. */}
            {[...Array(4)].map((_, i) => (
              <JobRowSkeleton key={i} />
            ))}
          </div>
        ) : jobsQuery.isError ? (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
            <AlertTriangle className="h-5 w-5 text-rose-400" />
            <p className="text-xs font-semibold text-slate-600">Unable to load message history</p>
            <Button size="sm" variant="outline" onClick={() => void jobsQuery.refetch()} className="text-xs">
              Try again
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center">
            {statusFilter === 'all' ? (
              <Send className="mx-auto mb-1 h-6 w-6 text-slate-300" />
            ) : (
              <FileText className="mx-auto mb-1 h-6 w-6 text-slate-300" />
            )}
            <p className="text-xs font-semibold text-slate-500">
              {statusFilter === 'all' ? 'No messages yet' : 'No messages with this status'}
            </p>
            <p className="text-xs text-slate-400">
              {statusFilter === 'all'
                ? 'Messages sent from FUSION ONE will appear here.'
                : 'Try a different status filter.'}
            </p>
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-50">
              {rows.map((job) => (
                <JobRow key={job.id} job={job} onOpen={setOpenJobId} />
              ))}
            </div>
            {jobsQuery.hasNextPage && (
              <div className="border-t border-slate-100 bg-slate-50/50 px-4 py-3 text-center sm:px-5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void jobsQuery.fetchNextPage()}
                  isLoading={jobsQuery.isFetchingNextPage}
                  className="text-xs"
                >
                  {jobsQuery.isFetchingNextPage ? (
                    <Loader2 className="h-3.5 w-3.5" />
                  ) : (
                    <Clock className="h-3.5 w-3.5" />
                  )}
                  Load older messages
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      <JobDetailsDialog jobId={openJobId} onClose={() => setOpenJobId(null)} />
    </div>
  );
}
