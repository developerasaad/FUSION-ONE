// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SectionHeading — the application's ONE in-page section heading.
 *
 * A small title + optional description that sits above a section block
 * (the "Overview" / "Delivery health" / "Message history" headings inside
 * a page, below the page title). Deliberately quieter than the page title:
 * `text-sm font-semibold` with an optional `text-[11px] text-slate-400`
 * description, plus an optional trailing action (e.g. "Show failed
 * messages") that wraps below on narrow widths.
 */
import type { ReactNode } from 'react'
import { cn } from '@/components/ui/utils'

export interface SectionHeadingProps {
  title: string
  description?: ReactNode
  /** Optional trailing action on the right (wraps below on narrow widths). */
  action?: ReactNode
  className?: string
}

export function SectionHeading({ title, description, action, className }: SectionHeadingProps) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-x-4 gap-y-2', className)}>
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {description && <p className="mt-1 text-[11px] text-slate-400">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}
