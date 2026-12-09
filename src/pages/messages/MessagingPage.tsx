// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MessagingPage — the ONE cohesive operational Messaging surface (route
 * /messages). No tabs: a single continuous page that reads top-to-bottom
 * as the messaging operation's monitoring view.
 *
 *   1. Overview metrics  — compact today/pending/failed counts (4 tiles).
 *   2. Delivery health   — WhatsApp connection + processor health + last
 *                           delivery, with an attention state when messages
 *                           need action (filters the history below).
 *   3. Message history   — the durable job history with search, status
 *                           filter, pagination, and the details dialog.
 *
 * Automation and Payment Details configuration have MOVED to Settings
 * (/settings) — they are no longer on this page. The Messaging area is
 * operational only.
 *
 * Data source: ONE overview read (GET /api/message/overview) drives the
 * metrics + the delivery-health card; the history uses its own keyset-
 * paginated read (GET /api/message/jobs). The details dialog reuses the
 * existing GET /api/message/jobs/:id read.
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  AlertCircle,
  BadgeCheck,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { useSession } from '@/components/providers/SessionProvider'
import { useToast } from '@/components/ui/Toast'
import { Button } from '@/components/ui/Button'
import { PageContainer } from '@/components/ui/PageContainer'
import { PageHeader } from '@/components/PageHeader'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { MetricGrid, MetricTile, type MetricTone } from '@/components/ui/MetricTile'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { useMessagingOverview, useSyncIntegration } from '@/features/messaging/queries'
import type { MessageJobStatus } from '@/platform/messaging/types'
import { formatWhen } from '@/components/messaging/status'
import { HistorySection } from '@/components/messaging/HistorySection'

/** A compact summary fact row inside the delivery-health card. */
function HealthRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 first:border-t-0">
      <span className="text-[11px] text-slate-500">{label}</span>
      <span className="min-w-0 truncate text-right text-xs font-medium text-slate-900">
        {value}
      </span>
    </div>
  )
}

/** The delivery-health card — quiet when healthy, attention state when
 *  messages need action (the "Show failed messages" action filters the
 *  history below by seeding its status filter). */
function DeliveryHealthCard({
  needsAttention,
  failedCount,
  onShowFailed,
}: {
  needsAttention: boolean
  failedCount: number
  onShowFailed: () => void
}) {
  const { isOwner } = useSession()
  const { error } = useToast()
  const overviewQuery = useMessagingOverview()
  const syncMutation = useSyncIntegration()
  const meta = overviewQuery.data?.meta ?? null
  const loading = overviewQuery.data == null

  const handleSync = () => {
    syncMutation.mutate(undefined, {
      onSuccess: (result) => {
        if (result.notConfigured) {
          error(
            'Not configured',
            'The backend WhatsApp Cloud API credentials are incomplete — set the missing variables shown above in the backend environment.',
          )
        }
      },
      onError: (cause) => {
        error('Sync failed', cause instanceof Error ? cause.message : 'Unable to sync integration health.')
      },
    })
  }

  const configured = meta?.configured ?? false

  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-3.5 w-3.5 text-indigo-600" />
          <h2 className="text-xs font-semibold text-slate-900">Delivery health</h2>
        </div>
        <div className="flex items-center gap-2">
          {configured ? (
            <StatusBadge tone="ok" icon={BadgeCheck}>Connected</StatusBadge>
          ) : (
            <StatusBadge tone="warn" icon={AlertCircle}>Configuration incomplete</StatusBadge>
          )}
          {isOwner && (
            <Button
              size="sm"
              variant="outline"
              onClick={handleSync}
              isLoading={syncMutation.isPending}
              className="shrink-0 gap-1.5 text-xs h-7"
            >
              <RefreshCw className="h-3 w-3" />
              Sync
            </Button>
          )}
        </div>
      </header>

      {/* Precise configuration diagnostics — missing variable NAMES only. */}
      {!meta?.configured && meta && meta.missingConfiguration.length > 0 && (
        <div className="border-b border-slate-100 bg-amber-50/60 px-5 py-3">
          <p className="text-xs font-semibold text-amber-800">Missing from the backend environment:</p>
          <p className="mt-1 text-[11px] leading-relaxed text-amber-700">
            {meta.missingConfiguration.map((name) => (
              <span key={name} className="mr-1.5 font-mono font-semibold">
                {name}
              </span>
            ))}
          </p>
        </div>
      )}

      {/* The attention state when messages need action. */}
      {needsAttention && (
        <div className="border-b border-slate-100 bg-rose-50/60 px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-px h-4 w-4 shrink-0 text-rose-600" />
              <div>
                <p className="text-xs font-semibold text-rose-800">
                  {failedCount} {failedCount === 1 ? 'message needs' : 'messages need'} attention
                </p>
                <p className="mt-0.5 text-[11px] text-rose-700">
                  Some messages could not be delivered.
                </p>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={onShowFailed} className="shrink-0 text-xs h-7">
              Show failed messages
            </Button>
          </div>
        </div>
      )}

      {/* Health fact rows. */}
      <div aria-busy={loading || undefined}>
        <HealthRow
          label="WhatsApp"
          value={configured ? 'Connected' : 'Not configured'}
        />
        <HealthRow
          label="Message processing"
          value={loading ? '—' : 'Running'}
        />
        <HealthRow
          label="Last successful delivery"
          value={loading ? '—' : formatWhen(meta?.lastSuccessfulSendAt)}
        />
      </div>
    </section>
  )
}

/** The overview metrics — compact today/pending/failed counts. Uses the
 *  real messaging overview read (no invented metrics). Up to 4 tiles in
 *  one row on large screens, 2x2 on small. */
function OverviewMetrics() {
  const overviewQuery = useMessagingOverview()
  const jobs = overviewQuery.data?.jobs ?? null

  const metrics: ReadonlyArray<{ label: string; value: number | null; tone: MetricTone }> = [
    { label: 'Sent today', value: jobs?.sentToday ?? null, tone: 'ok' },
    { label: 'Pending', value: jobs?.pending ?? null, tone: 'busy' },
    { label: 'Failed today', value: jobs?.failed ?? null, tone: 'bad' },
    { label: 'Awaiting delivery', value: jobs?.awaitingDelivery ?? null, tone: 'busy' },
  ]

  return (
    <section aria-busy={overviewQuery.isLoading || undefined}>
      <MetricGrid>
        {metrics.map((m) => (
          <MetricTile key={m.label} label={m.label} value={m.value} tone={m.tone} />
        ))}
      </MetricGrid>
      {overviewQuery.isError && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-[11px] text-rose-700">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          Unable to load the messaging overview.
          <button
            type="button"
            className="ml-auto font-semibold underline underline-offset-2"
            onClick={() => void overviewQuery.refetch()}
          >
            Try again
          </button>
        </div>
      )}
    </section>
  )
}

export default function MessagingPage() {
  const overviewQuery = useMessagingOverview()
  const jobs = overviewQuery.data?.jobs ?? null
  const failedCount = jobs?.failed ?? 0
  const needsAttention = !overviewQuery.isLoading && failedCount > 0

  // The "Show failed messages" action from the delivery-health card seeds
  // the history's status filter. The HistorySection owns its own filter
  // state; we communicate the requested filter through a one-shot prop
  // (requestedStatus) that the history consumes and clears. This keeps the
  // page continuous (no navigation, no tabs).
  const [pendingStatus, setPendingStatus] = useState<MessageJobStatus | null>(null)

  return (
    <PageContainer variant="wide">
      <div className="space-y-6">
        {/* The application's standard page header (the Party Detail
            pattern): title + subtitle on the left, the contextual Back on
            the right. The Back label is deliberately "Back" — Messaging is
            reachable from many destinations (Dashboard, Sales, Purchase
            Detail, Inventory, historical pages), so it must not name one.
            Browser-history back returns to wherever the user actually came
            from; only a direct entry (no in-app history) falls back to the
            Dashboard route /home (never /dashboard — that path is
            intercepted by the preview proxy). */}
        <PageHeader
          title="Messaging"
          subtitle="WhatsApp messaging — delivery activity and history"
          backTo="/home"
          backLabel="Back"
        />

        <section className="space-y-3">
          <SectionHeading title="Overview" />
          <OverviewMetrics />
        </section>

        <section className="space-y-3">
          <SectionHeading title="Delivery health" />
          <DeliveryHealthCard
            needsAttention={needsAttention}
            failedCount={failedCount}
            onShowFailed={() => setPendingStatus('failed')}
          />
        </section>

        <section className="space-y-3">
          <SectionHeading title="Message history" />
          <HistorySection
            requestedStatus={pendingStatus}
            onStatusConsumed={() => setPendingStatus(null)}
          />
        </section>
      </div>
    </PageContainer>
  )
}
