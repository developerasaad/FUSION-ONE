// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Common / shared primitive types used across multiple features.
 * These mirror the Go API's row shapes (which map the database rows).
 *
 * Unified application milestone 2: `FinancialYear`, `FinancialYearStatus`
 * and `Store` moved to @fusion-one/core (domains/financial-year/contracts.ts
 * and domains/store/contracts.ts). They are re-exported here so existing
 * consumer import paths stay stable during the staged consumer migration;
 * the canonical definitions live in the core.
 */

// Canonical shared-core types (re-exported for path stability):
export type { FinancialYear, FinancialYearStatus } from '@fusion-one/core'
export type { Store } from '@fusion-one/core'

/**
 * The three-state financial-year lifecycle (migration 0021) is defined in
 * @fusion-one/core (domains/financial-year/contracts.ts) — see there for
 * the authoritative 'upcoming' | 'open' | 'closed' vocabulary.
 */

export interface BankAccount {
  id: string;
  name: string;
  is_cash: boolean;
  balance?: number;
}

export interface PaymentMode {
  id: string;
  name: string;
}

export interface Party {
  id: string;
  name: string;
  number?: string;
  address?: string;
  gstin?: string;
  balance?: number;
}
