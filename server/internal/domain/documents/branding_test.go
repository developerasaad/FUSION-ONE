// Copyright (c) 2026 developerasaad
// All rights reserved.

// Branding-related render contracts: the degraded-PDF cache-poisoning
// prevention (a fail-soft render with CONFIGURED branding that failed to
// load must never become the canonical cached artifact) and the
// absent-vs-degraded distinction (intentionally imageless documents are
// canonical).
package documents

import (
	"context"
	"errors"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/brandingcache"
)

// failingStore fails every Get with a transient error.
type failingStore struct{ fetches int32 }

func (f *failingStore) Configured() bool { return true }
func (f *failingStore) Put(context.Context, string, string, []byte, string) error {
	panic("not used")
}
func (f *failingStore) Get(context.Context, string, string) ([]byte, error) {
	atomic.AddInt32(&f.fetches, 1)
	return nil, errors.New("transient outage")
}
func (f *failingStore) Head(context.Context, string, string) (objectstorage.ObjectInfo, error) {
	return objectstorage.ObjectInfo{}, errors.New("transient outage")
}
func (f *failingStore) Delete(context.Context, string, string) error { return nil }
func (f *failingStore) PresignGet(context.Context, string, string, time.Duration) (string, error) {
	return "", errors.New("transient outage")
}
func (f *failingStore) PublicURL(string, string) string { return "" }

// workingStore serves one object.
type workingStore struct {
	objects map[string][]byte
	fetches int32
}

func (w *workingStore) Configured() bool { return true }
func (w *workingStore) Put(context.Context, string, string, []byte, string) error {
	panic("not used")
}
func (w *workingStore) Get(_ context.Context, _, key string) ([]byte, error) {
	atomic.AddInt32(&w.fetches, 1)
	data, ok := w.objects[key]
	if !ok {
		return nil, errors.New("not found")
	}
	return data, nil
}
func (w *workingStore) Head(context.Context, string, string) (objectstorage.ObjectInfo, error) {
	return objectstorage.ObjectInfo{}, nil
}
func (w *workingStore) Delete(context.Context, string, string) error { return nil }
func (w *workingStore) PresignGet(context.Context, string, string, time.Duration) (string, error) {
	return "", nil
}
func (w *workingStore) PublicURL(string, string) string { return "" }

var brandPNG = []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9}

func strPtr(s string) *string { return &s }

// TestLoadBrandingAbsentNotDegraded: no configured branding is ABSENT —
// the render is canonical (degraded=false), never flagged.
func TestLoadBrandingAbsentNotDegraded(t *testing.T) {
	assets := brandingcache.NewAssets(nil, objectstorage.Location{Bucket: "assets"}, brandingcache.Options{})
	brand := loadBranding(context.Background(), &Store{}, assets)
	if brand.logo != nil || brand.signature != nil {
		t.Fatal("absent branding must load no images")
	}
	if brand.degraded {
		t.Fatal("absent branding must NOT be degraded (canonical imageless render)")
	}
}

// TestLoadBrandingConfiguredButUnavailableIsDegraded: a configured key
// that fails to load marks the render degraded (one fail-fast attempt —
// the branding cache's backoff prevents per-render re-fetch storms).
func TestLoadBrandingConfiguredButUnavailableIsDegraded(t *testing.T) {
	store := &failingStore{}
	assets := brandingcache.NewAssets(store, objectstorage.Location{Bucket: "assets"},
		brandingcache.Options{FailureBackoff: time.Hour})
	brand := loadBranding(context.Background(), &Store{
		LogoKey:      strPtr("store/branding/logo/a.png"),
		SignatureKey: strPtr("store/branding/signature/b.png"),
	}, assets)
	if brand.logo != nil || brand.signature != nil {
		t.Fatal("failed loads must yield no images")
	}
	if !brand.degraded {
		t.Fatal("configured-but-unavailable branding MUST be marked degraded")
	}
	if n := atomic.LoadInt32(&store.fetches); n != 2 {
		t.Fatalf("exactly one attempt per asset expected, got %d", n)
	}
}

// TestLoadBrandingKeyRetrieval: a configured key loads through the
// branding cache (backend object-storage retrieval, not a public URL).
func TestLoadBrandingKeyRetrieval(t *testing.T) {
	store := &workingStore{objects: map[string][]byte{
		"store/branding/logo/a.png":      brandPNG,
		"store/branding/signature/b.png": brandPNG,
	}}
	assets := brandingcache.NewAssets(store, objectstorage.Location{Bucket: "assets"}, brandingcache.Options{})
	brand := loadBranding(context.Background(), &Store{
		LogoKey:      strPtr("store/branding/logo/a.png"),
		SignatureKey: strPtr("store/branding/signature/b.png"),
	}, assets)
	if brand.logo == nil || brand.signature == nil {
		t.Fatal("both images must load")
	}
	if brand.degraded {
		t.Fatal("successful loads are not degraded")
	}
}

// TestDegradedRenderNeverBecomesCanonicalCache: the pdfRenderer must not
// store a degraded render — the recovery render replaces it and IS cached.
func TestDegradedRenderNeverBecomesCanonicalCache(t *testing.T) {
	renderer := newPdfRenderer()
	key := pdfCacheKey{kind: "sale_invoice", id: "id-1", version: "v1"}

	// First render: branding configured but unavailable → degraded.
	var renders int32
	doc, cacheHit, err := renderer.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		atomic.AddInt32(&renders, 1)
		return PreparedDocument{
			PDF: []byte("%PDF-degraded"), FileName: "a.pdf", MimeType: "application/pdf",
			Version: "v1", BrandingDegraded: true,
		}, nil
	})
	if err != nil || cacheHit {
		t.Fatalf("render: %v hit=%v", err, cacheHit)
	}
	if !doc.BrandingDegraded {
		t.Fatal("degraded render must carry the flag")
	}

	// The degraded artifact must NOT be cached: the next render re-executes.
	doc2, cacheHit2, err := renderer.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		atomic.AddInt32(&renders, 1)
		return PreparedDocument{
			PDF: []byte("%PDF-canonical"), FileName: "a.pdf", MimeType: "application/pdf",
			Version: "v1",
		}, nil
	})
	if err != nil || cacheHit2 {
		t.Fatalf("degraded renders must not be served from cache: hit=%v err=%v", cacheHit2, err)
	}
	if doc2.BrandingDegraded {
		t.Fatal("the recovery render is canonical")
	}
	if n := atomic.LoadInt32(&renders); n != 2 {
		t.Fatalf("expected 2 executions, got %d", n)
	}

	// The canonical render IS cached: a third render is a hit.
	_, cacheHit3, err := renderer.render(context.Background(), key, func(context.Context) (PreparedDocument, error) {
		atomic.AddInt32(&renders, 1)
		return PreparedDocument{PDF: []byte("%PDF-x"), FileName: "a.pdf", MimeType: "application/pdf"}, nil
	})
	if err != nil {
		t.Fatalf("third render: %v", err)
	}
	if !cacheHit3 {
		t.Fatal("the canonical render must be cached")
	}
	if n := atomic.LoadInt32(&renders); n != 2 {
		t.Fatalf("no third execution expected, got %d", n)
	}
}

// TestDegradedRenderSingleFlightWaiters: concurrent waiters of a degraded
// in-flight render receive the degraded artifact once — still uncached.
func TestDegradedRenderSingleFlightWaiters(t *testing.T) {
	renderer := newPdfRenderer()
	key := pdfCacheKey{kind: "k", id: "id", version: "v"}
	var renders int32
	renderFn := func(context.Context) (PreparedDocument, error) {
		atomic.AddInt32(&renders, 1)
		time.Sleep(30 * time.Millisecond)
		return PreparedDocument{PDF: []byte("%PDF-d"), FileName: "a.pdf", MimeType: "application/pdf", BrandingDegraded: true}, nil
	}
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			doc, _, err := renderer.render(context.Background(), key, renderFn)
			if err != nil || !doc.BrandingDegraded {
				t.Errorf("waiter: %v degraded=%v", err, doc.BrandingDegraded)
			}
		}()
	}
	wg.Wait()
	if n := atomic.LoadInt32(&renders); n != 1 {
		t.Fatalf("singleflight must collapse to one render, got %d", n)
	}
	if _, ok := renderer.cache.get(key); ok {
		t.Fatal("the degraded render must not be cached")
	}
}

// TestWritePDFDegradedSignalsClient: the HTTP layer must signal degraded
// artifacts (X-Branding-Degraded) and withhold the ETag, so the browser
// acquisition layer never durable-caches a degraded PDF under the
// canonical version.
func TestWritePDFDegradedSignalsClient(t *testing.T) {
	rec := httptest.NewRecorder()
	writePDF(rec, httptest.NewRequest("GET", "/", nil), PreparedDocument{
		PDF: []byte("%PDF-d"), FileName: "a.pdf", MimeType: "application/pdf",
		Version: "v1", BrandingDegraded: true,
	})
	if rec.Header().Get("X-Branding-Degraded") != "true" {
		t.Fatal("degraded artifact must carry X-Branding-Degraded")
	}
	if rec.Header().Get("ETag") != "" {
		t.Fatal("degraded artifact must not carry an ETag (it is not canonical)")
	}
	if rec.Header().Get("X-Document-Version") != "v1" {
		t.Fatal("the version remains informational")
	}

	// Canonical artifact: ETag present, no degraded signal.
	rec2 := httptest.NewRecorder()
	writePDF(rec2, httptest.NewRequest("GET", "/", nil), PreparedDocument{
		PDF: []byte("%PDF-c"), FileName: "a.pdf", MimeType: "application/pdf",
		Version: "v1",
	})
	if rec2.Header().Get("ETag") == "" || rec2.Header().Get("X-Branding-Degraded") != "" {
		t.Fatal("canonical artifact must carry the ETag and no degraded signal")
	}
}
