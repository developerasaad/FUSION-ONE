// Copyright (c) 2026 developerasaad
// All rights reserved.

// Canonical document versioning — the P5 (Phase 3a) identity layer every
// document acquires: one backend-issued opaque version token per (kind,
// object, render-affecting state), derived WITHOUT rendering the PDF.
//
// The contract (precision-refactor mandate §12–§14, §21):
//   - the version is issued by the backend only; the frontend never
//     computes or reconstructs it;
//   - it changes whenever ANY render-affecting input changes — because it
//     is the digest of the EXACT canonical snapshot the renderer consumes,
//     plus the renderer revision, it cannot miss an input the render reads;
//   - the server-controlled renderer/layout revision participates, so a
//     deployment that changes layout invalidates old versions even when
//     business data has not changed;
//   - resolving the current version never renders the PDF: it is one
//     consolidated snapshot round trip + a hash.
//
// Version inputs are never exposed; the token is opaque.
package documents

import (
	"crypto/sha256"
	"encoding/base64"
)

// RendererRevision is the server-controlled document renderer/layout
// revision that participates in every canonical document version. Bump it
// whenever ANY render-affecting code or static render resource changes
// (layout, theme, builders, fonts, the PDF engine's observable output for
// documents, or the snapshot projection itself when the projection change
// alters what is rendered). Changing it automatically invalidates every
// issued version, so no pre-deployment PDF can be served as current after
// a renderer change.
const RendererRevision = "2026-11-03.1"

// DocumentVersion is the version reference carried on business-detail
// responses (the opaque validator the frontend uses for client-side PDF
// cache keying; internal inputs are never exposed).
type DocumentVersion struct {
	Version string `json:"version"`
}

// documentVersion derives the opaque version token for one document. The
// first input is always the renderer revision; the caller adds the document
// kind, object id, the canonical snapshot text, and any extra render inputs
// outside the database snapshot (the statement composition date). The same
// inputs always produce the same token (no process state, no salts) so
// tokens remain comparable across restarts, servers, and ETag validators.
func documentVersion(inputs ...string) string {
	h := sha256.New()
	for _, in := range inputs {
		// The 0x00 terminator makes each input's end unambiguous, so no two
		// different input lists can produce the same concatenated stream.
		_, _ = h.Write([]byte(in))
		_, _ = h.Write([]byte{0x00})
	}
	sum := h.Sum(nil)
	// 16 bytes → 22 unpadded base64url chars: 128 bits of token — collision
	// resistance far beyond any document population, short enough for an
	// ETag header value.
	return base64.RawURLEncoding.EncodeToString(sum[:16])
}
