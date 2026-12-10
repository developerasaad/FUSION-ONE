// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /sales — the Sales tab (§37): the sales register — the bounded,
 * server-paginated invoice list with server-side search over the shared
 * core sales contract. The composition lives in
 * features/sales/SalesRegisterScreen; this route stays the thin shell
 * binding.
 */
import { SalesRegisterScreen } from '@/features/sales/SalesRegisterScreen'

export default function SalesScreen() {
  return <SalesRegisterScreen />
}
