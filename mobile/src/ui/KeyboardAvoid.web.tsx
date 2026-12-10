// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * KeyboardAvoid — the Expo web verification-target variant of the UI kit's
 * keyboard-avoidance wrapper (see KeyboardAvoid.tsx for the native
 * behavior). The browser owns the virtual-keyboard viewport, so this is a
 * plain View — the same screen code compiles unchanged for native and web.
 */
import { View, type StyleProp, type ViewStyle } from 'react-native'

export interface KeyboardAvoidProps {
  children: React.ReactNode
  style?: StyleProp<ViewStyle>
}

export function KeyboardAvoid({ children, style }: KeyboardAvoidProps) {
  return <View style={style}>{children}</View>
}
