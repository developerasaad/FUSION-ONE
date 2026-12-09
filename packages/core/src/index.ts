// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * @fusion-one/core — the canonical shared application core.
 *
 * Platform-neutral capabilities shared by every FUSION ONE application
 * target (the web workspace today; the Expo application joins in milestone
 * 3). The core NEVER depends on: the browser DOM, `window`/`document`,
 * IndexedDB, React, React Native, Expo, Tauri, React Router or Expo Router.
 * Platform bindings live in each application target.
 *
 * Every export here is the ONE canonical implementation; application
 * targets import from this package and never re-declare the same contract.
 */
export * from './api/base-url'
export * from './api/http'
export * from './query/keys'
export * from './query/pagination'
export * from './validation/fields'
export * from './auth/session'
export * from './documents/contracts'
export * from './domains/accounts/contracts'
export * from './domains/analytics/contracts'
export * from './domains/dashboard/contracts'
export * from './domains/dashboard/section-states'
export * from './domains/exchange/contracts'
export * from './domains/financial-year/contracts'
export * from './domains/inventory/contracts'
export * from './domains/messaging/contracts'
export * from './domains/parties/contracts'
export * from './domains/party-documents/contracts'
export * from './domains/payments/contracts'
export * from './domains/proformas/contracts'
export * from './domains/purchases/contracts'
export * from './domains/reports/contracts'
export * from './domains/sales/contracts'
export * from './domains/settings/contracts'
export * from './domains/store/contracts'
export * from './domains/users/contracts'
