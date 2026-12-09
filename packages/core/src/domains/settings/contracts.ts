// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — settings domain contracts (shared core).
 *
 * The canonical wire surface of the store-administration actions — the
 * owner-ONLY configuration the Settings page (and the Accounts page's
 * manage dialogs) persist:
 *
 *   - the business-profile UPDATE (PUT /api/store — the store domain's
 *     read identity; this module owns the update body: the profile
 *     columns plus the immutable branding-asset keys);
 *   - the store-asset upload (POST /api/store/assets — multipart with
 *     the asset kind; the backend returns the immutable object KEY plus
 *     the resolved public URL — the patch persists the KEY);
 *   - the messaging-automation preference surface (the five
 *     automatic-sending switches' field catalogue — the switch bodies
 *     MessageSettings/MessageSettingsPatch and the endpoint identity
 *     live in the messaging domain module and are never re-declared
 *     here);
 *   - the payment-details QR upload (POST
 *     /api/message/payment-details/qr — the one multipart endpoint of
 *     the messaging payment-details family; batch 5b documented its
 *     identity as moving with THIS module, the settings dialog being
 *     its only consumer) with its acceptance vocabulary (PNG/JPEG, at
 *     most 2 MB — the client-side mirror of the backend's upload
 *     validation);
 *   - the banking-setup CRUD (bank-account create/rename, payment-mode
 *     create/remove) — the owner's account-administration actions from
 *     the Accounts page's manage dialogs; the accounts domain owns the
 *     READ and transactional surfaces (pickers, balances, history,
 *     funds movements), this module owns the owner's SETUP mutations
 *     riding the same base identities.
 *
 * The multipart REQUEST mechanics (FormData/File) are TYPES ONLY here:
 * they stay in each application target's transport adapter. Every
 * endpoint identity is spelled once; no application target re-declares
 * a path literal.
 *
 * The wire surface moved here from the inline declarations in
 * web/src/features/settings/{BusinessProfileEditDialog,
 * PaymentDetailsManageDialog,AutomationManageDialog}.tsx and
 * web/src/pages/accounts/AccountsPage.tsx (unified application
 * milestone 2, batch 5c — the final shared-core batch); those modules
 * keep only the forms, dialogs, mutations and toasts.
 */

import { BANK_ACCOUNTS_PATH, PAYMENT_MODES_PATH } from '../accounts/contracts'
import type { MessageSettings, PaymentDetails } from '../messaging/contracts'

// ── Business profile update (PUT /api/store) ────────────────────────────────

/**
 * The PUT /api/store request body — the owner's business-profile update
 * (PUT rides STORE_PATH, the store domain's canonical identity). Empty
 * optional columns settle to null; `phone` is the soft-normalized
 * display form (never null); the branding keys are present ONLY when a
 * new asset was uploaded in the same save — an absent key keeps the
 * store's existing branding.
 */
export interface StoreUpdateBody {
  name: string
  address: string | null
  phone: string
  email: string | null
  website: string | null
  gstin: string | null
  /** The immutable store-asset object key (set only on a logo upload). */
  logo_key?: string
  /** The immutable store-asset object key (set only on a signature upload). */
  signature_key?: string
}

// ── Store-asset upload (POST /api/store/assets) ─────────────────────────────

/** POST (multipart with a `kind` field) — the store-asset upload endpoint. */
export const STORE_ASSETS_PATH = '/api/store/assets'

/** The two store branding assets (logo + signature images). */
export type StoreAssetKind = 'logo' | 'signature'

/**
 * The POST /api/store/assets response body: the immutable object KEY the
 * profile patch persists plus the resolved public URL the browser
 * renders (the server re-derives the URL from the key on read).
 */
export interface StoreAssetUploadResponse {
  key: string
  url: string
}

// ── Messaging automation preferences (the five switches) ────────────────────

/** One of the five automatic-sending switches of MessageSettings. */
export type AutomationSwitchKey = keyof MessageSettings

/**
 * The five automatic-sending switches' field catalogue (key + row
 * label) — the declarative definition the settings surfaces render
 * their switch rows from, in display order. The preference bodies
 * (single-key partial patches of MessageSettings) are MessageSettingsPatch
 * in the messaging domain module; this catalogue carries only the
 * identity + presentation metadata of the five fields.
 */
export const AUTO_SEND_FIELDS: ReadonlyArray<{ key: AutomationSwitchKey; label: string }> = [
  { key: 'autoSendSale', label: 'Sales Invoice' },
  { key: 'autoSendPurchase', label: 'Purchase Bill' },
  { key: 'autoSendProforma', label: 'Quotation / Proforma' },
  { key: 'autoSendReceiptIn', label: 'Payment Receipt (In)' },
  { key: 'autoSendReceiptOut', label: 'Payment Receipt (Out)' },
]

// ── Payment-details QR upload (POST /api/message/payment-details/qr) ────────

/**
 * POST (OWNER, multipart file) — the payment-QR replacement upload: the
 * one multipart endpoint of the messaging payment-details family (the
 * rest is JSON on /api/message/payment-details itself). Its only
 * consumer is the settings QR dialog; the identity lives here with the
 * settings surface that owns it. The upload → verify → atomic asset
 * switch (with superseded-object cleanup) is server-side.
 */
export const PAYMENT_DETAILS_QR_UPLOAD_PATH = '/api/message/payment-details/qr'

/**
 * The POST /api/message/payment-details/qr response body — the updated
 * ONE UPI payment destination (the same `{ paymentDetails }` shape the
 * payment-details read returns).
 */
export interface PaymentDetailsQrUploadResponse {
  paymentDetails: PaymentDetails
}

/** The QR image upload ceiling — 2 MB (the backend re-validates). */
export const PAYMENT_QR_MAX_BYTES = 2 * 1024 * 1024

/** The accepted QR image MIME types, in check order (PNG, JPEG). */
export const PAYMENT_QR_ACCEPTED_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg']

/**
 * The QR upload's acceptance rule for a candidate file's MIME type —
 * the ONE canonical client-side gate, so every application target
 * enforces exactly the same accepted image set.
 */
export function isAcceptedPaymentQrMime(mimeType: string): boolean {
  return PAYMENT_QR_ACCEPTED_MIME_TYPES.includes(mimeType)
}

// ── Banking setup CRUD (bank accounts / payment modes) ──────────────────────

/**
 * The POST /api/bank-accounts request body — the owner's account-create
 * action (the server provisions the account as non-cash; cash accounts
 * come only from the store setup). The create rides the accounts
 * domain's canonical BANK_ACCOUNTS_PATH identity.
 */
export interface BankAccountCreateBody {
  name: string
}

/** The PUT /api/bank-accounts/{id} request body — the account rename. */
export interface BankAccountUpdateBody {
  name: string
}

/**
 * The POST /api/payment-modes request body — a new payment mode bound
 * to its bank account. The create rides the accounts domain's canonical
 * PAYMENT_MODES_PATH identity.
 */
export interface PaymentModeCreateBody {
  bank_account_id: string
  name: string
}

/**
 * Build the account-rename path — PUT (owner), riding the accounts
 * domain's canonical base identity. The account id is interpolated
 * exactly as the source built it.
 */
export function bankAccountUpdatePath(bankAccountId: string): string {
  return `${BANK_ACCOUNTS_PATH}/${bankAccountId}`
}

/**
 * Build the payment-mode-remove path — DELETE (204 No Content on
 * success), riding the accounts domain's canonical base identity. The
 * mode id is interpolated exactly as the source built it.
 */
export function paymentModeDeletePath(paymentModeId: string): string {
  return `${PAYMENT_MODES_PATH}/${paymentModeId}`
}
