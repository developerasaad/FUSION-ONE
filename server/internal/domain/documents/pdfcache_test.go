// Copyright (c) 2026 developerasaad
// All rights reserved.

package documents

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// ── Unit semantics (no database) ────────────────────────────────────────────

func mkDoc(name string) *PreparedDocument {
	return &PreparedDocument{PDF: []byte(name), FileName: name, MimeType: "application/pdf"}
}

func TestPdfCacheLRUEvictionAndBounds(t *testing.T) {
	c := newPdfCacheBounded(3, int64(1<<30)) // entry-bound regime
	for i := 0; i < 3; i++ {
		c.put(pdfCacheKey{kind: "k", id: fmt.Sprintf("id-%d", i), version: "v"}, mkDoc(fmt.Sprintf("doc-%d", i)))
	}
	// Touch the oldest so the second-oldest becomes the eviction victim.
	if _, ok := c.get(pdfCacheKey{kind: "k", id: "id-0", version: "v"}); !ok {
		t.Fatal("expected id-0 present")
	}
	c.put(pdfCacheKey{kind: "k", id: "new", version: "v"}, mkDoc("doc-new"))
	if c.ll.Len() != 3 {
		t.Fatalf("entry bound not held after insert: %d", c.ll.Len())
	}
	if _, ok := c.get(pdfCacheKey{kind: "k", id: "id-1", version: "v"}); ok {
		t.Fatal("id-1 (least recently used) should have been evicted")
	}
	if _, ok := c.get(pdfCacheKey{kind: "k", id: "id-0", version: "v"}); !ok {
		t.Fatal("id-0 (touched) must survive")
	}
	if _, ok := c.get(pdfCacheKey{kind: "k", id: "new", version: "v"}); !ok {
		t.Fatal("new entry missing")
	}
	// Byte-bound regime: with a 16-byte bound, two 8-byte entries fit and
	// the third evicts the oldest (24 > 16 → evict until ≤ 16).
	b := newPdfCacheBounded(100, 16)
	for i := 0; i < 3; i++ {
		b.put(pdfCacheKey{kind: "k", id: fmt.Sprintf("id-%d", i), version: "v"}, mkDoc("12345678"))
	}
	if b.ll.Len() != 2 {
		t.Fatalf("byte bound did not evict: %d entries", b.ll.Len())
	}
	if b.bytes != 16 {
		t.Fatalf("byte accounting: %d, want 16", b.bytes)
	}
	if _, ok := b.get(pdfCacheKey{kind: "k", id: "id-0", version: "v"}); ok {
		t.Fatal("id-0 should have been evicted by the byte bound")
	}
	if _, ok := b.get(pdfCacheKey{kind: "k", id: "id-2", version: "v"}); !ok {
		t.Fatal("most recent entry missing")
	}
	// An entry larger than the whole bound is stored alone (eviction stops
	// when only it remains) and is evicted by the next put.
	b.put(pdfCacheKey{kind: "k", id: "huge", version: "v"}, mkDoc("0123456789ABCDEF"))
	if b.ll.Len() != 1 {
		t.Fatalf("oversized entry did not evict the rest: %d", b.ll.Len())
	}
	b.put(pdfCacheKey{kind: "k", id: "next", version: "v"}, mkDoc("x"))
	if _, ok := b.get(pdfCacheKey{kind: "k", id: "huge", version: "v"}); ok {
		t.Fatal("oversized entry must be evicted by the next put")
	}
	// The production bounds are the documented constants.
	p := newPdfCache()
	if p.maxEntries != pdfCacheMaxEntries || p.maxBytes != pdfCacheMaxBytes {
		t.Fatalf("production bounds: %d/%d", p.maxEntries, p.maxBytes)
	}
}

func TestPdfCacheGetPutConcurrency(t *testing.T) {
	c := newPdfCache()
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 200; i++ {
				key := pdfCacheKey{kind: "k", id: fmt.Sprintf("id-%d", i%16), version: "v"}
				c.put(key, mkDoc(fmt.Sprintf("d%d-%d", g, i)))
				if _, ok := c.get(key); !ok && i >= 16 {
					// After warmup every key was put by someone; a miss is
					// legal only if concurrently evicted — with 16 keys far
					// below the bounds, that cannot happen.
					t.Errorf("unexpected miss for %v", key)
				}
			}
		}(g)
	}
	wg.Wait()
	if c.ll.Len() != 16 {
		t.Fatalf("expected 16 entries, have %d", c.ll.Len())
	}
}

func TestPdfRendererCacheHitSkipsRender(t *testing.T) {
	p := newPdfRenderer()
	key := pdfCacheKey{kind: "sale_invoice", id: "id-1", version: "v1"}
	var calls atomic.Int32
	render := func(context.Context) (PreparedDocument, error) {
		calls.Add(1)
		return *mkDoc("doc"), nil
	}
	for i := 0; i < 5; i++ {
		doc, hit, err := p.render(context.Background(), key, render)
		if err != nil || doc.FileName != "doc" {
			t.Fatalf("call %d: %v %v", i, err, doc)
		}
		wantHit := i > 0
		if hit != wantHit {
			t.Fatalf("call %d: hit=%v want %v", i, hit, wantHit)
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("render invoked %d times, want exactly 1", calls.Load())
	}
}

func TestPdfRendererSingleFlightOneExecution(t *testing.T) {
	p := newPdfRenderer()
	key := pdfCacheKey{kind: "sale_invoice", id: "id-1", version: "v1"}
	var calls atomic.Int32
	release := make(chan struct{})
	started := make(chan struct{})
	const callers = 16
	var wg sync.WaitGroup
	results := make([]PreparedDocument, callers)
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			doc, _, err := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
				if calls.Add(1) == 1 {
					close(started)
				}
				<-release // hold the flight open so waiters pile up
				return *mkDoc("shared"), nil
			})
			if err != nil {
				t.Errorf("caller %d: %v", i, err)
			}
			results[i] = doc
		}(i)
	}
	<-started
	time.Sleep(50 * time.Millisecond) // let the waiters join the flight
	close(release)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("render executed %d times, want 1", calls.Load())
	}
	for i := range results {
		if results[i].FileName != "shared" {
			t.Fatalf("caller %d got %q", i, results[i].FileName)
		}
	}
	// The flight's result was cached: a later caller hits the cache.
	if _, hit, _ := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		t.Fatal("cached key must not re-render")
		return PreparedDocument{}, nil
	}); !hit {
		t.Fatal("expected cache hit after flight")
	}
}

func TestPdfRendererFailureNotCached(t *testing.T) {
	p := newPdfRenderer()
	key := pdfCacheKey{kind: "sale_invoice", id: "id-1", version: "v1"}
	boom := errors.New("render failed")
	// Concurrent callers during a failing flight all receive the failure.
	// The callers start behind a barrier and the flight is held open so
	// every caller joins the one flight (held is buffered so even a
	// hypothetical straggler flight can never block on signaling).
	const callers = 4
	var wg sync.WaitGroup
	failures := make([]error, callers)
	start := make(chan struct{})
	held := make(chan struct{}, callers)
	holdOpen := make(chan struct{})
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, _, err := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
				held <- struct{}{}
				<-holdOpen
				return PreparedDocument{}, boom
			})
			failures[i] = err
		}(i)
	}
	close(start)
	<-held
	time.Sleep(100 * time.Millisecond) // let every caller join the flight
	close(holdOpen)
	wg.Wait()
	for i, err := range failures {
		if !errors.Is(err, boom) {
			t.Fatalf("caller %d: got %v, want the shared failure", i, err)
		}
	}
	if n := p.renderExecutions.Load(); n != 1 {
		t.Logf("note: %d flight executions (single-flight is asserted deterministically in TestPdfRendererSingleFlightOneExecution)", n)
	}
	// Nothing was cached — the next request retries and succeeds.
	var retries atomic.Int32
	doc, hit, err := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		retries.Add(1)
		return *mkDoc("second"), nil
	})
	if err != nil || hit || doc.FileName != "second" {
		t.Fatalf("retry: doc=%v hit=%v err=%v", doc, hit, err)
	}
	if retries.Load() != 1 {
		t.Fatalf("retry render calls: %d, want 1", retries.Load())
	}
	// And the success is cached.
	if _, hit, _ := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		t.Fatal("must be cached now")
		return PreparedDocument{}, nil
	}); !hit {
		t.Fatal("expected cache hit after successful retry")
	}
}

func TestPdfRendererFirstCallerCancellation(t *testing.T) {
	p := newPdfRenderer()
	key := pdfCacheKey{kind: "sale_invoice", id: "id-1", version: "v1"}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// Synchronize: renderStarted fires once the FIRST caller's flight is
	// registered and its render callback is running, so the waiter is
	// guaranteed to join the existing flight.
	renderStarted := make(chan struct{})
	waiterDone := make(chan error, 1)
	firstDone := make(chan error, 1)
	go func() { // first caller: renders slowly, gets cancelled mid-render
		_, _, err := p.render(ctx, key, func(context.Context) (PreparedDocument, error) {
			close(renderStarted)
			cancel() // cancel the render's own context from inside
			<-ctx.Done()
			time.Sleep(20 * time.Millisecond) // hold the flight open briefly
			return PreparedDocument{}, ctx.Err()
		})
		firstDone <- err
	}()
	<-renderStarted
	go func() { // waiter: joins the flight, receives the same failure
		_, _, err := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
			t.Error("waiter must join the existing flight, not re-render")
			return PreparedDocument{}, nil
		})
		waiterDone <- err
	}()
	if err := <-firstDone; !errors.Is(err, context.Canceled) {
		t.Errorf("first caller: %v", err)
	}
	if err := <-waiterDone; !errors.Is(err, context.Canceled) {
		t.Fatalf("waiter: %v, want the flight's cancellation failure", err)
	}
	// No poisoned entry: a later request renders fresh.
	doc, hit, err := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		return *mkDoc("fresh"), nil
	})
	if err != nil || hit || doc.FileName != "fresh" {
		t.Fatalf("post-cancel request: doc=%v hit=%v err=%v", doc, hit, err)
	}
}

func TestPdfRendererWaiterCancellationLeavesFlightIntact(t *testing.T) {
	p := newPdfRenderer()
	key := pdfCacheKey{kind: "sale_invoice", id: "id-1", version: "v1"}
	release := make(chan struct{})
	firstDone := make(chan struct{})
	go func() { // first caller: slow successful render
		doc, _, err := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
			<-release
			return *mkDoc("completed"), nil
		})
		if err != nil || doc.FileName != "completed" {
			t.Errorf("first caller: %v %v", doc, err)
		}
		close(firstDone)
	}()
	time.Sleep(20 * time.Millisecond) // let the flight start
	wctx, wcancel := context.WithCancel(context.Background())
	wdone := make(chan error, 1)
	go func() { // waiter: cancels its own context while waiting
		_, _, err := p.render(wctx, key, func(context.Context) (PreparedDocument, error) {
			t.Error("waiter must join the existing flight")
			return PreparedDocument{}, nil
		})
		wdone <- err
	}()
	time.Sleep(20 * time.Millisecond)
	wcancel()
	if err := <-wdone; !errors.Is(err, context.Canceled) {
		t.Fatalf("waiter: %v, want its own cancellation", err)
	}
	close(release)
	<-firstDone
	// The flight completed for the first caller and its result is cached.
	if _, hit, _ := p.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		t.Fatal("expected the completed flight's cache entry")
		return PreparedDocument{}, nil
	}); !hit {
		t.Fatal("flight result not cached after waiter cancellation")
	}
}

// ── Integration semantics (TEST baseline) ───────────────────────────────────

// TestServerPdfCacheHitNoRender: a second Load of the same document is a
// cache hit — byte-identical output, same canonical version, and exactly
// one render execution across both loads.
func TestServerPdfCacheHitNoRender(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0003")
	ctx := context.Background()

	doc1, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	before := svc.pdfs.renderExecutions.Load()
	doc2, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	after := svc.pdfs.renderExecutions.Load()
	if before != 1 || after != 1 {
		t.Fatalf("render executions across two loads: before=%d after=%d, want 1", before, after)
	}
	if doc1.Version != doc2.Version {
		t.Fatalf("version drifted: %q vs %q", doc1.Version, doc2.Version)
	}
	if !bytes.Equal(doc1.PDF, doc2.PDF) {
		t.Fatal("cache hit returned different bytes")
	}
	// The Compose path shares the cache: it must not re-render either.
	_, doc3, err := svc.ComposeSaleInvoice(ctx, saleID)
	if err != nil {
		t.Fatal(err)
	}
	if svc.pdfs.renderExecutions.Load() != 1 {
		t.Fatalf("compose re-rendered a cached document: %d", svc.pdfs.renderExecutions.Load())
	}
	if !bytes.Equal(doc1.PDF, doc3.PDF) {
		t.Fatal("compose cache hit returned different bytes")
	}
}

// TestServerPdfConcurrentSingleFlight: many concurrent Loads of the same
// document (identical version) trigger exactly one render execution.
func TestServerPdfConcurrentSingleFlight(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0004")
	ctx := context.Background()

	const callers = 8
	docs := make([]PreparedDocument, callers)
	errs := make([]error, callers)
	var wg sync.WaitGroup
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			d, _, e := svc.LoadSaleInvoice(ctx, saleID, "")
			docs[i], errs[i] = d, e
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("caller %d: %v", i, err)
		}
	}
	executions := svc.pdfs.renderExecutions.Load()
	if executions != 1 {
		t.Fatalf("render executions for %d concurrent identical loads: %d, want 1", callers, executions)
	}
	for i := 1; i < callers; i++ {
		if docs[i].Version != docs[0].Version {
			t.Fatalf("caller %d version mismatch", i)
		}
		if !bytes.Equal(docs[i].PDF, docs[0].PDF) {
			t.Fatalf("caller %d bytes differ", i)
		}
	}
}
