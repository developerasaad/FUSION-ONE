// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * StatusBadge — the application's ONE compact status pill for summary
 * surfaces (Verified / Not configured / Enabled / Disabled / Connected).
 *
 * A small rounded pill with a tone-driven color (ok / warn / bad /
 * neutral) and an optional leading icon. Used by the Settings and
 * Messaging summary cards to show actual configuration state at a glance
 * without exposing internal enums.
 */
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/components/ui/utils'

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'neutral'

export interface StatusBadgeProps {
  tone?: BadgeTone
  icon?: LucideIcon
  children: ReactNode
  className?: string
}

const TONE_CLASS: Record<BadgeTone, string> = {
  ok: 'border-emerald-100 bg-emerald-50 text-emerald-700',
  warn: 'border-amber-100 bg-amber-50 text-amber-700',
  bad: 'border-rose-100 bg-rose-50 text-rose-700',
  neutral: 'border-slate-100 bg-slate-50 text-slate-600',
}

export function StatusBadge({ tone = 'neutral', icon: Icon, children, className }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold',
        TONE_CLASS[tone],
        className,
      )}
    >
      {Icon && <Icon className="h-3 w-3" aria-hidden />}
      {children}
    </span>
  )
}
