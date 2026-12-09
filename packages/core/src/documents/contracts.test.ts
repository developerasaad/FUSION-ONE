// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  DOCUMENTS_PATH,
  type DocumentArtifactKind,
  documentArtifactPath,
  type DocumentVersionRef,
} from './contracts'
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

describe('document contracts — the rendered-artifact endpoint family', () => {
  it('keeps the /api/documents root identity', () => {
    expect(DOCUMENTS_PATH).toBe('/api/documents')
  })

  it('carries exactly the three rendered-artifact kinds as the path segment vocabulary', () => {
    const kinds: DocumentArtifactKind[] = ['sale', 'purchase', 'proforma']
    expect(kinds).toEqual(['sale', 'purchase', 'proforma'])
  })

  it('builds the artifact URLs byte-identically to the source document URL (id encoded)', () => {
    expect(documentArtifactPath('sale', 'sale-1')).toBe('/api/documents/sale/sale-1')
    expect(documentArtifactPath('purchase', 'p-1')).toBe('/api/documents/purchase/p-1')
    expect(documentArtifactPath('proforma', 'q-1')).toBe('/api/documents/proforma/q-1')
    // The id is URL-encoded exactly as the source built it.
    expect(documentArtifactPath('sale', 'needs encoding/1')).toBe(
      `/api/documents/sale/${encodeURIComponent('needs encoding/1')}`,
    )
  })
})
