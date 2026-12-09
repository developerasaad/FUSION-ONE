// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Centralized semantic cache invalidation.
 *
 * Every mutation invalidates through ONE place instead of hand-rolled
 * per-page key lists (fixes audit D17: invalidation-list drift). The helper
 * names describe the business event, and each helper owns the complete set
 * of query keys that event can affect.
 *
 * Unified application milestone 2: the key families themselves are the
 * canonical shared vocabulary defined in @fusion-one/core (query/keys.ts)
 * — this module keeps the business-event → key-set mapping and the
 * web-side QueryClient wiring.
 */
import type { QueryClient } from '@tanstack/react-query'
import {
  ACCOUNT_HISTORY_KEY,
  ACCOUNTS_PAGE_KEY,
  ALERTS_KEY,
  ANALYTICS_KEY,
  BANK_ACCOUNTS_KEY,
  CLOSING_KEY,
  EXCHANGE_PAGE_KEY,
  FINANCIAL_YEARS_KEY,
  INVENTORY_PAGE_KEY,
  INVENTORY_SEARCH_KEY,
  INVOICE_PAYMENTS_KEY,
  OUTSTANDING_KEY,
  PARTIES_KEY,
  PARTIES_LEDGER_KEY,
  PARTY_DETAIL_KEY,
  PARTY_DOCUMENTS_KEY,
  PARTY_PURCHASES_KEY,
  PARTY_SALES_KEY,
  PAYMENT_MODES_KEY,
  PAYMENTS_PAGE_KEY,
  PROFORMA_DETAIL_KEY,
  PROFORMAS_PAGE_KEY,
  PURCHASE_DETAIL_KEY,
  PURCHASE_ELIGIBLE_KEY,
  PURCHASES_PAGE_KEY,
  SALE_DETAIL_KEY,
  SALES_PAGE_KEY,
  STORE_CURRENT_KEY,
} from '@fusion-one/core'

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
  return invalidate([STORE_CURRENT_KEY])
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
    FINANCIAL_YEARS_KEY,
    STORE_CURRENT_KEY,
    ANALYTICS_KEY,
    OUTSTANDING_KEY,
    CLOSING_KEY,
    ALERTS_KEY,
    INVENTORY_PAGE_KEY,
    INVENTORY_SEARCH_KEY,
    PURCHASE_ELIGIBLE_KEY,
    PAYMENTS_PAGE_KEY,
    INVOICE_PAYMENTS_KEY,
    ACCOUNTS_PAGE_KEY,
    SALES_PAGE_KEY,
    PURCHASES_PAGE_KEY,
    EXCHANGE_PAGE_KEY,
    PARTIES_LEDGER_KEY,
  ])
}

/** Banking setup changed (accounts CRUD, payment modes). */
export function invalidateBanking(): Promise<void> {
  // Account/mode names surface in analytics payment breakdowns.
  return invalidate([BANK_ACCOUNTS_KEY, PAYMENT_MODES_KEY, ANALYTICS_KEY])
}

/** Party directory changed. */
export function invalidateParties(): Promise<void> {
  // Party names surface in analytics registers and alert messages.
  return invalidate([PARTIES_KEY, PARTY_DETAIL_KEY, ANALYTICS_KEY, ALERTS_KEY])
}

/** Inventory changed (add / edit / status changes).
 *  (fyId is accepted but no longer used for scoping — the new paginated key
 *  carries { fy-filter, status, search, cursor }; a plain prefix invalidates
 *  every variant. The param stays during the FY-architecture migration and
 *  is removed in the obsolete-architecture deletion stage.) */
export function invalidateInventory(_fyId?: string): Promise<void> {
  return invalidate([
    INVENTORY_PAGE_KEY,
    INVENTORY_SEARCH_KEY,
    ANALYTICS_KEY,
    ALERTS_KEY,
    PURCHASE_ELIGIBLE_KEY,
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
    SALES_PAGE_KEY,
    saleId ? [...SALE_DETAIL_KEY, saleId] : SALE_DETAIL_KEY,
    PARTY_SALES_KEY,
    PARTIES_LEDGER_KEY,
    PAYMENTS_PAGE_KEY,
    EXCHANGE_PAGE_KEY,
    ACCOUNTS_PAGE_KEY,
    ACCOUNT_HISTORY_KEY,
    ANALYTICS_KEY,
    ALERTS_KEY,
    OUTSTANDING_KEY,
  ])
}

/** A purchase was created / paid / cancelled. Same id rule as sales. */
export function invalidatePurchases(_fyId?: string, purchaseId?: string): Promise<void> {
  return invalidate([
    PURCHASES_PAGE_KEY,
    purchaseId ? [...PURCHASE_DETAIL_KEY, purchaseId] : PURCHASE_DETAIL_KEY,
    PARTY_PURCHASES_KEY,
    PARTIES_LEDGER_KEY,
    PAYMENTS_PAGE_KEY,
    ACCOUNTS_PAGE_KEY,
    ACCOUNT_HISTORY_KEY,
    ANALYTICS_KEY,
    ALERTS_KEY,
    OUTSTANDING_KEY,
    PURCHASE_ELIGIBLE_KEY,
  ])
}

/** A proforma was created / edited / voided / converted. Same id rule. */
export function invalidateProformas(_fyId?: string, proformaId?: string): Promise<void> {
  return invalidate([
    PROFORMAS_PAGE_KEY,
    proformaId ? [...PROFORMA_DETAIL_KEY, proformaId] : PROFORMA_DETAIL_KEY,
    ANALYTICS_KEY,
    ALERTS_KEY,
  ])
}

/**
 * INVOICE payment money movement (payments in/out against a sale or
 * purchase) — moves the money register, account balances, party dues and
 * the cross-FY outstanding set.
 */
export function invalidateAccountMoney(_fyId?: string): Promise<void> {
  return invalidate([
    ACCOUNTS_PAGE_KEY,
    ACCOUNT_HISTORY_KEY,
    ANALYTICS_KEY,
    ALERTS_KEY,
    PAYMENTS_PAGE_KEY,
    OUTSTANDING_KEY,
  ])
}

/**
 * Account FUNDS movement (add funds / transfers between accounts) — moves
 * balances and account history only: it posts no payment-register row and
 * touches no party's dues or the outstanding set (§45 split).
 */
export function invalidateAccountFunds(_fyId?: string): Promise<void> {
  return invalidate([
    ACCOUNTS_PAGE_KEY,
    ACCOUNT_HISTORY_KEY,
    ANALYTICS_KEY,
  ])
}

/** A party's documents changed (upload via trade-in, replace, archive). */
export function invalidatePartyDocuments(partyId?: string): Promise<void> {
  return invalidate([
    partyId === undefined ? PARTY_DOCUMENTS_KEY : [...PARTY_DOCUMENTS_KEY, partyId],
  ])
}
