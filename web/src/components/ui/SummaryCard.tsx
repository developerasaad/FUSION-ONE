// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SummaryCard — the application's ONE summary-card primitive.
 *
 * A titled white surface with an optional header action, used by the
 * summary-driven pages (Profile, Settings). The header carries an icon,
 * title, and an optional action (Edit / Manage). The body is the caller's
 * content — typically <KeyValueRow>s or a compact summary block.
 *
 * Composition only: no business state, no padding invented per page. The
 * card owns its border, radius, header band, and the body's outer padding
 * is the caller's concern (key/value rows own their own padding).
 */
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/components/ui/utils'

export interface SummaryCardProps {
  icon: LucideIcon
  title: string
  /** Optional header action (Edit / Manage button). */
  action?: ReactNode
  /** Optional small description under the title. */
  description?: string
  /** Extra classes merged onto the body region. */
  bodyClassName?: string
  children: ReactNode
  className?: string
}

export function SummaryCard({
  icon: Icon,
  title,
  action,
  description,
  bodyClassName,
  children,
  className,
}: SummaryCardProps) {
  return (
    <section className={cn('flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white', className)}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
        <div className="flex items-center gap-2">
          <Icon className="h-3.5 w-3.5 text-indigo-600" aria-hidden />
          <div>
            <h2 className="text-xs font-semibold text-slate-900">{title}</h2>
            {description && <p className="mt-0.5 text-[11px] text-slate-400">{description}</p>}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>
      <div className={cn('flex-1', bodyClassName)}>{children}</div>
    </section>
  )
}
