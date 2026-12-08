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

/** A quiet refresh indicator for a section header (never blocks interaction). */
export function SectionRefreshing({ active }: { active: boolean }) {
  return (
    <span
      className={cn(
        'text-[10px] font-medium text-slate-400 transition-opacity duration-150',
        active ? 'opacity-100' : 'opacity-0',
      )}
      aria-hidden={!active}
    >
      Updating…
    </span>
  )
}
