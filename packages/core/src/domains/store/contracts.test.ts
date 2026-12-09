// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import { STORE_PATH, storeFromBody, type Store } from './contracts'

describe('store contracts', () => {
  it('exposes the canonical store endpoint identity', () => {
    expect(STORE_PATH).toBe('/api/store')
  })

  it('derives the store payload with the canonical missing-row fallback', () => {
    const store: Store = { id: 's1', name: 'Fusion Gadgets', onboarding_complete: true }
    expect(storeFromBody({ store })).toBe(store)
    expect(storeFromBody({ store: undefined as unknown as Store })).toBeNull()
  })

  it('passes the ZERO record through unchanged (the no-store contract)', () => {
    const zero = storeFromBody({ store: { id: '', onboarding_complete: false } })
    expect(zero).toEqual({ id: '', onboarding_complete: false })
  })
})
