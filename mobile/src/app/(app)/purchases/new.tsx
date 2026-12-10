// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /purchases/new — the purchase editor route (the Create sheet's "Create
 * Purchase" destination, §39; the register's New Purchase action). The
 * FULL-SCREEN editor (§42): a full-bleed focused surface (no shell chrome —
 * the shell-visibility contract in components/shell.ts; the editor is a
 * pushed route, so the bottom nav is naturally hidden). The composition
 * lives in features/purchases/editor/PurchaseEditor; this route stays the
 * thin shell binding.
 */
import { PurchaseEditor } from '@/features/purchases/editor/PurchaseEditor'

export default function PurchasesNewScreen() {
  return <PurchaseEditor />
}
