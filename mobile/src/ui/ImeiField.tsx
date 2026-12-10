// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ImeiField — the mobile UI kit's IMEI input (the counterpart of the web
 * kit's ImeiInput): the entry-time contract comes from the ONE shared core
 * (filterImeiInput — digits only, capped at 15) so impossible characters
 * never enter the field, and the subtle completion feedback (imeiProgress:
 * "13 / 15 digits") renders in the reserved hint line. The save-time
 * validation stays the core's validateImei / isValidImei.
 */
import { filterImeiInput, imeiProgress } from '@fusion-one/core'

import { Field, type FieldProps } from './Field'

export type ImeiFieldProps = Omit<FieldProps, 'keyboardType' | 'autoCapitalize' | 'autoCorrect' | 'hint'> & {
  hint?: string | null
}

export function ImeiField({ hint = null, onChangeText, ...rest }: ImeiFieldProps) {
  return (
    <Field
      {...rest}
      // The caller's explicit hint (e.g. a duplicate-IMEI outcome) wins the
      // line; otherwise the core's completion feedback fills it quietly.
      hint={hint ?? imeiProgress(rest.value)}
      keyboardType="number-pad"
      autoCapitalize="none"
      autoCorrect={false}
      // The ONE entry-time contract: filterImeiInput (digits only, cap 15).
      onChangeText={(text) => onChangeText(filterImeiInput(text))}
    />
  )
}
