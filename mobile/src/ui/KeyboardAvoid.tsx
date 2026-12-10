// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * KeyboardAvoid — the UI kit's keyboard-avoidance wrapper (the ONE
 * platform-split module of the mobile application).
 *
 * Native: React Native's KeyboardAvoidingView — `padding` behavior on iOS
 * (the view shrinks above the keyboard), while Android's window soft-input
 * mode (adjustResize, set by Expo) already resizes the window, so the
 * native control stays out of the way there.
 *
 * Web (KeyboardAvoid.web.tsx): a plain View — the Expo web verification
 * target has no KeyboardAvoidingView behaviors to apply (the browser
 * owns the virtual-keyboard viewport), so the same screens compile for
 * both targets with zero branching at the call sites.
 */
import { Platform } from 'react-native'
import { KeyboardAvoidingView, type StyleProp, type ViewStyle } from 'react-native'

export interface KeyboardAvoidProps {
  children: React.ReactNode
  style?: StyleProp<ViewStyle>
}

export function KeyboardAvoid({ children, style }: KeyboardAvoidProps) {
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={style}
    >
      {children}
    </KeyboardAvoidingView>
  )
}
