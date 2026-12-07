// Copyright (c) 2026 developerasaad
// All rights reserved.

// HTTP entity-tag helpers for the document endpoints — the P7 (Phase 3c)
// conditional-request contract (mandate §20): the canonical document version
// doubles as a STRONG ETag validator (same version → byte-identical PDF,
// proven by the cache/single-flight tests), so a client that already holds
// a version-validated artifact can revalidate with If-None-Match and receive
// 304 Not Modified with zero rendering and zero PDF bytes.
//
// The current version is ALWAYS resolved fresh from the database snapshot
// before any match decision — a matching validator never short-circuits
// authorization, and a 304 is only ever issued for the CURRENT state.
package documents

import (
	"net/http"
	"strings"
)

// etagValue formats the canonical document version as an ETag header value
// (a strong validator in DQUOTEs; the base64url token needs no escaping).
func etagValue(version string) string {
	return `"` + version + `"`
}

// ifNoneMatchMatches implements RFC 9110 If-None-Match semantics for GET:
// the header may be "*", a single entity-tag, or a comma-separated list;
// opaque-tag comparison ignores the weakness prefix (W/) because a GET
// revalidation uses weak comparison. Returns true when the client's
// validator matches the CURRENT version (the caller resolves it fresh —
// never from the request alone).
func ifNoneMatchMatches(header, version string) bool {
	header = strings.TrimSpace(header)
	if header == "" {
		return false
	}
	if header == "*" {
		return true
	}
	want := etagValue(version)
	for _, tag := range strings.Split(header, ",") {
		tag = strings.TrimSpace(tag)
		// Weak comparison: strip the weakness prefix for GET.
		tag = strings.TrimPrefix(tag, "W/")
		if tag == want {
			return true
		}
	}
	return false
}

// writeNotModified emits the 304 response for a matching If-None-Match: the
// current ETag validator (so the client can refresh a stale one), the
// self-describing version header, and no body.
func writeNotModified(w http.ResponseWriter, version string) {
	w.Header().Set("ETag", etagValue(version))
	w.Header().Set("X-Document-Version", version)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNotModified)
}
