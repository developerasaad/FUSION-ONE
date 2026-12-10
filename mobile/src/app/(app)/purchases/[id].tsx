// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /purchases/[id] — the purchase detail surface (a hidden pushed route of
 * the application group — full-bleed, own header, no shell chrome; the
 * shell-visibility contract in components/shell.ts). The composition lives
 * in features/purchases/PurchaseDetailScreen; this route stays the thin
 * shell binding.
 */
import { PurchaseDetailScreen } from '@/features/purchases/PurchaseDetailScreen'

export default function PurchaseDetailRoute() {
  return <PurchaseDetailScreen />
}
