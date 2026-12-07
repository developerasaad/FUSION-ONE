// Copyright (c) 2026 developerasaad
// All rights reserved.

package documents

import (
	"context"
	"testing"
)

// ── Unit semantics: If-None-Match matching (no database) ────────────────────

func TestIfNoneMatchMatching(t *testing.T) {
	const version = "abc123-_DEF"
	const quoted = `"abc123-_DEF"`
	cases := []struct {
		name   string
		header string
		want   bool
	}{
		{"empty header", "", false},
		{"exact strong match", quoted, true},
		{"weak-tag match (GET uses weak comparison)", `W/"abc123-_DEF"`, true},
		{"star matches any current representation", "*", true},
		{"list containing the current tag", `"zzz", "abc123-_DEF"`, true},
		{"list without the current tag", `"zzz", "yyy"`, false},
		{"different tag", `"other"`, false},
		{"unquoted token does not match (malformed)", "abc123-_DEF", false},
		{"whitespace tolerated", `  "abc123-_DEF"  `, true},
	}
	for _, c := range cases {
		if got := ifNoneMatchMatches(c.header, version); got != c.want {
			t.Errorf("%s: ifNoneMatchMatches(%q) = %v, want %v", c.name, c.header, got, c.want)
		}
	}
}

func TestEtagValueFormat(t *testing.T) {
	if got, want := etagValue("tok"), `"tok"`; got != want {
		t.Fatalf("etagValue = %s, want %s", got, want)
	}
}

// ── Integration semantics: the conditional document contract ────────────────

// TestETagMatchReturnsNotModifiedWithoutRendering: a request whose
// If-None-Match equals the CURRENT canonical version returns notModified
// with ZERO renderer invocations — and the version it matched was resolved
// fresh from the snapshot (the database was read).
func TestETagMatchReturnsNotModifiedWithoutRendering(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0003")
	ctx := context.Background()

	// Prime: resolve the current version and render once.
	doc, notModified, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil || notModified {
		t.Fatalf("unconditional load: doc=%v nm=%v err=%v", doc.Version, notModified, err)
	}
	renders := svc.pdfs.renderExecutions.Load()
	if renders != 1 {
		t.Fatalf("expected exactly one render, have %d", renders)
	}

	// Conditional request with the current version: not modified, no render.
	nmDoc, notModified, err := svc.LoadSaleInvoice(ctx, saleID, `"`+doc.Version+`"`)
	if err != nil {
		t.Fatal(err)
	}
	if !notModified {
		t.Fatal("matching If-None-Match must return notModified=true")
	}
	if nmDoc.Version != doc.Version {
		t.Fatalf("not-modified doc must carry the current version: %q vs %q", nmDoc.Version, doc.Version)
	}
	if got := svc.pdfs.renderExecutions.Load(); got != renders {
		t.Fatalf("a matching validator must not invoke the renderer: %d renders (was %d)", got, renders)
	}
	// The cache was never even consulted for a hit in the 304 path, and no
	// new cache entry activity matters: a later unconditional load still
	// serves byte-identical output from the one render.
	again, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	if string(again.PDF) != string(doc.PDF) {
		t.Fatal("post-304 load bytes differ")
	}
	if svc.pdfs.renderExecutions.Load() != renders {
		t.Fatalf("post-304 unconditional load re-rendered: %d", svc.pdfs.renderExecutions.Load())
	}
}

// TestETagMismatchRendersCorrectPDF: a stale or absent validator produces
// the correct, fully rendered document (200 path), and the response carries
// the current version so the client can update its validator.
func TestETagMismatchRendersCorrectPDF(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0004")
	ctx := context.Background()

	doc, notModified, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil || notModified || doc.Version == "" {
		t.Fatalf("unconditional: nm=%v doc=%v err=%v", notModified, doc.Version, err)
	}
	// A stale validator: current data unchanged → the STALE token no longer
	// matches because it was never the current one.
	stale, notModified, err := svc.LoadSaleInvoice(ctx, saleID, `"stale-token"`)
	if err != nil || notModified {
		t.Fatalf("stale validator: nm=%v err=%v", notModified, err)
	}
	if stale.Version != doc.Version {
		t.Fatalf("mismatch path version %q != current %q", stale.Version, doc.Version)
	}
	if string(stale.PDF) != string(doc.PDF) {
		t.Fatal("mismatch path returned different bytes")
	}
	// Wildcard (*) matches any CURRENT representation: 304.
	_, notModified, err = svc.LoadSaleInvoice(ctx, saleID, "*")
	if err != nil {
		t.Fatal(err)
	}
	if !notModified {
		t.Fatal("* must match the current representation")
	}
	// A weak-tagged current version also matches (GET weak comparison).
	_, notModified, err = svc.LoadSaleInvoice(ctx, saleID, `W/"`+doc.Version+`"`)
	if err != nil {
		t.Fatal(err)
	}
	if !notModified {
		t.Fatal("weak-tagged current version must match")
	}
}

// TestETagReceiptAndStatementValidators: the conditional contract holds for
// the receipt and statement document families too (the statement version
// includes the composition date; the validator is still just the version).
func TestETagReceiptAndStatementValidators(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0003")
	purchaseID := idByBillNumber(t, pool, "purchases", "PUR-2025-26-0001")
	payIn := firstID(t, pool, `SELECT pin.id::text FROM public.payments_in pin WHERE pin.sale_id = '`+saleID+`' ORDER BY pin.date LIMIT 1`)

	receipt, _, err := svc.LoadPaymentReceipt(ctx, payIn, PaymentIn, "")
	if err != nil {
		t.Fatal(err)
	}
	_, notModified, err := svc.LoadPaymentReceipt(ctx, payIn, PaymentIn, `"`+receipt.Version+`"`)
	if err != nil || !notModified {
		t.Fatalf("receipt validator: nm=%v err=%v", notModified, err)
	}

	statement, _, err := svc.LoadPaymentStatement(ctx, purchaseID, PaymentOut, "")
	if err != nil {
		t.Fatal(err)
	}
	_, notModified, err = svc.LoadPaymentStatement(ctx, purchaseID, PaymentOut, `"`+statement.Version+`"`)
	if err != nil || !notModified {
		t.Fatalf("statement validator: nm=%v err=%v", notModified, err)
	}
	// A receipt loaded under the WRONG direction is a different document:
	// its validator must not leak across directions (the wrong-direction
	// load is a 404 by the composition's not-found semantics).
	if _, _, err := svc.LoadPaymentReceipt(ctx, payIn, PaymentOut, `"`+receipt.Version+`"`); err == nil {
		t.Fatal("wrong-direction receipt unexpectedly rendered")
	}
}
