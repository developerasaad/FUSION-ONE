// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MetricTile — the application's ONE compact metric surface for operational
 * overview counts (the Messaging page's "Sent today / Delivered / Pending /
 * Failed" row).
 *
 * A compact white surface: a micro-uppercase label and a single tabular
 * number. Deliberately not a giant dashboard tile — operational metrics
 * stay quiet. The `tone` drives the number color only when the value is
 * non-zero (a zero failed count reads as neutral, not red).
 *
 * Use the `MetricGrid` wrapper for the responsive row of tiles.
 */
import type { ReactNode } from 'react'
import { cn } from '@/components/ui/utils'

export type MetricTone = 'neutral' | 'ok' | 'busy' | 'bad'

export interface MetricTileProps {
  label: string
  value: number | null
  tone?: MetricTone
  /** Optional small caption under the value. */
  caption?: ReactNode
  className?: string
}

const TONE_CLASS: Record<MetricTone, string> = {
  neutral: 'text-slate-900',
  ok: 'text-emerald-700',
  busy: 'text-amber-700',
  bad: 'text-rose-700',
}

export function MetricTile({ label, value, tone = 'neutral', caption, className }: MetricTileProps) {
  const color = value === null ? 'text-slate-300' : value === 0 ? 'text-slate-900' : TONE_CLASS[tone]
  return (
    <div className={cn('rounded-xl border border-slate-200 bg-white p-4', className)}>
      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{label}</p>
      <p className={cn('mt-1 text-xl font-semibold leading-none tabular-nums', color)}>
        {value === null ? '—' : value.toLocaleString('en-IN')}
      </p>
      {caption && <p className="mt-1 text-[11px] text-slate-400">{caption}</p>}
    </div>
  )
}

export interface MetricGridProps {
  children: ReactNode
  className?: string
}

/** The responsive metric row: 1 col on mobile, 2 on sm, 4 on lg+. */
export function MetricGrid({ children, className }: MetricGridProps) {
  return (
    <div className={cn('grid grid-cols-2 gap-3 sm:grid-cols-4', className)}>
      {children}
    </div>
  )
}
