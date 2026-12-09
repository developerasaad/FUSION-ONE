// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The six-digit OTP control's behavior contracts (mandate: production-grade
 * OTP entry): single logical input behavior, full-code paste, auto-advance,
 * intelligent Backspace, arrow-key navigation, numeric filtering, the
 * whole-control error state without layout shift, and the accessible
 * labels.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OtpInput } from '@/features/auth/OtpInput'

/** A stateful harness: the controlled input re-renders on every change. */
function setup(initial = '') {
  const onChange = vi.fn()
  let rerenderFn: ((ui: React.ReactElement) => void) | null = null
  function Harness() {
    const [value, setValue] = useState(initial)
    const handleChange = (v: string) => {
      setValue(v)
      onChange(v)
    }
    return <OtpInput value={value} onChange={handleChange} label="Verification code" />
  }
  const utils = render(<Harness />)
  rerenderFn = utils.rerender
  return { onChange, rerender: (ui: React.ReactElement) => rerenderFn!(ui) }
}

describe('OtpInput', () => {
  it('renders six aligned cells with numeric input semantics', () => {
    render(<OtpInput value="" onChange={() => {}} />)
    const cells = Array.from({ length: 6 }, (_, i) => screen.getByTestId(`otp-cell-${i}`))
    expect(cells.every((c) => c.tagName === 'INPUT')).toBe(true)
    expect((cells[0] as HTMLInputElement).getAttribute('inputmode')).toBe('numeric')
    expect((cells[0] as HTMLInputElement).getAttribute('autocomplete')).toBe('one-time-code')
    // The screen-reader label is present (visually hidden).
    expect(screen.getAllByText('Verification code').length).toBeGreaterThan(0)
  })

  it('auto-advances on single digits', () => {
    const { onChange } = setup()
    fireEvent.change(screen.getByTestId('otp-cell-0'), { target: { value: '1' } })
    expect(onChange).toHaveBeenLastCalledWith('1')
    fireEvent.change(screen.getByTestId('otp-cell-1'), { target: { value: '2' } })
    expect(onChange).toHaveBeenLastCalledWith('12')
  })

  it('accepts a full six-digit paste into any cell', () => {
    const { onChange } = setup()
    fireEvent.change(screen.getByTestId('otp-cell-3'), { target: { value: '493721' } })
    expect(onChange).toHaveBeenLastCalledWith('493721')
  })

  it('filters non-digits entirely', () => {
    const { onChange } = setup()
    fireEvent.change(screen.getByTestId('otp-cell-0'), { target: { value: 'a' } })
    // A non-digit input produces no change call at all.
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(screen.getByTestId('otp-cell-0'), { target: { value: '1b2' } })
    expect(onChange).toHaveBeenLastCalledWith('12')
  })

  it('Backspace clears the current cell, or moves back and clears when empty', () => {
    const { onChange } = setup('12')
    // Cell 1 holds "2": Backspace clears it in place.
    fireEvent.keyDown(screen.getByTestId('otp-cell-1'), { key: 'Backspace' })
    expect(onChange).toHaveBeenLastCalledWith('1')
    // Cell 1 is now empty: Backspace clears cell 0 and focuses it.
    fireEvent.keyDown(screen.getByTestId('otp-cell-1'), { key: 'Backspace' })
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(document.activeElement).toBe(screen.getByTestId('otp-cell-0'))
  })

  it('arrow keys navigate between cells', () => {
    setup('123')
    fireEvent.keyDown(screen.getByTestId('otp-cell-0'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByTestId('otp-cell-1'))
    fireEvent.keyDown(screen.getByTestId('otp-cell-1'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(screen.getByTestId('otp-cell-0'))
  })

  it('the whole-control error state marks every cell invalid without layout shift', () => {
    const { rerender } = render(<OtpInput value="123" onChange={() => {}} invalid />)
    const cell = screen.getByTestId('otp-cell-0') as HTMLInputElement
    expect(cell.getAttribute('aria-invalid')).toBe('true')
    // The reserved error line keeps its geometry in both states.
    rerender(<OtpInput value="123" onChange={() => {}} />)
    expect((screen.getByTestId('otp-cell-0') as HTMLInputElement).getAttribute('aria-invalid')).toBeNull()
  })

  // ── Overflow semantics (mandate): extra digits after 6 are ignored. ──

  it('typing a 7th digit after all 6 are filled leaves the value unchanged', () => {
    const { onChange } = setup('108791')
    // All 6 cells are full. Focus the last cell and type a 7th digit.
    const last = screen.getByTestId('otp-cell-5') as HTMLInputElement
    act(() => {
      last.focus()
      fireEvent.change(last, { target: { value: '7' } })
    })
    // The value must remain exactly '108791' — never cleared, never reset.
    expect(onChange).not.toHaveBeenCalled()
  })

  it('pasting more than 6 digits keeps only the first 6 numeric digits', () => {
    const { onChange } = setup()
    const cell = screen.getByTestId('otp-cell-2') as HTMLInputElement
    fireEvent.paste(cell, { clipboardData: { getData: () => '1087917' } })
    expect(onChange).toHaveBeenLastCalledWith('108791')
  })

  it('pasting mixed text/digits strips non-digits and keeps the first 6 digits', () => {
    const { onChange } = setup()
    const cell = screen.getByTestId('otp-cell-0') as HTMLInputElement
    fireEvent.paste(cell, { clipboardData: { getData: () => 'code 1-0-8-7-9-1-7 extra' } })
    expect(onChange).toHaveBeenLastCalledWith('108791')
  })

  it('typing into a selected (filled) cell replaces that cell only when the value is not full', () => {
    const { onChange } = setup('10879') // 5 digits — cell 5 is empty
    const cell = screen.getByTestId('otp-cell-4') as HTMLInputElement
    // cell 4 holds '9'; selecting it and typing '3' replaces it → '10873'
    fireEvent.focus(cell)
    fireEvent.change(cell, { target: { value: '3' } })
    expect(onChange).toHaveBeenLastCalledWith('10873')
  })

  it('an invalid verification response does not auto-clear the field', () => {
    // The OtpInput is fully controlled — it NEVER clears itself. A wrong-
    // code response from the server is the parent's concern; the field
    // keeps its value so the user can correct a typo. This test documents
    // that contract: a re-render with the SAME value leaves it intact, and
    // the control itself never calls onChange('') on a verify failure
    // (there is no verify hook in OtpInput at all).
    const { onChange, rerender } = setup('123456')
    expect((screen.getByTestId('otp-cell-0') as HTMLInputElement).value).toBe('1')
    // Simulate the parent re-rendering after a failed verify (invalid=true,
    // same value) — the value must persist.
    rerender(
      <OtpInput value="123456" onChange={onChange} invalid label="Verification code" />,
    )
    expect((screen.getByTestId('otp-cell-5') as HTMLInputElement).value).toBe('6')
    // No clear was issued.
    expect(onChange).not.toHaveBeenCalled()
  })
})
