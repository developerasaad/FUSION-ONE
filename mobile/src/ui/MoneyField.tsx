// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MoneyField — the mobile UI kit's money input (the counterpart of the web
 * kit's MoneyInput): a labeled numeric field that keeps impossible characters
 * OUT as the user types (digits and at most one decimal separator; the same
 * entry-time contract the core's parseMoney validates at save time).
 *
 * The save-time STRICT parse stays the core's parseMoney (the ONE contract);
 * this control only prevents entry noise. The reserved validation line shows
 * the caller's error copy.
 */
import { Field, type FieldProps } from './Field'

/** The entry-time filter: digits + at most one '.', nothing else. */
export function filterMoneyInput(raw: string): string {
  let seen = false
  let out = ''
  for (const ch of raw) {
    if (ch >= '0' && ch <= '9') out += ch
    else if (ch === '.' && !seen) {
      seen = true
      out += '.'
    }
  }
  return out
}

export type MoneyFieldProps = Omit<FieldProps, 'keyboardType' | 'error' | 'hint'> & {
  error?: string | null
  hint?: string | null
}

export function MoneyField({ error = null, hint = null, onChangeText, ...rest }: MoneyFieldProps) {
  return (
    <Field
      {...rest}
      error={error}
      hint={hint}
      keyboardType="decimal-pad"
      autoCapitalize="none"
      autoCorrect={false}
      onChangeText={(text) => onChangeText(filterMoneyInput(text))}
    />
  )
}
