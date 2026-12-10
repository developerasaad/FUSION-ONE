// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /settings — the business configuration hub (the pushed route reached
 * from More → Settings): the business profile edit, the messaging
 * automation switches, the payment details (UPI ID + QR) and the owner-only
 * Users administration entry. The screen composition lives in
 * features/settings (SettingsScreen + its sheets).
 */
import { SettingsScreen } from '@/features/settings/SettingsScreen'

export default function SettingsRoute() {
  return <SettingsScreen />
}
