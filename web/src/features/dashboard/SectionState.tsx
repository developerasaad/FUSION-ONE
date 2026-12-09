// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Shared presentation components for the dashboard's independently loaded
 * sections: the error/retry presentations, the quiet refresh indicators
 * and the compact per-section status slot. The frontend renders
 * backend-authoritative data — it never substitutes zeros for unavailable
 * figures.
 *
 * Static interface, dynamic data: none of these components participates
 * in layout flow when inactive, so a section's state transitions never
 * reflow the card grid:
 *
 *   SectionError         — the centered error + Retry used INSIDE an
 *                          existing plot/content region (the region keeps
 *                          its allocated geometry; the error overlays it).
 *   SectionErrorInline   — the compact one-line error + Retry for cards
 *                          with a reserved status slot.
 *   SectionRefreshing    — the zero-footprint "Updating…" header overlay.
 *   SectionRefreshFailed — the zero-footprint "Update failed · Retry"
 *                          header overlay (cached data stays presented).
 */
import { cn } from '@/components/ui/utils'
import { Button } from '@/components/ui/Button'

export { sectionStates, type SectionStates } from './sectionStates'

/** The one shared per-section error presentation with an individual
 * Retry. Rendered inside an EXISTING content region (e.g. the chart's
 * plot area) — it overlays the region and never changes its geometry. */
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

/** The compact one-line error + Retry for a card's reserved status slot
 * (Payment Overview, Stock Overview). Same geometry as the notices it
 * shares the slot with — the card keeps its allocated height. */
export function SectionErrorInline({ onRetry, message }: { onRetry: () => void; message: string }) {
  return (
    <div className="flex items-center justify-center gap-2 flex-wrap" role="alert">
      <p className="text-[10px] text-slate-500 text-center">{message}</p>
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2.5 text-[10px]"
        onClick={onRetry}
      >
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

/**
 * The zero-footprint refresh-failure indicator: the cached data stays
 * presented, this overlay states plainly that the refresh FAILED and the
 * figures may be stale, and its Retry re-runs the section's request.
 *
 * Same overlay contract as SectionRefreshing (absolute, right-full, no
 * layout space reserved) — an activation never reflows the header, and
 * the indicator never obscures the title, tabs or adjacent controls. It
 * is a REAL button (keyboard focusable, activated with Enter) whenever
 * visible; inactive it is hidden from interaction and assistive tech.
 */
export function SectionRefreshFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <button
      type="button"
      onClick={onRetry}
      className={cn(
        'absolute right-full top-1/2 -translate-y-1/2 mr-2 whitespace-nowrap rounded-md',
        'text-[10px] font-medium text-rose-500 hover:text-rose-700',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300',
      )}
    >
      Update failed · Retry
    </button>
  )
}
