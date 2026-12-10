// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /purchases — the supplier-bill register (a hidden pushed route of the
 * application group, reached from More → Purchases and the register rows'
 * back navigation — full-bleed surface with the shell's list content
 * insets; the shell-visibility contract in components/shell.ts). The
 * composition lives in features/purchases/PurchasesRegisterScreen; this
 * route stays the thin shell binding.
 */
import { PurchasesRegisterScreen } from '@/features/purchases/PurchasesRegisterScreen'

export default function PurchasesScreen() {
  return <PurchasesRegisterScreen />
}
