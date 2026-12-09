// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ToggleRow — the application's ONE inline automation row primitive.
 *
 * A title + short description on the left, a trailing Switch (and optional
 * per-row saving indicator) on the right. Same divider rhythm as KeyValueRow
 * (`border-t border-slate-100 px-5 py-3.5 first:border-t-0`) so a stack of
 * ToggleRows reads as one composed card with KeyValueRows.
 *
 * Composition only: the title, description, checked state, and saving flag
 * are the caller's. This primitive owns the row's padding, alignment, the
 * divider, and the trailing Switch + indicator layout so every automation
 * surface reads as one product.
 */
import type { ReactNode } from 'react'
import { cn } from '@/components/ui/utils'
import { Switch } from '@/components/ui/Switch'

export interface ToggleRowProps {
  /** The row's visible title (e.g. "Sales Invoice"). */
  title: string
  /** A short, understandable description under the title. */
  description?: string
  /** Whether the switch is on. */
  checked: boolean
  /** Called with the next desired state. */
  onCheckedChange: (checked: boolean) => void
  /** Disables the switch (e.g. while the initial read pends, or for non-owners). */
  disabled?: boolean
  /** Accessible label for the switch (defaults to the title). */
  'aria-label'?: string
  /** Optional leading icon (same h-4 w-4 slate-400 treatment as KeyValueRow). */
  icon?: ReactNode
  /** Optional inline saving indicator node (e.g. a small "Saving…" text). */
  saving?: ReactNode
  className?: string
}

export function ToggleRow({
  title,
  description,
  checked,
  onCheckedChange,
  disabled,
  'aria-label': ariaLabel,
  icon,
  saving,
  className,
}: ToggleRowProps) {
  return (
    <div
      className={cn(
        'flex items-start justify-between gap-3 border-t border-slate-100 px-5 py-3.5 first:border-t-0',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        {icon && <span className="mt-0.5 shrink-0 text-slate-400">{icon}</span>}
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-900">{title}</p>
          {description && (
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">{description}</p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {saving}
        <Switch
          checked={checked}
          onCheckedChange={onCheckedChange}
          disabled={disabled}
          aria-label={ariaLabel ?? title}
        />
      </div>
    </div>
  )
}
