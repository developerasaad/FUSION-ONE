// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * RamRomField — the mobile UI kit's RAM/ROM input (the counterpart of the
 * web kit's RamRomInput): the entry-time acceptance rule comes from the ONE
 * shared core (acceptsRamRomInput — only values typing digits and a single
 * "/" can produce ever enter the field; substantially invalid input such
 * as "12GB/256GB" is rejected AS ENTERED, never silently rewritten). The
 * save-time validation stays the core's validateRamRom / isValidRamRom.
 */
import { acceptsRamRomInput } from '@fusion-one/core'

import { Field, type FieldProps } from './Field'

export type RamRomFieldProps = Omit<FieldProps, 'keyboardType' | 'autoCapitalize' | 'autoCorrect'> & {
  hint?: string | null
}

export function RamRomField({ onChangeText, ...rest }: RamRomFieldProps) {
  return (
    <Field
      {...rest}
      keyboardType="default"
      autoCapitalize="none"
      autoCorrect={false}
      onChangeText={(text) => {
        // The ONE acceptance rule: the change is either produced by allowed
        // typing or it is dropped as entered — never rewritten.
        if (acceptsRamRomInput(text)) onChangeText(text)
      }}
    />
  )
}
