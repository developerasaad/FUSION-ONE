// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /profile — the personal account + security hub (the pushed route reached
 * from More → Profile): the identity rows, the email replacement with the
 * recent-verification proof, the password change, the signed-in devices
 * manager and sign out. The screen composition lives in
 * features/profile (ProfileScreen + its sheets).
 */
import { ProfileScreen } from '@/features/profile/ProfileScreen'

export default function ProfileRoute() {
  return <ProfileScreen />
}
