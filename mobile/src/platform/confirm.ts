// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * confirmDialog — the mobile platform's interactive confirmation.
 *
 *   native — React Native's Alert with explicit confirm/cancel buttons
 *            (the platform dialog);
 *   web    — window.confirm (the Expo web verification target renders
 *            Alert.alert as a no-op, so the browser dialog is the honest
 *            interactive confirmation there).
 *
 * The promise resolves true only when the user confirms; cancel/dismiss
 * resolves false. Every destructive or loss-risk flow (the editors'
 * unsaved-changes intercept) composes THIS function — never a bare Alert.
 */
import { Alert, Platform } from 'react-native'

export interface ConfirmDialogOptions {
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  /** The destructive presentation (the native styling hint). */
  destructive?: boolean
}

export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  const { title, message, confirmLabel, cancelLabel, destructive = false } = options
  return new Promise((resolve) => {
    if (Platform.OS === 'web') {
      // The browser dialog IS the web verification target's interactive
      // confirmation (react-native-web's Alert.alert is a no-op).
      // eslint-disable-next-line no-alert
      resolve(window.confirm(`${title}\n\n${message}`))
      return
    }
    Alert.alert(title, message, [
      { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
      { text: confirmLabel, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ])
  })
}
