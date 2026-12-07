// Copyright (c) 2026 developerasaad
// All rights reserved.

package keyset

import (
	"encoding/base64"
	"strconv"
	"strings"
)

// ── The shared list-pagination primitives ───────────────────────────────────
//
// One canonical mechanism for every server-paginated list (the
// backend-authoritative list architecture): opaque base64url keyset
// cursors, limit clamping, and search sanitization. The alerts items feed
// established the cursor codec; these helpers generalize it for the
// business lists (sales, purchases, proformas, payments, parties,
// inventory, trade-ins, ledgers).
//
// Each list owns its keyset columns and SQL predicate; this package owns
// only the wire format and parameter hygiene so every endpoint behaves
// identically.

// The bounds every paginated list shares (page sizes that match the
// app's list viewports; a client may request smaller or up to the max).
const (
	DefaultLimit = 25
	MinLimit     = 1
	MaxLimit     = 100
)

// MaxSearchLength bounds the search text (normalized) so a pathological
// input can never degenerate into a huge ILIKE pattern.
const MaxSearchLength = 120

// Encode renders an ordered keyset position as an opaque base64url token
// (component order = the list's sort order).
func Encode(parts ...string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strings.Join(parts, "\x00")))
}

// Decode parses a keyset position with exactly n components; the empty
// cursor is the first page (ok=true, nil parts); a malformed cursor is
// ok=false so the caller can reject it with a typed validation error.
func Decode(cursor string, n int) ([]string, bool) {
	if cursor == "" {
		return nil, true
	}
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return nil, false
	}
	parts := strings.Split(string(raw), "\x00")
	if len(parts) != n {
		return nil, false
	}
	for _, p := range parts {
		if p == "" {
			return nil, false
		}
	}
	return parts, true
}

// ClampLimit parses the limit parameter (empty → def) and clamps it into
// [min, max]. A non-numeric value falls back to the default (lists are
// forgiving; the cursor is the strict part).
func ClampLimit(raw string, def, min, max int) int {
	limit := def
	if raw != "" {
		if v, err := strconv.Atoi(raw); err == nil {
			limit = v
		}
	}
	if limit < min {
		limit = min
	}
	if limit > max {
		limit = max
	}
	return limit
}

// SanitizeSearch normalizes free-text search intent: trims, collapses
// internal whitespace, and bounds the length. Empty means no filter.
func SanitizeSearch(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	// Collapse runs of whitespace (URL-decoded input may carry them).
	raw = strings.Join(strings.Fields(raw), " ")
	if len(raw) > MaxSearchLength {
		raw = raw[:MaxSearchLength]
	}
	return raw
}

// PageInfo is the shared pagination envelope every server-paginated list
// returns alongside its items (the bounded-page contract: a page of items
// plus the continuation state — never an unbounded array).
type PageInfo struct {
	NextCursor string `json:"next_cursor"`
	HasMore    bool   `json:"has_more"`
}

// Finalize applies the fetch-limit+1 convention: callers query with
// limit+1 rows; one extra row observed means more pages exist and the
// page ends at the limit. The next cursor is encoded from the page's
// last keyset position (the ordered key components of the LAST row the
// caller will return — empty means no cursor).
func Finalize(fetched int, limit int, lastKeys ...string) PageInfo {
	if fetched > limit {
		return PageInfo{NextCursor: Encode(lastKeys...), HasMore: true}
	}
	return PageInfo{}
}

// EscapeLike renders a literal for ILIKE pattern matching with the
// caller-supplied wildcard frame (e.g. "%"+EscapeLike(q)+"%") — the
// user's text can never inject % or _ wildcards.
func EscapeLike(literal string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(literal)
}
