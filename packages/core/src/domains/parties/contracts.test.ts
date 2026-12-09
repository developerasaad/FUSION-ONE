// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import {
  PARTIES_LEDGER_PAGE_SIZE,
  PARTIES_LEDGER_PATH,
  PARTIES_PAGE_SIZE,
  PARTIES_PATH,
  PARTIES_SEARCH_PATH,
  PARTY_OPTIONS_PAGE_SIZE,
  PARTY_PAGE_SIZE,
  partiesListPath,
  partiesLedgerPath,
  partiesSearchPath,
  partyDetailPath,
  partyFromBody,
  partyPurchasesPath,
  partySalesPath,
  toLedgerTotals,
  toParty,
  toPartyOption,
  toPartyPurchaseRow,
  toPartySaleRow,
  type PartiesDirectoryPage,
  type PartiesLedgerPage,
  type Party,
  type PartyApiRow,
  type PartyDetailResponse,
  type PartyInput,
  type PartyLedgerApiRow,
  type PartySaleRow,
  type PartySearchApiRow,
  type PartySaveResponse,
  type PartySearchResponse,
} from './contracts'

/** The canonical directory row (the Go API's party shape). */
const directoryRow: PartyApiRow = {
  id: 'party-1',
  name: 'Aditya Singh',
  number: '919876543210',
  address: null,
  created_at: '2026-05-01T00:00:00Z',
}

/** The server's party rows (POST/PUT return them as {party} — the web test
 *  suite partyFormModal.test.tsx fixtures). */
const savedRow: PartyApiRow = {
  id: 'party-9',
  name: 'Acme Corp',
  number: '919876543210',
  address: null,
  created_at: '2026-05-01T00:00:00Z',
}

describe('parties contracts — endpoint identities', () => {
  it('exposes the canonical directory/detail/ledger/search endpoint identities', () => {
    expect(PARTIES_PATH).toBe('/api/parties')
    expect(PARTIES_LEDGER_PATH).toBe('/api/parties/ledger')
    expect(PARTIES_SEARCH_PATH).toBe('/api/parties/search')
    expect(partyDetailPath('party-1')).toBe('/api/parties/party-1')
  })

  it('encodes the detail path segment exactly like the inline construction', () => {
    expect(partyDetailPath('party 9')).toBe('/api/parties/party%209')
    expect(partyDetailPath('a/b&c')).toBe('/api/parties/a%2Fb%26c')
  })

  it('keeps the canonical directory/ledger/options/invoice page sizes', () => {
    expect(PARTIES_PAGE_SIZE).toBe(25)
    expect(PARTIES_LEDGER_PAGE_SIZE).toBe(25)
    expect(PARTY_OPTIONS_PAGE_SIZE).toBe(20)
    expect(PARTY_PAGE_SIZE).toBe(10)
  })
})

describe('parties contracts — the directory request URL (request-URL equivalence)', () => {
  it('produces exactly the URL the inline construction produced (NO fy — a party is global)', () => {
    // The exact URLSearchParams sequence of the previous inline code:
    // search, cursor (each only when truthy), then the page limit.
    expect(partiesListPath('', '')).toBe('/api/parties?limit=25')
    expect(partiesListPath('aditya', '')).toBe('/api/parties?search=aditya&limit=25')
    expect(partiesListPath('', 'cursor-9')).toBe('/api/parties?cursor=cursor-9&limit=25')
    expect(partiesListPath('aditya singh', 'cursor-1')).toBe(
      '/api/parties?search=aditya+singh&cursor=cursor-1&limit=25',
    )
  })

  it('encodes search text exactly like URLSearchParams (application/x-www-form-urlencoded)', () => {
    expect(partiesListPath('a b&c=d', '')).toBe('/api/parties?search=a+b%26c%3Dd&limit=25')
  })
})

describe('parties contracts — the ledger request URL (request-URL equivalence)', () => {
  it('produces exactly the URLs the web ledger tests pinned', () => {
    // partiesLedger.test.tsx pins these exact request URLs.
    expect(partiesLedgerPath('fy-1', '')).toBe('/api/parties/ledger?fy=fy-1&limit=25')
    expect(partiesLedgerPath(null, '')).toBe('/api/parties/ledger?limit=25')
    expect(partiesLedgerPath('fy-2', 'cursor-4')).toBe(
      '/api/parties/ledger?fy=fy-2&cursor=cursor-4&limit=25',
    )
  })
})

describe('parties contracts — the combobox search request URL (request-URL equivalence)', () => {
  it('always carries q (the empty query is browse mode), then the options page size and offset', () => {
    expect(partiesSearchPath('', 0)).toBe('/api/parties/search?q=&limit=20&offset=0')
    expect(partiesSearchPath('priya', 0)).toBe('/api/parties/search?q=priya&limit=20&offset=0')
    expect(partiesSearchPath('priya verma', 2)).toBe(
      '/api/parties/search?q=priya+verma&limit=20&offset=40',
    )
  })

  it('encodes the query exactly like URLSearchParams', () => {
    expect(partiesSearchPath('a b&c=d', 1)).toBe('/api/parties/search?q=a+b%26c%3Dd&limit=20&offset=20')
  })
})

describe('parties contracts — the party invoice-history request URLs (request-URL equivalence)', () => {
  it('reuses the canonical sales/purchases registers with the party_id filter in the pinned order', () => {
    // partiesLedger.test.tsx pins these exact request URLs: fy, party_id
    // (always present), cursor, limit.
    expect(partySalesPath('party-9', 'fy-1', '')).toBe('/api/sales?fy=fy-1&party_id=party-9&limit=10')
    expect(partyPurchasesPath('party-9', 'fy-1', '')).toBe(
      '/api/purchases?fy=fy-1&party_id=party-9&limit=10',
    )
    expect(partySalesPath('party-9', null, 'cursor-2')).toBe(
      '/api/sales?party_id=party-9&cursor=cursor-2&limit=10',
    )
    expect(partyPurchasesPath('party-9', null, 'cursor-2')).toBe(
      '/api/purchases?party_id=party-9&cursor=cursor-2&limit=10',
    )
  })
})

describe('parties contracts — response and body types', () => {
  it('accepts the GLOBAL directory page (the shared envelope minus the fy echo)', () => {
    const page: PartiesDirectoryPage = {
      items: [directoryRow],
      page: { next_cursor: 'cursor-1', has_more: true },
    }
    expect(page.items[0].name).toBe('Aditya Singh')
    expect('fy' in page).toBe(false)
  })

  it('accepts the FY-scoped ledger page (the shared envelope with the fy echo)', () => {
    const page: PartiesLedgerPage = {
      items: [
        { party_id: 'party-1', sales_total: 12000, sales_due: 2500, purchases_total: 8000, purchases_due: 0 },
      ],
      page: { next_cursor: null, has_more: false },
      fy: { id: 'fy-1', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open', readOnly: false },
    }
    expect(page.fy.id).toBe('fy-1')
  })

  it('accepts the detail envelope (null party) and the save envelope (present party)', () => {
    const missing: PartyDetailResponse = { party: null }
    const found: PartyDetailResponse = { party: directoryRow }
    const saved: PartySaveResponse = { party: savedRow }
    expect(missing.party).toBeNull()
    expect(found.party?.name).toBe('Aditya Singh')
    expect(saved.party.id).toBe('party-9')
  })

  it('accepts the ranked search response (rows plus the exact total count)', () => {
    const body: PartySearchResponse = {
      rows: [{ id: 'party-1', name: 'Aditya Singh', number: '919876543210', address: null, rank: 0 }],
      total_count: 1,
    }
    expect(body.total_count).toBe(1)
    expect(body.rows[0].rank).toBe(0)
  })

  it('accepts the ONE party save body (create and edit share the field set)', () => {
    const body: PartyInput = {
      name: 'New Party',
      number: '919876543211',
      address: null,
    }
    expect(body).toEqual({ name: 'New Party', number: '919876543211', address: null })
  })
})

describe('parties contracts — the pure derivations', () => {
  it('maps an API row to the app Party shape (nulls become undefined optionals)', () => {
    const party: Party = toParty(directoryRow)
    expect(party).toEqual({ id: 'party-1', name: 'Aditya Singh', number: '919876543210', address: undefined })
    expect('gstin' in party).toBe(false)
  })

  it('derives the party payload from the detail body (missing row settles to null)', () => {
    expect(partyFromBody({ party: directoryRow })).toBe(directoryRow)
    expect(partyFromBody({ party: null })).toBeNull()
  })

  it('maps one ledger row to the legacy fold value shape', () => {
    // The partiesLedger.test.tsx fixture row.
    const row: PartyLedgerApiRow = {
      party_id: 'party-2',
      sales_total: 0,
      sales_due: 0,
      purchases_total: 3000,
      purchases_due: 400,
    }
    expect(toLedgerTotals(row)).toEqual({
      partyId: 'party-2',
      salesTotal: 0,
      salesDue: 0,
      purchasesTotal: 3000,
      purchasesDue: 400,
    })
  })

  it('projects a row to the combobox option shape (search rows and detail rows alike)', () => {
    expect(toPartyOption(directoryRow)).toEqual({ id: 'party-1', name: 'Aditya Singh', number: '919876543210' })
    const searchRow: PartySearchApiRow = { id: 'party-1', name: 'Aditya Singh', number: null, address: null, rank: 3 }
    expect(toPartyOption(searchRow)).toEqual({ id: 'party-1', name: 'Aditya Singh', number: null })
  })

  it('projects the raw party-scoped rows to the narrow tab-list shapes', () => {
    const saleRow: PartySaleRow = toPartySaleRow({
      id: 's2',
      bill_number: 'SAL-3',
      date: '2026-06-01',
      final_total: 200,
      due: 0,
      status: 'active',
    })
    expect(saleRow).toEqual({ id: 's2', bill_number: 'SAL-3', date: '2026-06-01', final_total: 200, due: 0, status: 'active' })
    const purchaseRow = toPartyPurchaseRow({
      id: 'p1',
      bill_number: 'PUR-1',
      date: '2026-07-01',
      total: 500,
      due: 50,
      status: 'cancelled',
    })
    expect(purchaseRow.status).toBe('cancelled')
    expect(purchaseRow.total).toBe(500)
  })
})
