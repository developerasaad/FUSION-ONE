// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /parties/[id] — the party detail surface (a hidden pushed route of the
 * application group — full-bleed, own header, no shell chrome; the
 * shell-visibility contract in components/shell.ts): the party profile, the
 * FY ledger summary, the transaction-history tabs and the document surface.
 * The composition lives in features/parties/PartyDetailScreen; this route
 * stays the thin shell binding.
 */
import { PartyDetailScreen } from '@/features/parties/PartyDetailScreen'

export default function PartyDetailRoute() {
  return <PartyDetailScreen />
}
