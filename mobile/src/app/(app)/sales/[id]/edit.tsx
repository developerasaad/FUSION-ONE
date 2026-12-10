// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /sales/[id]/edit — the Edit Sale editor route (the invoice detail's Edit
 * action, §39; the web target's /sales/:id/edit mirror). The FULL-SCREEN
 * editor discipline (§42): full-bleed, no shell chrome (the pushed-route
 * contract in components/shell.ts). The composition lives in
 * features/sales/editor/SaleEditScreen; this route stays the thin shell
 * binding.
 */
import { useLocalSearchParams } from 'expo-router'

import { SaleEditScreen } from '@/features/sales/editor/SaleEditScreen'

export default function SaleEditRoute() {
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''
  return <SaleEditScreen saleId={id} />
}
