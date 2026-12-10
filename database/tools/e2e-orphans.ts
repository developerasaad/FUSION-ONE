// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Removes the round-1 timed-out suite's orphaned fixtures (the panic
 * aborted their t.Cleanup): the proforma PI-2026-27-0002 graph and the two
 * GoSales Stock inventory rows (the documented cleanupDevices pattern).
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })

await sql.begin(async (tx) => {
  await tx`SELECT set_config('fusionone.maintenance', 'on', true)`

  // The orphaned proforma graph (items + trade-ins + the header).
  const pf = await tx`
    DELETE FROM public.proforma_invoices WHERE bill_number = 'PI-2026-27-0002'
      RETURNING id`
  for (const p of pf) {
    await tx`DELETE FROM public.proforma_invoice_items WHERE proforma_invoice_id = ${p.id}`
    await tx`DELETE FROM public.proforma_trade_ins WHERE proforma_invoice_id = ${p.id}`
  }
  console.log('orphaned proforma removed:', JSON.stringify(pf))

  // The orphaned GoSales Stock fixtures (the cleanupDevices pattern).
  const ids = await tx`
    SELECT id FROM public.inventory_items
     WHERE brand = 'GoSales' AND model = 'Stock' AND imei LIKE '99707767%'
       AND created_at > '2026-12-10T13:00:00Z'`
  const idList = ids.map((r: { id: string }) => r.id)
  if (idList.length > 0) {
    await tx`DELETE FROM public.purchase_items WHERE inventory_item_id = ANY(${idList}::uuid[])`
    const removed = await tx`
      DELETE FROM public.inventory_items WHERE id = ANY(${idList}::uuid[])
        RETURNING id, imei`
    console.log('orphaned fixtures removed:', JSON.stringify(removed))
  } else {
    console.log('no orphaned GoSales fixtures found')
  }
})
console.log('orphan cleanup committed')

const counts = await sql`
  SELECT (SELECT count(*) FROM public.sales) AS sales,
         (SELECT count(*) FROM public.purchases) AS purchases,
         (SELECT count(*) FROM public.proforma_invoices) AS proformas,
         (SELECT count(*) FROM public.parties) AS parties,
         (SELECT count(*) FROM public.inventory_items) AS items,
         (SELECT count(*) FROM public.account_transactions) AS ledger`
console.log('COUNTS:', JSON.stringify(counts))
await sql.end()
