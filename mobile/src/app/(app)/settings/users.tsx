// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /settings/users — the owner-only Team & access administration (the
 * pushed route reached from Settings → Users): the managed-user list and
 * the focused administration actions (provision, invite resend,
 * block/unblock, password-reset request, role change, removal). The screen
 * composition lives in features/users (UsersScreen + its sheets).
 */
import { UsersScreen } from '@/features/users/UsersScreen'

export default function UsersRoute() {
  return <UsersScreen />
}
