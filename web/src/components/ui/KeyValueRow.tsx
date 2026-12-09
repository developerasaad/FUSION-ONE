// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * KeyValueRow — the application's ONE summary key/value row primitive.
 *
 * One row of a summary card: an optional leading icon, a label, the value,
 * an optional state badge (e.g. a Verified pill), and an optional trailing
 * action (Change / Manage). Rows stack with a divider between them (the
 * `first:border-t-0` rule keeps the top edge clean).
 *
 * Composition only: the value, state, and action are the caller's; this
 * primitive owns the row's padding, alignment, and the divider rhythm so
 * every summary card reads as one product.
 */
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/components/ui/utils'

export interface KeyValueRowProps {
  icon?: LucideIcon
  label: string
  /** The primary value (text or structured). */
  value: ReactNode
  /** An optional small hint under the value. */
  hint?: ReactNode
  /** Optional state node (e.g. a Verified pill) beside the action. */
  state?: ReactNode
  /** Optional trailing action (Change / Manage button). */
  action?: ReactNode
  className?: string
}

export function KeyValueRow({
  icon: Icon,
  label,
  value,
  hint,
  state,
  action,
  className,
}: KeyValueRowProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3.5 first:border-t-0',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        {Icon && <Icon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />}
        <div className="min-w-0">
          <p className="text-[11px] text-slate-400">{label}</p>
          {/* A <div> (not <p>) so the value may carry block-level placeholders
              (e.g. <Skeleton>) — <p> cannot contain <div> in valid HTML. */}
          <div className="truncate text-xs font-semibold text-slate-900">{value}</div>
          {hint && <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {state}
        {action}
      </div>
    </div>
  )
}
