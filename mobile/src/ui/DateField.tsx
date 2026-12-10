// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * DateField — the mobile UI kit's business-date input. No date-picker
 * dependency ships with the project, so this is the honest native control:
 * a labeled numeric field for the backend's YYYY-MM-DD wire format, with
 * entry-time filtering (digits and hyphens only) and a client-side FORMAT
 * check (presence + shape). The DATE-RANGE policy is NOT reconstructed
 * here — the backend validates the submitted date against the resolved
 * open year authoritatively and its friendly message surfaces on submit.
 */
import { Field, type FieldProps } from './Field'

/** The entry-time filter: digits and at most two hyphens (YYYY-MM-DD). */
function filterDateInput(raw: string): string {
  let hyphens = 0
  let out = ''
  for (const ch of raw) {
    if (ch >= '0' && ch <= '9') out += ch
    else if (ch === '-' && hyphens < 2) {
      hyphens += 1
      out += '-'
    }
  }
  return out
}

/** True when the value has the wire shape the backend parses (YYYY-MM-DD). */
export function isIsoDateShape(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

export const ISO_DATE_HINT = 'Format: YYYY-MM-DD'
export const ISO_DATE_INVALID = 'Enter the date as YYYY-MM-DD.'

export type DateFieldProps = Omit<FieldProps, 'keyboardType' | 'autoCapitalize' | 'autoCorrect' | 'hint'> & {
  hint?: string | null
}

export function DateField({ hint = ISO_DATE_HINT, onChangeText, ...rest }: DateFieldProps) {
  return (
    <Field
      {...rest}
      hint={hint}
      keyboardType="numbers-and-punctuation"
      autoCapitalize="none"
      autoCorrect={false}
      onChangeText={(text) => onChangeText(filterDateInput(text))}
    />
  )
}
