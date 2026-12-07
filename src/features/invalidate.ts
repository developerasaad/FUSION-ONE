// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Centralized semantic cache invalidation.
 *
 * Every mutation invalidates through ONE place instead of hand-rolled
 per-page key lists (fixes audit D17: invalidation-list drift). The helper
 names describe the business event, and each helper owns the complete set
 of query keys that event can affect.
 */
import type { QueryClient } from '@tanstack/react-query'

let client: QueryClient | null = null

/** Called once by QueryProvider — the app has exactly one QueryClient. */
export function setQueryClient(c: QueryClient): void {
  client = c
}

/**
 * The app's ONE QueryClient, for non-React call sites that need the SAME
 * query cache the components use (e.g. the invoice PDF pipeline's data
 * resolution). Throws if read before QueryProvider mounted.
 */
export function getQueryClient(): QueryClient {
  if (!client) throw new Error('QueryClient not initialized (QueryProvider missing?)')
  return client
}

function qc(): QueryClient {
  return getQueryClient()
}

type Keys = ReadonlyArray<readonly unknown[]>

async function invalidate(keys: Keys): Promise<void> {
  await Promise.all(keys.map((key) => qc().invalidateQueries({ queryKey: key as unknown[] })))
}

/** Store row changed (settings save, onboarding, active FY pointer). */
export function invalidateStore(): Promise<void> {
  return invalidate([['store', 'current']])
}

/**
 * Clear ALL cached queries — called on sign-out. Every query in this app is
 * user-scoped (store, FYs, parties, sales, WhatsApp settings, …); without
 * this, the next user to sign in within the staleTime window (60s) would be
 * served the PREVIOUS user's cached store/FY (and could create documents
 * under the wrong financial year).
 */
export function clearQueryCache(): void {
  if (client) client.clear()
}

/** Financial-year rows changed (create / open / close). */
export function invalidateFinancialYears(): Promise<void> {
  // A lifecycle transition affects the complete financial surface: the
  // store pointer, the FY list, analytics (fold + outstanding + closings),
  // alerts, current stock, payments, accounts, document lists and
  // purchase eligibility.
  return invalidate([
    ['financial-years'],
    ['store', 'current'],
    ['analytics'],
    ['outstanding'],
    ['closing'],
    ['alerts'],
    ['inventory-page'],
    ['inventory-search'],
    ['purchase-eligible'],
    ['payments-page'],
    ['invoice-payments'],
    ['accounts-page'],
    ['sales-page'],
    ['purchases-page'],
    ['exchange-page'],
    ['parties-ledger'],
  ])
}

/** Banking setup changed (accounts CRUD, payment modes). */
export function invalidateBanking(): Promise<void> {
  // Account/mode names surface in analytics payment breakdowns.
  return invalidate([['bank-accounts'], ['payment-modes'], ['analytics']])
}

/** Party directory changed. */
export function invalidateParties(): Promise<void> {
  // Party names surface in analytics registers and alert messages.
  return invalidate([['parties'], ['party-detail'], ['analytics'], ['alerts']])
}

/** Inventory changed (add / edit / status changes).
 *  (fyId is accepted but no longer used for scoping — the new paginated key
 *  carries { fy-filter, status, search, cursor }; a plain prefix invalidates
 *  every variant. The param stays during the FY-architecture migration and
 *  is removed in the obsolete-architecture deletion stage.) */
export function invalidateInventory(_fyId?: string): Promise<void> {
  return invalidate([
    ['inventory-page'],
    ['inventory-search'],
    ['analytics'],
    ['alerts'],
    ['purchase-eligible'],
  ])
}

/**
 * A sale was created / edited / cancelled / deleted. When the affected
 * sale's id is known, ONLY that sale's detail cache is invalidated (§45 —
 * the whole detail family otherwise refetches for every cached sale);
 * omit it for events that can affect any sale (e.g. an FY transition).
 */
export function invalidateSales(_fyId?: string, saleId?: string): Promise<void> {
  return invalidate([
    ['sales-page'],
    saleId ? ['sale-detail', saleId] : ['sale-detail'],
    ['party-sales'],
    ['parties-ledger'],
    ['payments-page'],
    ['exchange-page'],
    ['accounts-page'],
    ['account-history'],
    ['analytics'],
    ['alerts'],
    ['outstanding'],
  ])
}

/** A purchase was created / paid / cancelled. Same id rule as sales. */
export function invalidatePurchases(_fyId?: string, purchaseId?: string): Promise<void> {
  return invalidate([
    ['purchases-page'],
    purchaseId ? ['purchase-detail', purchaseId] : ['purchase-detail'],
    ['party-purchases'],
    ['parties-ledger'],
    ['payments-page'],
    ['accounts-page'],
    ['account-history'],
    ['analytics'],
    ['alerts'],
    ['outstanding'],
    ['purchase-eligible'],
  ])
}

/** A proforma was created / edited / voided / converted. Same id rule. */
export function invalidateProformas(_fyId?: string, proformaId?: string): Promise<void> {
  return invalidate([
    ['proformas-page'],
    proformaId ? ['proforma-detail', proformaId] : ['proforma-detail'],
    ['analytics'],
    ['alerts'],
  ])
}

/**
 * INVOICE payment money movement (payments in/out against a sale or
 * purchase) — moves the money register, account balances, party dues and
 * the cross-FY outstanding set.
 */
export function invalidateAccountMoney(_fyId?: string): Promise<void> {
  return invalidate([
    ['accounts-page'],
    ['account-history'],
    ['analytics'],
    ['alerts'],
    ['payments-page'],
    ['outstanding'],
  ])
}

/**
 * Account FUNDS movement (add funds / transfers between accounts) — moves
 * balances and account history only: it posts no payment-register row and
 * touches no party's dues or the outstanding set (§45 split).
 */
export function invalidateAccountFunds(_fyId?: string): Promise<void> {
  return invalidate([
    ['accounts-page'],
    ['account-history'],
    ['analytics'],
  ])
}

/** A party's documents changed (upload via trade-in, replace, archive). */
export function invalidatePartyDocuments(partyId?: string): Promise<void> {
  return invalidate([
    ['party-documents', partyId].filter((k) => k !== undefined),
  ])
}
