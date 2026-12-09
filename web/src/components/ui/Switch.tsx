// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Switch — the application's ONE accessible toggle-switch primitive.
 *
 * A genuine switch (WAI-ARIA `role="switch"`), not a styled checkbox: it uses
 * a <button> with `aria-checked`, toggles on click + Space + Enter (the
 * native button activation), and never exposes a checkbox role or the
 * indeterminate tri-state. It replaces the raw
 * `<input type="checkbox" className="accent-indigo-600">` pattern that
 * predated this primitive across the Settings/Profile automation surfaces.
 *
 * Geometry: a `h-5 w-9` track (20×36px) with a `h-4 w-4` knob that translates
 * by 16px when on — the same compact, consistent size used across every
 * automation row. Disabled dims to 50% and removes pointer interaction.
 *
 * The brand color (indigo-600 on, slate-200 off) matches the existing
 * primary-action tokens used by Button / accent checkboxes elsewhere.
 */
import { forwardRef } from 'react'
import { cn } from '@/components/ui/utils'

export interface SwitchProps {
  /** Whether the switch is on. */
  checked: boolean
  /** Called with the next desired state (the parent owns the source of truth). */
  onCheckedChange: (checked: boolean) => void
  /** Disables interaction and dims the control. */
  disabled?: boolean
  /** Accessible label (required when no visible label is associated via htmlFor). */
  'aria-label'?: string
  /** Optional id to associate with a <label htmlFor=...>. */
  id?: string
  /** Optional extra classes on the root button. */
  className?: string
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { checked, onCheckedChange, disabled, 'aria-label': ariaLabel, id, className },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (disabled) return
        onCheckedChange(!checked)
      }}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1',
        checked ? 'bg-indigo-600' : 'bg-slate-200',
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition-transform',
          checked ? 'translate-x-4' : 'translate-x-0.5',
        )}
      />
    </button>
  )
})
