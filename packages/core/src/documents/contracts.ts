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
 */

/** The backend-issued canonical document version — the authoritative client
 *  PDF-cache validator (null in a detail body when the document is not
 *  currently renderable). */
export interface DocumentVersionRef {
  version: string
}
