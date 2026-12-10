// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /accounts/[id] — one account's transaction ledger (a hidden pushed route
 * of the application group, reached from an account card's History action;
 * full-bleed surface — the shell-visibility contract in components/shell.ts).
 * The composition lives in features/accounts/AccountHistoryScreen; this
 * route stays the thin shell binding (the account's id + display name ride
 * the route params).
 */
import { AccountHistoryScreen } from '@/features/accounts/AccountHistoryScreen'

export default function AccountHistoryRoute() {
  return <AccountHistoryScreen />
}
