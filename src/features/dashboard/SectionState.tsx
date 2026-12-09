// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Shared presentation components for the dashboard's independently loaded
 * sections: the error/retry presentation, the quiet refresh indicator and
 * the stable-height placeholder. The frontend renders backend-authoritative
 * data — it never substitutes zeros for unavailable figures.
 */
import { cn } from '@/components/ui/utils'
import { Button } from '@/components/ui/Button'

export { sectionStates, type SectionStates } from './sectionStates'

/** The one shared per-section error presentation with an individual Retry. */
export function SectionError({ onRetry, message }: { onRetry: () => void; message: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
      <p className="text-xs text-slate-500 max-w-[300px]">{message}</p>
      <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}

/**
 * A quiet refresh indicator for a section header (never blocks interaction).
 *
 * ZERO-FOOTPRINT OVERLAY CONTRACT: the indicator is absolutely positioned
 * relative to its immediate parent (the consumer renders it inside a
 * `relative` container) and therefore NEVER participates in the header's
 * flex layout — neither state reserves layout space. An inactive indicator
 * cannot push sibling controls (tabs, labels) into wrapping or sideways
 * displacement in narrower cards, and an activation cannot reflow the
 * header row (the text simply fades into the gap that already exists
 * between the title and the right-aligned controls). `right-full` anchors
 * it just left of the parent's content, preserving the established visual
 * order ("Updating…" precedes the controls it describes).
 */
export function SectionRefreshing({ active }: { active: boolean }) {
  return (
    <span
      className={cn(
        'pointer-events-none absolute right-full top-1/2 -translate-y-1/2 mr-2 whitespace-nowrap',
        'text-[10px] font-medium text-slate-400 transition-opacity duration-150',
        active ? 'opacity-100' : 'opacity-0',
      )}
      aria-hidden={!active}
    >
      Updating…
    </span>
  )
}
