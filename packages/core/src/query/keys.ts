// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — the canonical query-identity vocabulary (request-intent
 * key families) shared by every application target.
 *
 * These readonly key prefixes are the product's cache-identity contract:
 * TanStack Query caches in each running application are keyed by these
 * families (request intent, not backend-resolved metadata), and the
 * semantic invalidation map (web/src/features/invalidate.ts today) matches
 * these exact prefixes after mutations. Every application target uses the
 * SAME families so cache identity, invalidation and request-scoping
 * behavior is identical across devices.
 *
 * RULES OF USE:
 *   - List/register keys are the FAMILY prefix (e.g. ['sales-page']); the
 *     concrete query keys append their request scope
 *     (e.g. [...SALES_PAGE_KEY, { fy, search, status, cursor }]).
 *   - Detail keys are the family prefix + the record id
 *     (e.g. [...SALE_DETAIL_KEY, saleId]).
 *   - Never hand-write a string literal that matches one of these families
 *     — import the constant, so the spelling is canonical and grep-able.
 */
export const STORE_KEY = ['store'] as const
export const STORE_CURRENT_KEY = ['store', 'current'] as const
export const FINANCIAL_YEARS_KEY = ['financial-years'] as const
export const ANALYTICS_KEY = ['analytics'] as const
export const OUTSTANDING_KEY = ['outstanding'] as const
export const CLOSING_KEY = ['closing'] as const
export const ALERTS_KEY = ['alerts'] as const
export const INVENTORY_PAGE_KEY = ['inventory-page'] as const
export const INVENTORY_SEARCH_KEY = ['inventory-search'] as const
export const PURCHASE_ELIGIBLE_KEY = ['purchase-eligible'] as const
export const PAYMENTS_PAGE_KEY = ['payments-page'] as const
export const INVOICE_PAYMENTS_KEY = ['invoice-payments'] as const
export const PAYMENT_CONTEXT_KEY = ['payment-context'] as const
export const ACCOUNTS_PAGE_KEY = ['accounts-page'] as const
export const ACCOUNT_HISTORY_KEY = ['account-history'] as const
export const SALES_PAGE_KEY = ['sales-page'] as const
export const SALE_DETAIL_KEY = ['sale-detail'] as const
export const PURCHASES_PAGE_KEY = ['purchases-page'] as const
export const PURCHASE_DETAIL_KEY = ['purchase-detail'] as const
export const EXCHANGE_PAGE_KEY = ['exchange-page'] as const
export const PARTIES_KEY = ['parties'] as const
export const PARTY_DETAIL_KEY = ['party-detail'] as const
export const PARTY_SALES_KEY = ['party-sales'] as const
export const PARTY_PURCHASES_KEY = ['party-purchases'] as const
export const PARTIES_LEDGER_KEY = ['parties-ledger'] as const
export const PARTY_DOCUMENTS_KEY = ['party-documents'] as const
export const PROFORMAS_PAGE_KEY = ['proformas-page'] as const
export const PROFORMA_DETAIL_KEY = ['proforma-detail'] as const
export const BANK_ACCOUNTS_KEY = ['bank-accounts'] as const
export const PAYMENT_MODES_KEY = ['payment-modes'] as const
export const USERS_KEY = ['users'] as const
