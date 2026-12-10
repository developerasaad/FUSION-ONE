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
 *
 * alertDialog — the informational sibling (one OK acknowledgment, no
 * choice): the platform's notice dialog for outcomes that must surface
 * clearly AFTER a flow has already committed (e.g. a party created while
 * its optional document upload failed — the party exists and stays
 * usable, so the notice must not block or rewind the flow).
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

export interface AlertDialogOptions {
  title: string
  message: string
  /** The single acknowledgment button's label. */
  dismissLabel?: string
}

/** The informational notice dialog (one acknowledgment, no choice). */
export function alertDialog(options: AlertDialogOptions): void {
  const { title, message, dismissLabel = 'OK' } = options
  if (Platform.OS === 'web') {
    // react-native-web's Alert.alert is a no-op — the browser dialog is the
    // honest notice surface on the Expo web verification target (the same
    // surface confirmDialog uses there).
    window.alert(`${title}\n\n${message}`)
    return
  }
  Alert.alert(title, message, [{ text: dismissLabel }])
}
