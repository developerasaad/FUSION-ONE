// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState } from 'react'
import { Store, Lock, Send, QrCode, Pencil } from 'lucide-react'
import { useSession } from '@/components/providers/SessionProvider'
import { Tooltip } from '@/components/ui/Tooltip';
import { Button } from '@/components/ui/Button'
import { PageContainer } from '@/components/ui/PageContainer'
import { PageGrid, PageGridColumn } from '@/components/ui/PageGrid'
import { SummaryCard } from '@/components/ui/SummaryCard'
import { KeyValueRow } from '@/components/ui/KeyValueRow'
import { ToggleRow } from '@/components/ui/ToggleRow'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { Skeleton } from '@/components/ui/Skeleton'
import { useStore } from '@/features/settings/api'
import { AUTO_SEND_FIELDS } from '@fusion-one/core'
import {
  BusinessProfileEditDialog,
} from '@/features/settings/BusinessProfileEditDialog'
import {
  useAutomationSettings,
} from '@/features/settings/AutomationManageDialog'
import {
  PaymentDetailsManageDialog,
  usePaymentDetailsSummary,
} from '@/features/settings/PaymentDetailsManageDialog'

/** A disabled action with a lock + explanation. Used when an action is
 *  unavailable because of a capability (owner-only), never because of
 *  loading — the position is preserved and the user is told why. */
function LockedAction({ label, reason }: { label: string; reason: string }) {
  return (
    <Tooltip label={reason}>
      {/* The span wrapper keeps the tooltip's hover target alive while the
          button is disabled (disabled controls swallow pointer events) —
          the explanation stays reachable. */}
      <span className="inline-flex">
        <Button
          variant="outline"
          size="sm"
          className="h-7 cursor-not-allowed text-[11px] opacity-60"
          disabled
          aria-label={`${label} — ${reason}`}
        >
          <Lock className="h-3 w-3" />
          {label}
        </Button>
      </span>
    </Tooltip>
  )
}

/** BUSINESS PROFILE — the summary card. Reads the shared cached store row;
 *  the full edit form lives in the BusinessProfileEditDialog. The rows
 *  ALWAYS render (with "—" fallbacks while pending) so the card never
 *  collapses-then-expands. Branding (logo + signature) is NOT summarized
 *  here — the edit dialog owns the branding uploaders, so the card stays
 *  a pure facts summary. The card is the EQUAL-HEIGHT pair's left half:
 *  `h-full` fills its column and the key/value rows `grow` to share any
 *  surplus height with the neighbour (the tallest card defines the row;
 *  rows keep their content height as the minimum — never squashed). */
function BusinessProfileCard() {
  const { isOwner } = useSession()
  const { data: store, isLoading } = useStore()
  const [editOpen, setEditOpen] = useState(false)

  return (
    <SummaryCard
      icon={Store}
      title="Business profile"
      description="Used on all bills and PDFs."
      className="h-full"
      bodyClassName="flex flex-col"
      action={
        isOwner ? (
          <Button variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => setEditOpen(true)}>
            <Pencil className="h-3 w-3" />
            Edit
          </Button>
        ) : (
          <LockedAction label="Edit" reason="Only the owner can change store details." />
        )
      }
    >
      <KeyValueRow className="grow" label="Store name" value={isLoading ? <Skeleton className="h-3.5 w-32" /> : store?.name || '—'} />
      <KeyValueRow className="grow" label="Phone" value={isLoading ? <Skeleton className="h-3.5 w-28" /> : store?.phone || '—'} />
      <KeyValueRow className="grow" label="Email" value={isLoading ? <Skeleton className="h-3.5 w-40" /> : store?.email || '—'} />
      <KeyValueRow className="grow" label="Address" value={isLoading ? <Skeleton className="h-3.5 w-44" /> : store?.address || '—'} />
      {store?.gstin ? <KeyValueRow className="grow" label="GSTIN" value={store.gstin} /> : null}
      {store?.website ? <KeyValueRow className="grow" label="Website" value={store.website} /> : null}

      <BusinessProfileEditDialog isOpen={editOpen} onClose={() => setEditOpen(false)} />
    </SummaryCard>
  )
}

/** MESSAGING AUTOMATION — the inline automation card. The dialog is GONE.
 *  The five switches render inline as compact title + Switch rows (no
 *  per-row descriptions — the labels are self-explanatory and the card
 *  stays dense) with per-row optimistic save, per-row saving state, and
 *  rollback on failure. The card is the EQUAL-HEIGHT pair's right half:
 *  `h-full` fills its column, the rows wrapper is `flex-1` so the "Changes
 *  save automatically" footer stays pinned to the card's bottom edge, and
 *  the rows `grow` to share any surplus height with the neighbour (rows
 *  keep their content height as the minimum — never squashed, never a
 *  dead band at the bottom). The switches render as real disabled Switches
 *  while the initial read pends (never a whole-card skeleton). */
function MessagingAutomationCard() {
  const { settings, pending, saving, toggle, isOwner } = useAutomationSettings()

  return (
    <SummaryCard
      icon={Send}
      title="Messaging automation"
      description="What FUSION ONE sends automatically on WhatsApp."
      className="h-full"
      bodyClassName="flex flex-col"
    >
      {!isOwner && (
        <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-3 text-[11px] text-slate-500">
          <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          Read-only — only the owner can change message settings.
        </div>
      )}

      <div
        role={pending ? 'status' : undefined}
        aria-live={pending ? 'polite' : undefined}
        aria-busy={pending || undefined}
        className="flex flex-1 flex-col"
      >
        {pending && <span className="sr-only">Loading message settings…</span>}
        {AUTO_SEND_FIELDS.map(({ key, label }) => {
          const isSaving = saving.has(key)
          return (
            <ToggleRow
              key={key}
              title={label}
              checked={pending ? false : settings[key]}
              onCheckedChange={(next) => toggle(key, next)}
              disabled={pending || !isOwner || isSaving}
              className="grow items-center"
              saving={
                isSaving ? (
                  <span className="text-[10px] font-medium text-slate-400" aria-live="polite">
                    Saving…
                  </span>
                ) : null
              }
            />
          )
        })}
      </div>

      <div className="flex items-center gap-2 border-t border-slate-100 px-5 py-3.5 text-[11px] leading-relaxed text-slate-400">
        <Send className="h-3.5 w-3.5 text-indigo-600" />
        Changes save automatically.
      </div>
    </SummaryCard>
  )
}

/** PAYMENT DETAILS — the thin full-width strip beneath the two cards. The
 *  configuration itself lives in the PaymentDetailsManageDialog (opened
 *  through the Manage action); the strip summarizes the three facts inline
 *  (UPI ID, QR state, Pay now state) on ONE row so the card stays thin.
 *  While the read pends, the facts render skeleton placeholders in place
 *  (never a collapse-then-expand). */
function PaymentDetailsCard() {
  const { isOwner } = useSession()
  const details = usePaymentDetailsSummary()
  const [manageOpen, setManageOpen] = useState(false)
  const pending = details === null

  return (
    <SummaryCard
      icon={QrCode}
      title="Payment details"
      description="The UPI destination customers receive on Pay now."
      action={
        isOwner ? (
          <Button variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => setManageOpen(true)}>
            Manage
          </Button>
        ) : (
          <LockedAction label="Manage" reason="Only the owner can change payment details." />
        )
      }
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5 sm:gap-x-6">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[11px] text-slate-400">UPI ID</span>
          {pending ? (
            <Skeleton className="h-3.5 w-32" />
          ) : (
            <span className="truncate text-xs font-semibold text-slate-900">
              {details.upiId || 'Not set'}
            </span>
          )}
        </div>
        <span className="hidden h-4 w-px bg-slate-200 sm:block" aria-hidden />
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-slate-400">QR code</span>
          {pending ? (
            <Skeleton className="h-4 w-24 rounded-full" />
          ) : (
            <StatusBadge tone={details.qrConfigured ? 'ok' : 'warn'}>
              {details.qrConfigured ? 'Configured' : 'Not configured'}
            </StatusBadge>
          )}
        </div>
        <span className="hidden h-4 w-px bg-slate-200 sm:block" aria-hidden />
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-slate-400">Pay now</span>
          {pending ? (
            <Skeleton className="h-4 w-12 rounded-full" />
          ) : (
            <StatusBadge tone={details.enabled ? 'ok' : 'neutral'}>
              {details.enabled ? 'On' : 'Off'}
            </StatusBadge>
          )}
        </div>
      </div>
      <PaymentDetailsManageDialog isOpen={manageOpen} onClose={() => setManageOpen(false)} />
    </SummaryCard>
  )
}

/**
 * /settings — the business configuration hub.
 *
 * Desktop composition (lg+): Business profile (7 cols) and Messaging
 * automation (5 cols, compact switch rows) side by side as an EQUAL-HEIGHT
 * pair (`<PageGrid align="stretch">`): both columns fill the row — the
 * tallest card defines the shared height — and each card (`h-full`)
 * distributes the surplus across its own rows (flex `grow`), so the extra
 * space is shared by the content, never stranded as a dead band inside a
 * stretched card. Payment details is a THIN full-width strip below the
 * grid — its configuration lives in the focused dialog opened through the
 * strip's Manage action. Below lg the cards stack in source order at
 * natural height (the stretch only applies to the lg+ row). The page
 * itself is FLUID (PageContainer standard) — the content reflows with the
 * viewport, no stranded side margins at any screen size.
 *
 * Content is top-aligned and flows downward (never vertically centered).
 * Loading is structural (skeletons reserve the final layout); actions are
 * stable (disabled + explanation when a capability is missing, never
 * hidden by a transient state).
 */
export default function SettingsPage() {
  return (
    <PageContainer variant="standard">
      <div className="space-y-5">
        <div>
          <h1 className="text-sm font-semibold leading-none tracking-tight text-slate-900">Settings</h1>
          <p className="mt-1 text-[11px] text-slate-400">Business configuration and integrations</p>
        </div>
        <PageGrid align="stretch">
          <PageGridColumn span={7}>
            <BusinessProfileCard />
          </PageGridColumn>
          <PageGridColumn span={5}>
            <MessagingAutomationCard />
          </PageGridColumn>
        </PageGrid>
        <PaymentDetailsCard />
      </div>
    </PageContainer>
  )
}
