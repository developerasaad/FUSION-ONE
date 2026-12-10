// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /sales/new — the Create Sale editor route (the Create sheet's "Create
 * Sale" destination, §39; the register's New Sale action). The FULL-SCREEN
 * editor (§42): a full-bleed focused surface (no shell chrome — the
 * shell-visibility contract in components/shell.ts; the editor is a pushed
 * route, so the bottom nav is naturally hidden). The composition lives in
 * features/sales/editor/SaleEditor; this route stays the thin shell
 * binding.
 */
import { SaleEditor } from '@/features/sales/editor/SaleEditor'

export default function SalesNewScreen() {
  return <SaleEditor />
}
