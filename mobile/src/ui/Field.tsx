// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Field — the mobile UI kit's labeled text input with a validation message.
 *
 * The app-wide interaction model of the web target, expressed with React
 * Native primitives: a small semibold label above a bordered TextInput and
 * a RESERVED validation line beneath it (the error appears in place —
 * surfaces never shift when validation state changes). Keyboard types are
 * part of the contract (email-address / default / number-pad / phone-pad)
 * so every business screen gets the right virtual keyboard. Every control
 * carries an accessibility label; the error line is announced (role alert).
 */
import { useState } from 'react'
import type { ComponentRef, RefObject } from 'react'
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type ReturnKeyTypeOptions,
  type TextInputProps,
} from 'react-native'

import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'

/** The TextInput instance type of this RN version (its ref target). */
type RNTextInput = ComponentRef<typeof TextInput>

export interface FieldProps {
  label: string
  value: string
  onChangeText: (text: string) => void
  /** Marks the label with the required-field marker (§ the web Field). */
  required?: boolean
  /** Validation copy; null/undefined = the quiet state. */
  error?: string | null
  /** Quiet supporting copy in the reserved message line (no error wins). */
  hint?: string | null
  keyboardType?: KeyboardTypeOptions
  secureTextEntry?: boolean
  placeholder?: string
  /** Native autofill contract (email / password / one-time-code …). */
  autoComplete?: TextInputProps['autoComplete']
  textContentType?: TextInputProps['textContentType']
  autoCapitalize?: TextInputProps['autoCapitalize']
  autoCorrect?: boolean
  returnKeyType?: ReturnKeyTypeOptions
  onSubmitEditing?: () => void
  /** The blur validation hook (the untouched → quiet, blurred → validate
 *  interaction model). */
  onBlur?: () => void
  /** Focuses the input on mount (the first field of a form). */
  autoFocus?: boolean
  editable?: boolean
  /** An external ref (focus control from the parent screen). */
  inputRef?: RefObject<RNTextInput | null>
  /** Overrides the derived accessibility label. */
  accessibilityLabel?: string
  accessibilityHint?: string
}

export function Field({
  label,
  value,
  onChangeText,
  required = false,
  error = null,
  hint = null,
  keyboardType = 'default',
  secureTextEntry = false,
  placeholder,
  autoComplete,
  textContentType,
  autoCapitalize = 'sentences',
  autoCorrect = true,
  returnKeyType,
  onSubmitEditing,
  onBlur,
  autoFocus = false,
  editable = true,
  inputRef,
  accessibilityLabel,
  accessibilityHint,
}: FieldProps) {
  const [focused, setFocused] = useState(false)
  const hasError = error != null && error.length > 0

  return (
    <View style={styles.container}>
      <Text style={styles.label}>
        {label}
        {required ? <Text style={styles.required}> *</Text> : null}
      </Text>
      <TextInput
        ref={inputRef}
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        accessible
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        secureTextEntry={secureTextEntry}
        placeholder={placeholder}
        placeholderTextColor={TEXT_SECONDARY}
        autoComplete={autoComplete}
        textContentType={textContentType}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        autoFocus={autoFocus}
        editable={editable}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          onBlur?.()
        }}
        style={[
          styles.input,
          focused && styles.inputFocused,
          hasError && styles.inputError,
          !editable && styles.inputDisabled,
        ]}
      />
      {/* The RESERVED validation line — present at a stable height so the
          form never re-layouts when validation state changes. An error
          wins the line; the quiet hint shares the same slot. */}
      <View style={styles.messageRow}>
        {hasError ? (
          <Text accessibilityRole="alert" style={styles.messageError}>
            {error}
          </Text>
        ) : hint != null && hint.length > 0 ? (
          <Text style={styles.messageHint}>{hint}</Text>
        ) : null}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    alignSelf: 'stretch',
  },
  label: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    marginBottom: SPACE.xs,
  },
  required: {
    color: DANGER,
  },
  input: {
    minHeight: TOUCH_TARGET_MIN,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
  },
  inputFocused: {
    borderColor: INDIGO,
  },
  inputError: {
    borderColor: DANGER,
  },
  inputDisabled: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  messageRow: {
    minHeight: FONT.caption + SPACE.sm,
    justifyContent: 'center',
  },
  messageError: {
    fontSize: FONT.caption,
    color: DANGER,
    marginTop: SPACE.xs,
  },
  messageHint: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    marginTop: SPACE.xs,
  },
})
