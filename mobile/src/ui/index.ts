// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The mobile UI kit barrel — the ONE import surface for the primitives of
 * the application (unified-application §35). Every screen composes these
 * controls with React Native primitives only; the design language is
 * tokens.ts + layout.ts, nothing else.
 */
export { Button, type ButtonProps, type ButtonVariant } from './Button'
export { Card, type CardProps } from './Card'
export { Field, type FieldProps } from './Field'
export { SectionHeading, type SectionHeadingProps } from './SectionHeading'
export { MoneyText, type MoneyTextProps, type MoneySize, type MoneyTone } from './MoneyText'
export { StatusBadge, type StatusBadgeProps, type BadgeTone } from './StatusBadge'
export { EmptyState, type EmptyStateProps } from './EmptyState'
export { LoadingIndicator, type LoadingIndicatorProps } from './LoadingIndicator'
export { ListRow, type ListRowProps } from './ListRow'
export { KeyboardAvoid, type KeyboardAvoidProps } from './KeyboardAvoid'
export { SegmentedTabs, type SegmentedTabItem, type SegmentedTabsProps } from './SegmentedTabs'
export { Skeleton, type SkeletonProps } from './Skeleton'
export { ModalSheet, type ModalSheetProps } from './ModalSheet'
export { PickerField, type PickerFieldOption, type PickerFieldProps } from './PickerField'
export { MoneyField, filterMoneyInput, type MoneyFieldProps } from './MoneyField'
export { ImeiField, type ImeiFieldProps } from './ImeiField'
export { RamRomField, type RamRomFieldProps } from './RamRomField'
export { DateField, isIsoDateShape, ISO_DATE_HINT, ISO_DATE_INVALID, type DateFieldProps } from './DateField'
export { OtpInput, type OtpInputProps } from './OtpInput'
export { withAlpha } from './color'
