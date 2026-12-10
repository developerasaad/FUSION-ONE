// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PickerField — the mobile UI kit's labeled option picker: a form-row
 * control that shows the current selection and opens the option list in a
 * bottom sheet (the native counterpart of the web Select — composed from
 * the kit's own ModalSheet, no external library).
 *
 * The row keeps the 44dp minimum target and the Field control's reserved
 * validation line; the sheet lists the options with the selected one
 * checked, a "Loading…" placeholder while the picker's data resolves, and
 * an explicit empty message when no option exists (never a fabricated
 * selection).
 */
import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react-native'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import { ModalSheet } from './ModalSheet'

export interface PickerFieldOption {
  value: string
  label: string
}

export interface PickerFieldProps {
  label: string
  /** The selected value ('' = nothing selected). */
  value: string
  options: readonly PickerFieldOption[]
  onSelect: (value: string) => void
  /** What the row shows while nothing is selected. */
  placeholder: string
  /** The sheet's title. */
  sheetTitle: string
  /** True while the picker's data resolves (a "Loading…" option). */
  loading?: boolean
  /** The empty-options message (a real, distinct state). */
  emptyMessage?: string
  disabled?: boolean
  /** Validation copy in the reserved line. */
  error?: string | null
  /** Quiet supporting copy in the reserved line (no error wins). */
  hint?: string | null
  required?: boolean
}

export function PickerField({
  label,
  value,
  options,
  onSelect,
  placeholder,
  sheetTitle,
  loading = false,
  emptyMessage = 'No options available.',
  disabled = false,
  error = null,
  hint = null,
  required = false,
}: PickerFieldProps) {
  const [sheetOpen, setSheetOpen] = useState(false)
  const selected = options.find((o) => o.value === value) ?? null
  const hasError = error != null && error.length > 0

  const closeSheet = () => setSheetOpen(false)
  const pick = (option: PickerFieldOption) => {
    onSelect(option.value)
    closeSheet()
  }

  return (
    <View style={styles.container}>
      <Text style={styles.label}>
        {label}
        {required ? ' *' : ''}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${selected?.label ?? placeholder}`}
        accessibilityHint="Opens the option list"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => setSheetOpen(true)}
        style={({ pressed }) => [
          styles.row,
          hasError && styles.rowError,
          disabled && styles.rowDisabled,
          pressed && !disabled && styles.rowPressed,
        ]}
      >
        <Text
          numberOfLines={1}
          style={[styles.value, !selected && styles.placeholder]}
        >
          {selected?.label ?? placeholder}
        </Text>
        <ChevronDown size={ICON_SIZE.sm} color={TEXT_SECONDARY} />
      </Pressable>
      {/* The RESERVED validation line — same contract as Field. An error
          wins the line; the quiet hint shares the slot. */}
      <View style={styles.messageRow}>
        {hasError ? (
          <Text accessibilityRole="alert" style={styles.messageError}>
            {error}
          </Text>
        ) : hint != null && hint.length > 0 ? (
          <Text style={styles.messageHint}>{hint}</Text>
        ) : null}
      </View>

      <ModalSheet visible={sheetOpen} onClose={closeSheet}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>
          {sheetTitle}
        </Text>
        {loading ? (
          <Text style={styles.sheetState}>Loading…</Text>
        ) : options.length === 0 ? (
          <Text style={styles.sheetState}>{emptyMessage}</Text>
        ) : (
          <View style={styles.sheetList}>
            {options.map((option) => (
              <Pressable
                key={option.value}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                accessibilityState={{ selected: option.value === value }}
                onPress={() => pick(option)}
                style={({ pressed }) => [
                  styles.optionRow,
                  pressed && styles.optionPressed,
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[styles.optionLabel, option.value === value && styles.optionSelected]}
                >
                  {option.label}
                </Text>
                {option.value === value ? (
                  <Check size={ICON_SIZE.sm} color={TEXT_PRIMARY} />
                ) : null}
              </Pressable>
            ))}
          </View>
        )}
      </ModalSheet>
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
  row: {
    minHeight: TOUCH_TARGET_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
  },
  rowError: {
    borderColor: DANGER,
  },
  rowDisabled: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  rowPressed: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  value: {
    flexShrink: 1,
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
  },
  placeholder: {
    color: TEXT_SECONDARY,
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
  sheetTitle: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  sheetState: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    paddingVertical: SPACE.lg,
    textAlign: 'center',
  },
  sheetList: {
    gap: SPACE.xs,
  },
  optionRow: {
    minHeight: TOUCH_TARGET_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
  },
  optionPressed: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  optionLabel: {
    flexShrink: 1,
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
  },
  optionSelected: {
    fontWeight: '600',
  },
})
