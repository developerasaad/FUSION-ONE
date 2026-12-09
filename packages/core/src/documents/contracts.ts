// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE — the shared document contracts (shared core).
 *
 * The backend-issued canonical document version: the Go documents pipeline
 * stamps every rendered artifact (invoice, receipt, statement) with a
 * version string, echoed in the detail bodies (`document.version`) and in
 * the download headers (X-Document-Version). The version is the client
 * PDF-cache validator: the cache stores a rendered artifact under its
 * version and revalidates conditionally (If-None-Match), so a re-rendered
 * document (edit, branding change, closing snapshot) is fetched exactly
 * once. Null in a detail body means the document is not currently
 * renderable — callers must not offer download/share actions for it.
 *
 * The type moved here from the per-domain re-declarations in
 * web/src/features/{sales,purchases,proformas}/api.ts (unified application
 * milestone 2): it is ONE backend contract shared by every domain, so every
 * application target imports it from here and never re-declares it.
 *
 * The RENDERED-ARTIFACT endpoint family joined here in batch 5c (the final
 * shared-core batch): the Go documents endpoint
 * `GET /api/documents/{sale|purchase|proforma}/{id}` serves the rendered
 * invoice/bill/quotation PDF (ETag = the canonical version, revalidated
 * conditionally through If-None-Match → 304). Its identity moved here from
 * the inline path template in web/src/features/invoice/download.ts — the
 * acquisition ladder itself (memory cache, in-flight dedupe, IndexedDB,
 * network + ETag revalidation) is platform machinery and stays in each
 * application target.
 */

/** GET — the documents API root (the rendered-artifact family). */
export const DOCUMENTS_PATH = '/api/documents'

/**
 * The rendered-artifact kind vocabulary — the three business documents
 * the documents endpoint renders, carried as the path segment of
 * `GET /api/documents/{kind}/{id}`.
 */
export type DocumentArtifactKind = 'sale' | 'purchase' | 'proforma'

/**
 * Build one rendered document artifact's request URL — the ETag-bearing
 * PDF read the client artifact cache revalidates conditionally. The id
 * is URL-encoded exactly as the source's document URL built it.
 */
export function documentArtifactPath(kind: DocumentArtifactKind, id: string): string {
  return `${DOCUMENTS_PATH}/${kind}/${encodeURIComponent(id)}`
}

/** The backend-issued canonical document version — the authoritative client
 *  PDF-cache validator (null in a detail body when the document is not
 *  currently renderable). */
export interface DocumentVersionRef {
  version: string
}
