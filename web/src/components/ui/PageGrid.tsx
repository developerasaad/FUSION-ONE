// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PageGrid — the application's ONE responsive page-grid primitive for
 * summary-driven pages (Profile, Settings).
 *
 * The desktop two-column composition the mandate specifies, with clean
 * stacking on tablet/mobile. Columns are 12-unit wide; the caller picks
 * the column spans. The grid collapses to a single stacked column below
 * the `lg` breakpoint (1024px) — the same product at every width.
 *
 * Use the exported `PageGridColumn` wrapper to give each card its span:
 *
 *   <PageGrid>
 *     <PageGridColumn span={5}><AccountCard/></PageGridColumn>
 *     <PageGridColumn span={7}><SecurityCard/></PageGridColumn>
 *   </PageGrid>
 *
 * On mobile the columns stack in source order. Columns are TOP-ALIGNED at
 * NATURAL height by default (`align="start"`, the grid-level `items-start`)
 * — a shorter card is never stretched to its neighbour's height (stretched
 * cards read as broken: dead space inside the shorter card, artificially
 * spread rows). Pages that WANT an equal-height pair opt in explicitly with
 * `align="stretch"` — the desktop row then stretches both columns to the
 * tallest sibling and the CARDS (h-full) + their rows (flex grow) share the
 * surplus, so the extra space is distributed, never stranded. No page
 * invents its own grid — this primitive owns the responsive collapse and
 * the alignment rule once.
 */
import type { ReactNode } from 'react'
import { cn } from '@/components/ui/utils'

export interface PageGridProps {
  children: ReactNode
  className?: string
  /** Vertical alignment of the columns in the desktop (lg+) row:
   *  - 'start' (default) — columns top-aligned at natural height; a card
   *    is never stretched to its neighbour.
   *  - 'stretch' — equal-height pair: every column fills the row (the
   *    tallest sibling's height). Cards must carry `h-full` and distribute
   *    the surplus across their rows (flex grow) — the primitive only
   *    stretches the columns. Mobile stacking is unaffected either way. */
  align?: 'start' | 'stretch'
}

/** The responsive two-column grid: 12-unit rows, collapsing below lg,
 *  columns top-aligned at natural height (default) or an explicit
 *  equal-height stretch pair (`align="stretch"`). */
export function PageGrid({ children, className, align = 'start' }: PageGridProps) {
  return (
    <div
      className={cn(
        'grid grid-cols-1 items-start gap-5 lg:grid-cols-12',
        align === 'stretch' && 'lg:items-stretch',
        className,
      )}
    >
      {children}
    </div>
  )
}

export interface PageGridColumnProps {
  /** The column span on the 12-unit desktop grid (lg+). Default 6. */
  span?: 4 | 5 | 6 | 7 | 8 | 12
  /** Stack the column's children vertically with the standard page gap. */
  stack?: boolean
  className?: string
  children: ReactNode
}

const SPAN_CLASS: Record<NonNullable<PageGridColumnProps['span']>, string> = {
  4: 'lg:col-span-4',
  5: 'lg:col-span-5',
  6: 'lg:col-span-6',
  7: 'lg:col-span-7',
  8: 'lg:col-span-8',
  12: 'lg:col-span-12',
}

/** One grid cell with a desktop span and a full-width mobile stack. */
export function PageGridColumn({ span = 6, stack, className, children }: PageGridColumnProps) {
  return (
    <div className={cn(SPAN_CLASS[span], stack && 'flex flex-col gap-5', className)}>
      {children}
    </div>
  )
}
