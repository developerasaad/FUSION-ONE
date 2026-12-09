// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Purchases domain types — a re-export barrel of the canonical purchases
 * wire contracts.
 *
 * MIGRATION SHIM (unified application milestone 2): the canonical purchases
 * wire types moved to @fusion-one/core (domains/purchases/contracts.ts).
 * This module re-exports them so existing `@/features/types` consumer paths
 * keep working during the staged consumer migration. Consumers are rewired
 * to import from '@fusion-one/core' directly in subsequent batches, after
 * which this shim is deleted (the mandate's staged-migration model).
 *
 * (The legacy reference-app `Purchase`/`PurchaseItem` shapes that used to
 * live here were superseded by the redesigned register/detail contracts and
 * had no remaining consumers — grep-verified — so they are not carried
 * forward.)
 */

export type {
  PurchaseDetail,
  PurchaseEligibleItem,
  PurchaseEligibleItemsResponse,
  PurchaseRow,
} from '@fusion-one/core';
