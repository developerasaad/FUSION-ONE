// Copyright (c) 2026 developerasaad
// All rights reserved.

/** §80 exchange-scenario SQL verifier: the sale + trade-in + virtual acquisition. */
import postgres from 'postgres'
import { readFileSync } from 'node:fs'

const env: Record<string, string> = {}
for (const line of readFileSync(new URL('../tools/.env', import.meta.url), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) env[m[1]] = m[2]
}
const sql = postgres(env.TEST_SUPABASE_DB_URL, { max: 1, prepare: false })

const sale = await sql`SELECT id, bill_number, total, discount, trade_in_credit, final_total, paid, due, status
  FROM public.sales WHERE bill_number = 'SAL-2026-27-0004'`
console.log('SALE:', JSON.stringify(sale))

if (sale.length > 0) {
  const tradeIns = await sql`SELECT credit_value, mrp, inventory_item_id
    FROM public.trade_ins WHERE sale_id = ${sale[0].id}`
  console.log('TRADE-IN ROWS:', JSON.stringify(tradeIns))

  for (const ti of tradeIns) {
    const virtualItem = await sql`SELECT brand, model, imei, ram_rom, color, status, source, purchase_price
      FROM public.inventory_items WHERE id = ${ti.inventory_item_id}`
    console.log('VIRTUAL ACQUISITION ITEM:', JSON.stringify(virtualItem))
  }

  const ledger = await sql`SELECT type, amount FROM public.account_transactions
    WHERE reference_type = 'sale' AND reference_id = ${sale[0].id}`
  console.log('SALE LEDGER ROWS:', JSON.stringify(ledger))

  const item = await sql`SELECT si.sold_price, i.brand, i.model FROM public.sale_items si
    JOIN public.inventory_items i ON i.id = si.inventory_item_id WHERE si.sale_id = ${sale[0].id}`
  console.log('SALE ITEMS:', JSON.stringify(item))
}
await sql.end()
