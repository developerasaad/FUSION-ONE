// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * §80 E2E cleanup: removes this session's verification records through the
 * DOCUMENTED maintenance path (set_config('fusionone.maintenance') on the
 * admin connection — the same escape the Go integration tests use) and
 * restores the deterministic TEST baseline: the seeded Samsung device back
 * to in_stock, the E2E virtual-acquisition item, trade-in, sale graph,
 * ledger rows, payments and the E2E party removed.
 */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })

const SALE = '96e8734b-1a42-4631-86fd-58b36df6e7b1'
const SAMSUNG_IMEI = '356789010123480'
const VIVO_IMEI = '560123456789012'

await sql.begin(async (tx) => {
  await tx`SELECT set_config('fusionone.maintenance', 'on', true)`

  // The E2E sale graph, captured before deletion.
  const devices = await tx`
    SELECT inventory_item_id AS id FROM public.sale_items WHERE sale_id = ${SALE}
    UNION
    SELECT inventory_item_id AS id FROM public.trade_ins WHERE sale_id = ${SALE}`
  console.log('sale-linked devices:', JSON.stringify(devices.map((d: { id: string }) => d.id)))

  // Delete the sale graph (FK order: items/trade-ins/payments/ledger → sale).
  await tx`DELETE FROM public.sale_items WHERE sale_id = ${SALE}`
  await tx`DELETE FROM public.trade_ins WHERE sale_id = ${SALE}`
  await tx`DELETE FROM public.payments_in WHERE sale_id = ${SALE}`
  await tx`DELETE FROM public.account_transactions WHERE reference_type = 'sale' AND reference_id = ${SALE}`
  await tx`DELETE FROM public.sales WHERE id = ${SALE}`
  console.log('sale graph removed')

  // The devices: the SEEDED Samsung returns to in_stock; the E2E Vivo
  // virtual acquisition is removed entirely — INCLUDING its hidden
  // acquisition purchase (the virtual-acquisition semantics create a
  // hidden purchase bill at the credit value; the Go test helpers clean
  // those bills first — same pattern here).
  const hiddenBills = await tx`
    SELECT DISTINCT purchase_id AS id FROM public.purchase_items
     WHERE inventory_item_id IN (
       SELECT id FROM public.inventory_items WHERE imei = ${VIVO_IMEI})`
  for (const bill of hiddenBills) {
    await tx`DELETE FROM public.purchase_items WHERE purchase_id = ${bill.id}`
    await tx`DELETE FROM public.payments_out WHERE purchase_id = ${bill.id}`
    await tx`DELETE FROM public.account_transactions WHERE reference_type = 'purchase' AND reference_id = ${bill.id}`
    await tx`DELETE FROM public.purchases WHERE id = ${bill.id}`
  }
  console.log('hidden acquisition bills removed:', JSON.stringify(hiddenBills))

  const restored = await tx`
    UPDATE public.inventory_items SET status = 'in_stock'
     WHERE imei = ${SAMSUNG_IMEI} RETURNING id, brand, model, status`
  console.log('seeded device restored:', JSON.stringify(restored))
  const removed = await tx`
    DELETE FROM public.inventory_items WHERE imei = ${VIVO_IMEI}
      RETURNING id, brand, model`
  console.log('E2E virtual acquisition removed:', JSON.stringify(removed))

  // The E2E party.
  const party = await tx`
    DELETE FROM public.parties WHERE name = 'E2E Party Dec10' RETURNING id, name`
  console.log('E2E party removed:', JSON.stringify(party))
})
console.log('cleanup transaction committed')

// The authoritative invariants, re-verified read-only afterwards.
const inv = await sql`
  SELECT ba.name,
         COALESCE(SUM(CASE at.type WHEN 'credit' THEN at.amount ELSE -at.amount END), 0)::numeric(14,2) AS balance,
         COUNT(at.id) AS rows
  FROM public.bank_accounts ba
  LEFT JOIN public.account_transactions at ON at.bank_account_id = ba.id
  GROUP BY ba.name ORDER BY ba.name`
console.log('INVARIANTS:', JSON.stringify(inv))
const total = await sql`SELECT count(*)::int n FROM public.account_transactions`
console.log('TOTAL ledger rows:', total[0].n)
const fy = await sql`
  SELECT (SELECT count(*) FROM public.sales) AS sales,
         (SELECT count(*) FROM public.purchases) AS purchases,
         (SELECT count(*) FROM public.proforma_invoices) AS proformas,
         (SELECT count(*) FROM public.parties) AS parties,
         (SELECT count(*) FROM public.inventory_items) AS items`
console.log('COUNTS:', JSON.stringify(fy))
await sql.end()
