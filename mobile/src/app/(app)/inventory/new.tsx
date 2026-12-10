// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /inventory/new — the inventory creation form route (the Create sheet's
 * "Add Item" navigates DIRECTLY here, §39: the creation form, not the list).
 * A full-bleed focused surface (no shell chrome — the shell-visibility
 * contract in components/shell.ts). The composition lives in
 * features/inventory/AddItemScreen; this route stays the thin shell
 * binding.
 */
import { AddItemScreen } from '@/features/inventory/AddItemScreen'

export default function InventoryNewScreen() {
  return <AddItemScreen />
}
