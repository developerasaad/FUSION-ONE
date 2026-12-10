// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /sales/[id] — the sale detail surface (a hidden pushed route of the Sales
 * tab — full-bleed, own header, no shell chrome; the shell-visibility
 * contract in components/shell.ts). The composition lives in
 * features/sales/SaleDetailScreen; this route stays the thin shell binding.
 */
import { SaleDetailScreen } from '@/features/sales/SaleDetailScreen'

export default function SaleDetailRoute() {
  return <SaleDetailScreen />
}
