// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * analytics/format.ts — the Analytics workspace's display formatting
 * (MOBILE BINDING). The authoritative business calculations live in the Go
 * analytics API (server-side); these helpers only RENDER.
 *
 * The money convention is the mobile design language's (the ₹ symbol before
 * the core's shared formatMoney — the same convention MoneyText and every
 * register row render with); the compact axis form keeps the app's
 * established Indian scale (k / L / Cr) and the en-IN grouping the web
 * format helpers use.
 */
import { formatMoney } from '@fusion-one/core'

/** Table/KPI money: the mobile "₹…" convention over the shared formatter. */
export function money(n: number): string {
  return `₹${formatMoney(n)}`
}

/** Compact axis/label money (Indian scale: k / L / Cr). */
export function moneyCompact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1_00_00_000) return `${trim(n / 1_00_00_000)} Cr`
  if (abs >= 1_00_000) return `${trim(n / 1_00_000)} L`
  if (abs >= 1_000) return `${trim(n / 1_000)} k`
  return trim(n)
}

function trim(n: number): string {
  const rounded = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10
  return rounded.toLocaleString('en-IN', { maximumFractionDigits: 1 })
}

/** Count with en-IN grouping. */
export function count(n: number): string {
  return n.toLocaleString('en-IN')
}

/** "42 days" / "1 day" wording input (the web helper's exact copy). */
export function days(n: number): string {
  return `${n.toLocaleString('en-IN')} ${n === 1 ? 'day' : 'days'}`
}
