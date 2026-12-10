// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * OtpInput — the mobile UI kit's six-cell verification-code control: the
 * same semantics as the (auth) OTP screen's inline control (auto-advance,
 * intelligent Backspace, full-code paste distribution, the 7th-digit overflow
 * guard — a full value never clears or resets), lifted into the kit so the
 * Profile's verification flows (email replacement, the recent-verification
 * proof) reuse the ONE control instead of duplicating it.
 */
import { useRef } from 'react'
import type { ComponentRef } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'

import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_PRIMARY } from '@/theme/tokens'
import { withAlpha } from './color'

const OTP_LENGTH = 6

export interface OtpInputProps {
  value: string
  onChange: (value: string) => void
  invalid?: boolean
  disabled?: boolean
}

export function OtpInput({ value, onChange, invalid = false, disabled = false }: OtpInputProps) {
  const cellsRef = useRef<Array<ComponentRef<typeof TextInput> | null>>([])
  const digits = value.slice(0, OTP_LENGTH).split('')
  while (digits.length < OTP_LENGTH) digits.push('')
  const full = value.replace(/\D/g, '').length >= OTP_LENGTH

  const focusCell = (index: number) => {
    const clamped = Math.max(0, Math.min(OTP_LENGTH - 1, index))
    cellsRef.current[clamped]?.focus()
  }

  const handleCellChange = (index: number) => (raw: string) => {
    const cleaned = raw.replace(/\D/g, '')
    if (cleaned === '') {
      // The cell's own digit was removed (Backspace on a filled cell).
      if (digits[index] !== '') {
        const next = digits.slice()
        next[index] = ''
        onChange(next.join(''))
      }
      return
    }
    if (cleaned.length > 1) {
      // A multi-digit paste: replace the whole value, keep the first six,
      // focus the cell after the last pasted one.
      onChange(cleaned.slice(0, OTP_LENGTH))
      focusCell(Math.min(cleaned.length, OTP_LENGTH) - 1)
      return
    }
    if (full) return // the 7th typed digit on a full value is ignored
    const next = digits.slice()
    next[index] = cleaned
    onChange(next.join(''))
    if (index < OTP_LENGTH - 1) focusCell(index + 1)
  }

  const handleCellKeyPress = (index: number) => (key: string) => {
    if (key !== 'Backspace') return
    if (digits[index] !== '') return // handled by the change handler
    if (index > 0) {
      const next = digits.slice()
      next[index - 1] = ''
      onChange(next.join(''))
      focusCell(index - 1)
    }
  }

  return (
    <View style={styles.row} accessibilityLabel="Verification code">
      {digits.map((digit, index) => (
        <TextInput
          key={index}
          ref={(el) => {
            cellsRef.current[index] = el
          }}
          accessibilityLabel={`Digit ${index + 1} of ${OTP_LENGTH}`}
          value={digit}
          editable={!disabled}
          onChangeText={handleCellChange(index)}
          onKeyPress={({ nativeEvent }) => handleCellKeyPress(index)(nativeEvent.key)}
          keyboardType="number-pad"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete={index === 0 ? 'one-time-code' : 'off'}
          textContentType={index === 0 ? 'oneTimeCode' : 'none'}
          maxLength={OTP_LENGTH}
          autoFocus={index === 0}
          style={[
            styles.box,
            digit !== '' && styles.boxFilled,
            invalid && styles.boxInvalid,
            disabled && styles.boxDisabled,
          ]}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: SPACE.sm,
  },
  box: {
    // The tall code cell of the (auth) control (h-12/h-14) expressed once.
    flex: 1,
    height: 52,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    textAlign: 'center',
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  boxFilled: {
    // The filled-cell emphasis — the primary text at 40% (the same emphasis
    // the (auth) control renders), derived from the token.
    borderColor: withAlpha(TEXT_PRIMARY, 0.4),
  },
  boxInvalid: {
    borderColor: DANGER,
  },
  boxDisabled: {
    backgroundColor: SURFACE_BACKGROUND,
  },
})
