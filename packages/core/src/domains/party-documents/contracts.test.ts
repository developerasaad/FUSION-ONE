// Copyright (c) 2026 developerasaad
// All rights reserved.

import { describe, expect, it } from 'vitest'

import { PARTY_DOCUMENTS_KEY } from '../../query/keys'
import {
  type PartyDocument,
  type PartyDocumentDisposition,
  partyDocumentArchivePath,
  partyDocumentBytesPath,
  partyDocumentFromBody,
  partyDocumentKeys,
  partyDocumentReplacePath,
  partyDocumentsFromBody,
  partyDocumentsPath,
  type PartyDocumentReplaceResponse,
  type PartyDocumentResponse,
  type PartyDocumentsResponse,
  type PartyDocumentStatus,
} from './contracts'

const ROW: PartyDocument = {
  id: 'doc-1',
  party_id: 'party-1',
  file_name: 'repair-invoice.pdf',
  mime_type: 'application/pdf',
  file_size: 2048,
  checksum_sha256: 'abc123',
  status: 'active',
  created_at: '2026-10-01T10:00:00Z',
  archived_at: null,
}

describe('party-documents contracts — endpoint identities + path builders', () => {
  it('builds the list/upload base path exactly as the source did (raw interpolation)', () => {
    expect(partyDocumentsPath('party-1')).toBe('/api/parties/party-1/documents')
    expect(partyDocumentsPath('party/1')).toBe('/api/parties/party/1/documents')
  })

  it('builds the replace path (POST multipart — new becomes active, old archives)', () => {
    expect(partyDocumentReplacePath('party-1', 'doc-1')).toBe(
      '/api/parties/party-1/documents/doc-1/replace',
    )
  })

  it('builds the archive path (POST body: {})', () => {
    expect(partyDocumentArchivePath('party-1', 'doc-1')).toBe(
      '/api/parties/party-1/documents/doc-1/archive',
    )
  })

  it('builds the encrypted byte-stream path with either disposition segment', () => {
    expect(partyDocumentBytesPath('party-1', 'doc-1', 'preview')).toBe(
      '/api/parties/party-1/documents/doc-1/preview',
    )
    expect(partyDocumentBytesPath('party-1', 'doc-1', 'download')).toBe(
      '/api/parties/party-1/documents/doc-1/download',
    )
  })

  it('keeps the disposition vocabulary to exactly the two stream dispositions', () => {
    const preview: PartyDocumentDisposition = 'preview'
    const download: PartyDocumentDisposition = 'download'
    expect([preview, download]).toEqual(['preview', 'download'])
  })
})

describe('party-documents contracts — cache identity', () => {
  it('keys the family on the canonical PARTY_DOCUMENTS_KEY root', () => {
    expect(partyDocumentKeys.all).toEqual(['party-documents'])
    expect(PARTY_DOCUMENTS_KEY).toEqual(['party-documents'])
  })

  it('scopes one list entry per party (invalidation never crosses parties)', () => {
    expect(partyDocumentKeys.list('party-1')).toEqual(['party-documents', 'party-1'])
    expect(partyDocumentKeys.list('party-2')).toEqual(['party-documents', 'party-2'])
  })
})

describe('party-documents contracts — wire types + derivations', () => {
  it('accepts the backend row with the lifecycle vocabulary', () => {
    const active: PartyDocumentStatus = 'active'
    const archived: PartyDocumentStatus = 'archived'
    expect(ROW.status).toBe(active)
    expect({ ...ROW, status: archived, archived_at: '2026-10-09T08:00:00Z' }.status).toBe('archived')
  })

  it('derives the rows from the list response body (the { documents } boundary)', () => {
    const body: PartyDocumentsResponse = { documents: [ROW] }
    expect(partyDocumentsFromBody(body)).toEqual([ROW])
  })

  it('derives the saved document from the upload/archive response body', () => {
    const body: PartyDocumentResponse = { document: ROW }
    expect(partyDocumentFromBody(body)).toBe(ROW)
  })

  it('carries the replace response with BOTH rows (new active + archived superseded)', () => {
    const superseded: PartyDocument = { ...ROW, id: 'doc-0', status: 'archived', archived_at: '2026-10-09T08:00:00Z' }
    const body: PartyDocumentReplaceResponse = { document: ROW, archived: superseded }
    expect(body.archived.status).toBe('archived')
    expect(body.document.status).toBe('active')
  })
})
