// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Common / shared primitive types used across multiple features.
 * These mirror the Go API's row shapes (which map the database rows).
 */

/**
 * The three-state financial-year lifecycle (migration 0021):
 *  - 'upcoming': created in advance; not usable for ordinary transactions.
 *  - 'open': the single year authorized for ordinary transactions.
 *  - 'closed': finalized; read-only history (snapshot-backed).
 */
export type FinancialYearStatus = 'upcoming' | 'open' | 'closed'

export interface FinancialYear {
  id: string;
  start_date: string;
  end_date: string;
  status: FinancialYearStatus;
  /** Set when the year was closed (NULL for years closed before 0021). */
  closed_at?: string | null;
  /** The user who closed the year (NULL for legacy/synthesized closes). */
  closed_by?: string | null;
}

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

export interface Store {
  id?: string;
  name?: string;
  address?: string;
  phone?: string;
  email?: string;
  website?: string;
  gstin?: string;
  logo_url?: string;
  signature_url?: string;
  active_financial_year_id?: string;
  /** Store-level onboarding state (read by the access gate). */
  onboarding_complete?: boolean;
}

export interface Party {
  id: string;
  name: string;
  number?: string;
  address?: string;
  gstin?: string;
  balance?: number;
}
