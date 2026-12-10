// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Centralized semantic cache invalidation (MOBILE PLATFORM BINDING) — the
 * mobile mirror of the web target's features/invalidate.ts: every mutation
 * invalidates through ONE place instead of hand-rolled per-screen key lists.
 *
 * The key families themselves are the canonical shared vocabulary defined
 * in @fusion-one/core (query/keys.ts); this module keeps the identical
 * business-event → key-set mapping, bound to the mobile target's
 * QueryClient (passed explicitly — the mobile application has exactly one
 * QueryClient, exposed by the root provider).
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
  PURCHASES_PAGE_KEY,
  PURCHASE_DETAIL_KEY,
  PURCHASE_ELIGIBLE_KEY,
  SALES_PAGE_KEY,
  SALE_DETAIL_KEY,
  STORE_CURRENT_KEY,
} from '@fusion-one/core'

type Keys = ReadonlyArray<readonly unknown[]>

async function invalidate(qc: QueryClient, keys: Keys): Promise<void> {
  await Promise.all(keys.map((key) => qc.invalidateQueries({ queryKey: key as unknown[] })))
}

/** Store row changed (settings save, onboarding, active FY pointer) — the
 *  exact web map (web invalidateStore). */
export function invalidateStore(qc: QueryClient): Promise<void> {
  return invalidate(qc, [STORE_CURRENT_KEY])
}

/** Inventory changed (add / edit / status changes). */
export function invalidateInventory(qc: QueryClient): Promise<void> {
  return invalidate(qc, [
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
 * the whole detail family otherwise refetches for every cached sale).
 */
export function invalidateSales(qc: QueryClient, saleId?: string): Promise<void> {
  return invalidate(qc, [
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

/** Party directory changed (a party created from a picker, an edit). */
export function invalidateParties(qc: QueryClient): Promise<void> {
  return invalidate(qc, [PARTIES_KEY, PARTY_DETAIL_KEY, ANALYTICS_KEY, ALERTS_KEY])
}

/**
 * A quotation was created / edited / voided / converted. When the affected
 * quotation's id is known, ONLY that quotation's detail cache is
 * invalidated (§45 — the whole detail family otherwise refetches for every
 * cached quotation); omit it for events that can affect any quotation (e.g.
 * an FY transition). The exact web map.
 */
export function invalidateProformas(qc: QueryClient, proformaId?: string): Promise<void> {
  return invalidate(qc, [
    PROFORMAS_PAGE_KEY,
    proformaId ? [...PROFORMA_DETAIL_KEY, proformaId] : PROFORMA_DETAIL_KEY,
    ANALYTICS_KEY,
    ALERTS_KEY,
  ])
}

/** Banking setup changed (accounts CRUD, payment modes). */
export function invalidateBanking(qc: QueryClient): Promise<void> {
  // Account/mode names surface in analytics payment breakdowns.
  return invalidate(qc, [BANK_ACCOUNTS_KEY, PAYMENT_MODES_KEY, ANALYTICS_KEY])
}

/**
 * Account FUNDS movement (add funds / transfers between accounts) — moves
 * balances and account history only: it posts no payment-register row and
 * touches no party's dues or the outstanding set (§45 split). The exact
 * web map.
 */
export function invalidateAccountFunds(qc: QueryClient): Promise<void> {
  return invalidate(qc, [ACCOUNTS_PAGE_KEY, ACCOUNT_HISTORY_KEY, ANALYTICS_KEY])
}

/**
 * INVOICE payment money movement (payments received against a sale) —
 * moves the money register, account balances, party dues, the cross-FY
 * outstanding set, and — the one mobile addition over the web map — the
 * invoice's payment-history list (the mobile detail screen renders the
 * history on-screen, so it must refresh with the money).
 */
export function invalidateAccountMoney(qc: QueryClient): Promise<void> {
  return invalidate(qc, [
    ACCOUNTS_PAGE_KEY,
    ACCOUNT_HISTORY_KEY,
    ANALYTICS_KEY,
    ALERTS_KEY,
    PAYMENTS_PAGE_KEY,
    INVOICE_PAYMENTS_KEY,
    OUTSTANDING_KEY,
  ])
}

/**
 * A purchase was created / paid / cancelled. When the affected purchase's id
 * is known, ONLY that bill's detail cache is invalidated (§45 — the whole
 * detail family otherwise refetches for every cached bill); omit it for
 * events that can affect any purchase (e.g. an FY transition). The exact
 * web map, plus the mobile detail screen's payment-history family — the
 * mobile purchase detail renders the history on-screen, so it refreshes
 * with the money (the sale-side map folds that through
 * invalidateAccountMoney there).
 */
export function invalidatePurchases(qc: QueryClient, purchaseId?: string): Promise<void> {
  return invalidate(qc, [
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
    INVOICE_PAYMENTS_KEY,
  ])
}

/**
 * A party's documents changed (upload via the party form's initial-document
 * shortcut, replace, archive). Scoped to exactly one party's document list
 * when the id is known — the same scoping rule as the web map.
 */
export function invalidatePartyDocuments(qc: QueryClient, partyId?: string): Promise<void> {
  return invalidate(qc, [
    partyId === undefined
      ? PARTY_DOCUMENTS_KEY
      : ([...PARTY_DOCUMENTS_KEY, partyId] as const),
  ])
}

/**
 * Financial-year rows changed (create / open / close) — the exact web map:
 * a lifecycle transition affects the complete financial surface. The
 * store pointer, the FY list, analytics (the fold + outstanding + the
 * closing family), alerts, current stock, payments, accounts, the document
 * lists and purchase eligibility all refresh together.
 */
export function invalidateFinancialYears(qc: QueryClient): Promise<void> {
  return invalidate(qc, [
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
