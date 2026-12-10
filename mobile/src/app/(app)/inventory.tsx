// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /inventory — the Inventory tab (§37): the canonical device register —
 * browse/search/status-filter over the shared core inventory contract.
 * The composition lives in features/inventory/InventoryRegisterScreen;
 * this route stays the thin shell binding.
 */
import { InventoryRegisterScreen } from '@/features/inventory/InventoryRegisterScreen'

export default function InventoryScreen() {
  return <InventoryRegisterScreen />
}
