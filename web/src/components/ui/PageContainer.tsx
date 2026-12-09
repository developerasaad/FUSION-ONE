// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PageContainer — the application's ONE page-width system.
 *
 * Every authenticated page wraps its content in one of three variants. No
 * page invents its own max-width, padding, or centering — the shared shell
 * owns vertical scroll and padding; this component owns the horizontal
 * content measure.
 *
 *   standard  FLUID — the content fills the shell's padded main region at
 *             every viewport (Profile, Settings, Dashboard, Financial
 *             Year). The page responds to the screen: no dead side
 *             margins, the padded shell edge is the only breathing room.
 *   wide      a bounded but generous width (Sales, Purchases, Inventory,
 *             Parties, Payments, Accounts, Proforma, analytics/data-heavy
 *             screens). The default for data tables.
 *   full      the whole available width — use only where a page genuinely
 *             needs every pixel (rare).
 *
 * The shell (AppShell) provides the scroll container and the page padding;
 * PageContainer provides the max-width + centering ONLY. Nesting is safe:
 * a page may render <PageContainer variant="wide"> and inner sections may
 * use standard-width blocks without conflict (each is an independent
 * mx-auto box).
 *
 * Responsive scale: the summary pages (standard) are deliberately FLUID —
 * their card grids compress, stack and re-flow with the viewport, so they
 * use every pixel the shell gives them (the user-visible contract: no
 * stranded side space, content adjusts to the screen). The wide variant
 * stays bounded at 1600px (the largest data surface that still reads as
 * one coherent table, not an endless spreadsheet).
 */
import type { ReactNode } from 'react'
import { cn } from '@/components/ui/utils'

export type PageContainerVariant = 'standard' | 'wide' | 'full'

export interface PageContainerProps {
  /** The horizontal content measure. Default 'wide' (the data-page default). */
  variant?: PageContainerVariant
  className?: string
  children: ReactNode
}

const VARIANT_CLASS: Record<PageContainerVariant, string> = {
  // Fluid — no max-width of our own. The summary-driven pages re-flow
  // (grids collapse, rows wrap), so they can safely use the full padded
  // width at every viewport; a fixed readable column only stranded dead
  // side space on large screens.
  standard: 'max-w-none',
  // max-w-[1600px] — generous but bounded; the data-page default. At
  // 1920px the content reaches 1600px (320px total margin) — still one
  // product, not a miniature. At 1366px it fills the available width.
  wide: 'max-w-[1600px]',
  // No max-width — the page owns the full content row.
  full: 'max-w-full',
}

export function PageContainer({ variant = 'wide', className, children }: PageContainerProps) {
  return (
    <div className={cn('mx-auto w-full', VARIANT_CLASS[variant], className)}>
      {children}
    </div>
  )
}
