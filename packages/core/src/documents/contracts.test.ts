// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import type { DocumentVersionRef } from './contracts'
import type { PurchaseDetail } from '../domains/purchases/contracts'
import type { SaleDetail } from '../domains/sales/contracts'

describe('document contracts', () => {
  it('carries the backend-issued canonical version string', () => {
    const ref: DocumentVersionRef = { version: '2027-04-05T10:00:00Z/r1' }
    expect(ref.version).toBe('2027-04-05T10:00:00Z/r1')
  })

  it('is the ONE document reference shared by every domain detail shape', () => {
    const ref: DocumentVersionRef = { version: 'v9' }
    const sale: Pick<SaleDetail, 'document'> = { document: ref }
    const purchase: Pick<PurchaseDetail, 'document'> = { document: ref }
    expect(sale.document?.version).toBe('v9')
    expect(purchase.document?.version).toBe('v9')
  })

  it('accepts null in the detail shapes (document not currently renderable)', () => {
    const sale: Pick<SaleDetail, 'document'> = { document: null }
    expect(sale.document).toBeNull()
  })
})
