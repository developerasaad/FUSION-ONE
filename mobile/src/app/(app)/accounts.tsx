// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /accounts — the accounts workspace overview (a hidden pushed route of the
 * application group, reached from More → Accounts — full-bleed surface with
 * the shell's list content insets; the shell-visibility contract in
 * components/shell.ts). The composition lives in
 * features/accounts/AccountsScreen; this route stays the thin shell binding.
 */
import { AccountsScreen } from '@/features/accounts/AccountsScreen'

export default function AccountsScreenRoute() {
  return <AccountsScreen />
}
