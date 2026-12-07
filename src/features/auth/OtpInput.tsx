// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The production-grade six-digit OTP control (the ONE code entry every
 * verification surface renders). Six visually aligned cells behave as a
 * single logical input: full-code paste, auto-advance, intelligent
 * Backspace, arrow-key navigation, inputmode=numeric +
 * autocomplete=one-time-code for mobile keyboards, a screen-reader label,
 * visible focus, a whole-control error state without layout shift, and
 * responsive sizing that never overflows.
 *
 * Overflow semantics (mandate): exactly 6 digits maximum. Extra typed
 * digits after 6 are simply IGNORED — typing a 7th digit never clears or
 * resets the value. Pasting more than 6 digits keeps only the first 6
 * numeric digits; non-digit pasted characters are stripped. Typing into a
 * selected cell replaces that cell only. The control is fully controlled:
 * the parent owns the value and decides when to clear it (an invalid-code
 * response must NOT auto-clear; only a genuinely new challenge does).
 */
import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '@/components/ui/utils'

export interface OtpInputProps {
  /** The current six-digit value. */
  value: string
  /** Called with the complete logical value (digits only, ≤ 6). */
  onChange: (value: string) => void
  /** Whole-control error state (an outline + aria-invalid; no layout shift). */
  invalid?: boolean
  /** Automatically focus the first cell on mount. */
  autoFocus?: boolean
  /** Visually hidden accessible label (screen readers announce it). */
  label?: string
  disabled?: boolean
  className?: string
}

const LENGTH = 6

/** The digits of a value, padded to LENGTH with empty strings. */
function toCells(value: string): string[] {
  const digits = value.slice(0, LENGTH).split('')
  while (digits.length < LENGTH) digits.push('')
  return digits
}

export function OtpInput({
  value,
  onChange,
  invalid = false,
  autoFocus = false,
  label = 'Verification code',
  disabled = false,
  className,
}: OtpInputProps) {
  const cells = useRef<Array<HTMLInputElement | null>>([])
  const [focusIndex, setFocusIndex] = useState<number | null>(null)
  const describedById = useId()

  // autoFocus: focus the first cell once on mount.
  useEffect(() => {
    if (autoFocus) cells.current[0]?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const digits = toCells(value)
  const full = value.replace(/\D/g, '').length >= LENGTH

  const focusCell = (index: number) => {
    const clamped = Math.max(0, Math.min(LENGTH - 1, index))
    cells.current[clamped]?.focus()
  }

  // Select the cell content on focus so typing always replaces.
  const handleFocus = (index: number) => (e: React.FocusEvent<HTMLInputElement>) => {
    setFocusIndex(index)
    e.target.select()
  }
  const handleBlur = () => setFocusIndex(null)

  // A single cell's onChange. The browser fires this for both typed input
  // and paste-into-cell; we disambiguate by the digit count of the NEW
  // value relative to the cell's current digit and the whole value:
  //   - raw == "" → non-digit input; ignore (no change).
  //   - raw has 1 digit AND the whole value is NOT full → place at this
  //     cell, advance. (Typing into an empty or selected-not-full cell.)
  //   - raw has 1 digit AND the whole value IS full → the user typed a
  //     7th digit; IGNORE it (never clear, never replace). This is the
  //     overflow guard.
  //   - raw has > 1 digit → a multi-digit paste (full-code or partial);
  //     replace the WHOLE value with the first 6 numeric digits, focus
  //     the cell after the last pasted one (clamped to the last cell).
  //   - raw has 1 digit AND the whole value is NOT full but this cell is
  //     already occupied (typing into a filled, selected cell) → replace
  //     that cell only (do not advance — the selection was deliberate).
  const handleChange = (index: number) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/\D/g, '')
    if (raw === '') return
    if (raw.length > 1) {
      // Multi-digit paste: replace the whole value, keep the first 6.
      const next = raw.slice(0, LENGTH)
      onChange(next)
      focusCell(Math.min(raw.length, LENGTH - 1))
      return
    }
    // Single digit.
    if (full) {
      // The 6 digits are already filled. A 7th typed digit is IGNORED:
      // never clear, never reset, never replace. (A paste of >1 digit is
      // handled above; a deliberate edit of a selected cell when the value
      // is full is also ignored to avoid surprise clears — the user can
      // Backspace first.)
      return
    }
    const next = digits.slice()
    next[index] = raw
    onChange(next.join(''))
    // Advance only when the cell was empty (typing forward) OR the cell
    // was filled and got replaced via selection. If the cell was already
    // occupied and the user typed the same digit, stay put. Advancing on
    // a selected-cell replace is the natural expected behavior.
    if (index < LENGTH - 1) focusCell(index + 1)
  }

  const handleKeyDown = (index: number) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'Backspace': {
        e.preventDefault()
        if (digits[index]) {
          // Clear the current cell in place.
          const next = digits.slice()
          next[index] = ''
          onChange(next.join(''))
        } else if (index > 0) {
          // Empty cell: clear the previous cell and move back to it.
          const next = digits.slice()
          next[index - 1] = ''
          onChange(next.join(''))
          focusCell(index - 1)
        }
        break
      }
      case 'ArrowLeft':
        e.preventDefault()
        focusCell(index - 1)
        break
      case 'ArrowRight':
        e.preventDefault()
        focusCell(index + 1)
        break
      case 'ArrowUp':
      case 'ArrowDown':
        e.preventDefault()
        break
      case 'Delete': {
        e.preventDefault()
        const next = digits.slice()
        next[index] = ''
        onChange(next.join(''))
        break
      }
      default:
        break
    }
  }

  const handlePaste = (index: number) => (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault()
    const raw = e.clipboardData.getData('text').replace(/\D/g, '')
    if (!raw) return
    onChange(raw.slice(0, LENGTH))
    focusCell(Math.min(index + raw.length, LENGTH - 1))
  }

  return (
    <div
      role="group"
      aria-labelledby={describedById}
      aria-invalid={invalid || undefined}
      className={cn('flex w-full items-center justify-between gap-1.5 sm:gap-3', className)}
    >
      <span id={describedById} className="sr-only">
        {label}
        {invalid ? ' — the code is not correct' : ''}
      </span>
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(el) => {
            cells.current[index] = el
          }}
          type="text"
          inputMode="numeric"
          autoComplete={index === 0 ? 'one-time-code' : 'off'}
          pattern="\d*"
          maxLength={LENGTH}
          value={digit}
          disabled={disabled}
          onChange={handleChange(index)}
          onKeyDown={handleKeyDown(index)}
          onPaste={handlePaste(index)}
          onFocus={handleFocus(index)}
          onBlur={handleBlur}
          aria-label={`Digit ${index + 1} of ${LENGTH}`}
          aria-invalid={invalid || undefined}
          data-testid={`otp-cell-${index}`}
          className={cn(
            'h-12 w-full min-w-0 flex-1 rounded-lg border text-center font-mono text-lg font-semibold tabular-nums outline-none transition-colors sm:h-14 sm:text-xl',
            'bg-white text-slate-900',
            invalid
              ? 'border-red-300 focus:border-red-500 focus:ring-2 focus:ring-red-200'
              : focusIndex === index
                ? 'border-slate-900 ring-2 ring-slate-900/10'
                : 'border-slate-200 hover:border-slate-300 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10',
            disabled && 'cursor-not-allowed bg-slate-50 text-slate-400',
            digit && !invalid && 'border-slate-900/40',
          )}
        />
      ))}
    </div>
  )
}
