// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import { BANK_ACCOUNTS_PATH, PAYMENT_MODES_PATH } from '../accounts/contracts'
import type { MessageSettings } from '../messaging/contracts'
import {
  AUTO_SEND_FIELDS,
  type AutomationSwitchKey,
  type BankAccountCreateBody,
  type BankAccountUpdateBody,
  PAYMENT_DETAILS_QR_UPLOAD_PATH,
  PAYMENT_QR_ACCEPTED_MIME_TYPES,
  PAYMENT_QR_MAX_BYTES,
  type PaymentDetailsQrUploadResponse,
  type PaymentModeCreateBody,
  STORE_ASSETS_PATH,
  type StoreAssetKind,
  type StoreAssetUploadResponse,
  type StoreUpdateBody,
  bankAccountUpdatePath,
  isAcceptedPaymentQrMime,
  paymentModeDeletePath,
} from './contracts'

describe('settings contracts — the business-profile update body', () => {
  it('carries the profile columns with the exact null/optional settlement of the source save', () => {
    const body: StoreUpdateBody = {
      name: 'Mobile World',
      address: '12 MG Road',
      phone: '+919876543210',
      email: 'hello@example.com',
      website: 'www.example.com',
      gstin: null,
    }
    expect(body.name).toBe('Mobile World')
    expect(body.gstin).toBeNull()
    expect(body.logo_key).toBeUndefined()
    expect(body.signature_key).toBeUndefined()
  })

  it('adds the branding keys ONLY when a new asset was uploaded in the same save', () => {
    const withBranding: StoreUpdateBody = {
      name: 'Mobile World',
      address: null,
      phone: '+919876543210',
      email: null,
      website: null,
      gstin: null,
      logo_key: 'store-assets/logo-1.png',
      signature_key: 'store-assets/signature-1.png',
    }
    expect(withBranding.logo_key).toBe('store-assets/logo-1.png')
    expect(withBranding.signature_key).toBe('store-assets/signature-1.png')
  })
})

describe('settings contracts — the store-asset upload identity', () => {
  it('keeps the /api/store/assets identity', () => {
    expect(STORE_ASSETS_PATH).toBe('/api/store/assets')
  })

  it('carries exactly the two branding-asset kinds', () => {
    const kinds: StoreAssetKind[] = ['logo', 'signature']
    expect(kinds).toEqual(['logo', 'signature'])
  })

  it('answers the immutable object key plus the resolved public URL', () => {
    const asset: StoreAssetUploadResponse = { key: 'store-assets/logo-1.png', url: 'https://r2.example/logo-1.png' }
    expect(asset.key).toBe('store-assets/logo-1.png')
    expect(asset.url).toBe('https://r2.example/logo-1.png')
  })
})

describe('settings contracts — the messaging-automation preference surface', () => {
  it('catalogues exactly the five automatic-sending switches of MessageSettings, in display order', () => {
    expect(AUTO_SEND_FIELDS).toEqual([
      { key: 'autoSendSale', label: 'Sales Invoice' },
      { key: 'autoSendPurchase', label: 'Purchase Bill' },
      { key: 'autoSendProforma', label: 'Quotation / Proforma' },
      { key: 'autoSendReceiptIn', label: 'Payment Receipt (In)' },
      { key: 'autoSendReceiptOut', label: 'Payment Receipt (Out)' },
    ])
  })

  it('keys every catalogue entry into the MessageSettings wire shape (no invented switch, none missing)', () => {
    const settings: MessageSettings = {
      autoSendSale: false,
      autoSendPurchase: false,
      autoSendProforma: false,
      autoSendReceiptIn: false,
      autoSendReceiptOut: false,
    }
    for (const field of AUTO_SEND_FIELDS) {
      const key: AutomationSwitchKey = field.key
      expect(typeof settings[key]).toBe('boolean')
    }
    expect(new Set(AUTO_SEND_FIELDS.map((f) => f.key))).toEqual(
      new Set(Object.keys(settings) as AutomationSwitchKey[]),
    )
  })
})

describe('settings contracts — the payment-details QR upload', () => {
  it('keeps the QR upload identity on the messaging payment-details family', () => {
    expect(PAYMENT_DETAILS_QR_UPLOAD_PATH).toBe('/api/message/payment-details/qr')
  })

  it('answers the updated payment destination in the { paymentDetails } envelope', () => {
    const body: PaymentDetailsQrUploadResponse = {
      paymentDetails: {
        enabled: true,
        upiId: 'fusiongadget@upi',
        qrConfigured: true,
        qrPreviewUrl: 'https://signed.example/qr.png',
        updatedAt: '2026-10-09T08:00:00Z',
      },
    }
    expect(body.paymentDetails.upiId).toBe('fusiongadget@upi')
    expect(body.paymentDetails.qrConfigured).toBe(true)
  })

  it('keeps the 2 MB ceiling and the PNG/JPEG acceptance set of the source gate', () => {
    expect(PAYMENT_QR_MAX_BYTES).toBe(2 * 1024 * 1024)
    expect(PAYMENT_QR_ACCEPTED_MIME_TYPES).toEqual(['image/png', 'image/jpeg'])
  })

  it('accepts exactly the PNG/JPEG image types (the client-side mirror of the backend gate)', () => {
    expect(isAcceptedPaymentQrMime('image/png')).toBe(true)
    expect(isAcceptedPaymentQrMime('image/jpeg')).toBe(true)
    expect(isAcceptedPaymentQrMime('image/webp')).toBe(false)
    expect(isAcceptedPaymentQrMime('application/pdf')).toBe(false)
    expect(isAcceptedPaymentQrMime('')).toBe(false)
  })
})

describe('settings contracts — the banking-setup CRUD identities + bodies', () => {
  it('builds the account-rename path on the accounts domain base identity (raw interpolation)', () => {
    expect(BANK_ACCOUNTS_PATH).toBe('/api/bank-accounts')
    expect(bankAccountUpdatePath('acct-1')).toBe('/api/bank-accounts/acct-1')
  })

  it('builds the payment-mode-remove path on the accounts domain base identity (raw interpolation)', () => {
    expect(PAYMENT_MODES_PATH).toBe('/api/payment-modes')
    expect(paymentModeDeletePath('mode-1')).toBe('/api/payment-modes/mode-1')
  })

  it('carries the create/rename bodies with the exact source field sets', () => {
    const accountCreate: BankAccountCreateBody = { name: 'HDFC Current' }
    const accountUpdate: BankAccountUpdateBody = { name: 'HDFC Current 2' }
    const modeCreate: PaymentModeCreateBody = { bank_account_id: 'acct-1', name: 'UPI' }
    expect(accountCreate).toEqual({ name: 'HDFC Current' })
    expect(accountUpdate).toEqual({ name: 'HDFC Current 2' })
    expect(modeCreate).toEqual({ bank_account_id: 'acct-1', name: 'UPI' })
  })
})
