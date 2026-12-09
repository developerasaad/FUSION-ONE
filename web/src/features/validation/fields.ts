// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * MIGRATION SHIM (unified application milestone 2): the canonical field
 * validation / normalization / formatting implementation moved to
 * @fusion-one/core (validation/fields.ts) together with its tests. This
 * module re-exports the canonical symbols so existing web imports keep
 * working during the incremental consumer migration. Consumers are
 * rewired to import from '@fusion-one/core' directly in subsequent
 * batches, after which this shim is deleted (the mandate's staged-migration
 * model: remove superseded modules only after every consumer migrated).
 */
export {
  IMEI_LENGTH,
  GSTIN_PATTERN,
  acceptsRamRomInput,
  filterImeiInput,
  formatMoney,
  formatPhoneDisplay,
  imeiProgress,
  isValidImei,
  isValidRamRom,
  normalizeGstin,
  normalizePhoneIN,
  normalizeRamRom,
  normalizeSearchText,
  parseMoney,
  softNormalizePhone,
  validateEmail,
  validateGstin,
  validateImei,
  validatePhoneIN,
  validateRamRom,
  validateTradeInDevice,
  validateTradeInDeviceFields,
} from '@fusion-one/core'
export type { MoneyOptions, TradeInDeviceErrors, TradeInDeviceFields } from '@fusion-one/core'
