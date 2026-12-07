// Copyright (c) 2026 developerasaad
// All rights reserved.

// Branding asset cache tests: hit, singleflight, priming, prewarming,
// failure backoff, and bounds — all against deterministic fakes (no live
// providers).
package brandingcache

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"fusionone.com/server/internal/integrations/objectstorage"
)

// fakeStore is a deterministic object-storage double counting fetches.
type fakeStore struct {
	mu      sync.Mutex
	objects map[string][]byte
	fetches int32
	failAll bool
}

func (f *fakeStore) snapshot() map[string][]byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string][]byte, len(f.objects))
	for k, v := range f.objects {
		out[k] = v
	}
	return out
}

func (f *fakeStore) Configured() bool { return true }
func (f *fakeStore) Put(_ context.Context, _, _ string, _ []byte, _ string) error {
	panic("not used by the branding cache")
}
func (f *fakeStore) Get(_ context.Context, _, key string) ([]byte, error) {
	atomic.AddInt32(&f.fetches, 1)
	f.mu.Lock()
	fail := f.failAll
	data, ok := f.objects[key]
	f.mu.Unlock()
	if fail {
		return nil, errTransient()
	}
	if !ok {
		return nil, errMissing()
	}
	return data, nil
}
func (f *fakeStore) Head(context.Context, string, string) (objectstorage.ObjectInfo, error) {
	panic("not used")
}
func (f *fakeStore) Delete(context.Context, string, string) error { return nil }
func (f *fakeStore) PresignGet(context.Context, string, string, time.Duration) (string, error) {
	panic("not used")
}
func (f *fakeStore) PublicURL(_, _ string) string { return "" }

var pngMagic = []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3}

func testAssets(store objectstorage.Storage, opts Options) *Assets {
	return NewAssets(store, objectstorage.Location{Bucket: "fusionone-assets"}, opts)
}

func TestBrandingCacheHitSkipsRefetch(t *testing.T) {
	store := &fakeStore{objects: map[string][]byte{"store/branding/logo/a.png": pngMagic}}
	assets := testAssets(store, Options{})
	ctx := context.Background()

	first := assets.GetBytes(ctx, "store/branding/logo/a.png")
	if first == nil {
		t.Fatal("first fetch must succeed")
	}
	for i := 0; i < 5; i++ {
		if got := assets.GetBytes(ctx, "store/branding/logo/a.png"); got == nil {
			t.Fatal("cache hit must serve the bytes")
		}
	}
	if n := atomic.LoadInt32(&store.fetches); n != 1 {
		t.Fatalf("exactly one fetch expected, got %d", n)
	}
}

func TestBrandingConcurrentMissSingleflight(t *testing.T) {
	store := &fakeStore{objects: map[string][]byte{"store/branding/logo/b.png": pngMagic}}
	assets := testAssets(store, Options{})
	ctx := context.Background()

	const concurrent = 12
	var wg sync.WaitGroup
	results := make([][]byte, concurrent)
	for i := 0; i < concurrent; i++ {
		wg.Add(1)
		go func(slot int) {
			defer wg.Done()
			results[slot] = assets.GetBytes(ctx, "store/branding/logo/b.png")
		}(i)
	}
	wg.Wait()
	for i, data := range results {
		if data == nil {
			t.Fatalf("waiter %d got no data", i)
		}
	}
	if n := atomic.LoadInt32(&store.fetches); n != 1 {
		t.Fatalf("singleflight must collapse concurrent misses into one fetch, got %d", n)
	}
}

func TestBrandingPrimeFromUploadBytes(t *testing.T) {
	store := &fakeStore{objects: map[string][]byte{}}
	assets := testAssets(store, Options{})

	// The upload path primes with already-validated bytes...
	assets.Prime("store/branding/logo/c.png", pngMagic)
	// ...and the very next render reads the cache without any fetch.
	if got := assets.GetBytes(context.Background(), "store/branding/logo/c.png"); got == nil {
		t.Fatal("primed entry must be served")
	}
	if n := atomic.LoadInt32(&store.fetches); n != 0 {
		t.Fatalf("priming must prevent the refetch, got %d fetches", n)
	}
	// Invalid bytes are never primed.
	assets.Prime("store/branding/logo/d.png", []byte("not-an-image"))
	if got := assets.GetBytes(context.Background(), "store/branding/logo/d.png"); got != nil {
		t.Fatal("invalid primed bytes must not serve")
	}
}

func TestBrandingPrewarmPopulatesCache(t *testing.T) {
	store := &fakeStore{objects: map[string][]byte{
		"store/branding/logo/e.png":      pngMagic,
		"store/branding/signature/f.png": pngMagic,
	}}
	assets := testAssets(store, Options{})
	assets.Prewarm(context.Background(), "store/branding/logo/e.png", "store/branding/signature/f.png", "")
	if n := atomic.LoadInt32(&store.fetches); n != 2 {
		t.Fatalf("prewarm must fetch each key exactly once (empty keys skipped), got %d", n)
	}
	// Subsequent renders are pure cache hits.
	assets.GetBytes(context.Background(), "store/branding/logo/e.png")
	if n := atomic.LoadInt32(&store.fetches); n != 2 {
		t.Fatalf("no extra fetch expected after prewarm, got %d", n)
	}
}

func TestBrandingFailureBackoffFailsFastThenRetries(t *testing.T) {
	store := &fakeStore{objects: map[string][]byte{"store/branding/logo/g.png": pngMagic}}
	assets := testAssets(store, Options{FailureBackoff: 80 * time.Millisecond})
	ctx := context.Background()

	store.mu.Lock()
	store.failAll = true
	store.mu.Unlock()
	if got := assets.GetBytes(ctx, "store/branding/logo/g.png"); got != nil {
		t.Fatal("failing fetch must yield nil")
	}
	if n := atomic.LoadInt32(&store.fetches); n != 1 {
		t.Fatalf("one fetch expected, got %d", n)
	}
	// Inside the backoff window: fail fast, NO new fetch.
	for i := 0; i < 3; i++ {
		if got := assets.GetBytes(ctx, "store/branding/logo/g.png"); got != nil {
			t.Fatal("backoff window must fail fast")
		}
	}
	if n := atomic.LoadInt32(&store.fetches); n != 1 {
		t.Fatalf("no fetch allowed inside the backoff window, got %d", n)
	}
	// The failure must never be cached as a value.
	store.mu.Lock()
	store.failAll = false
	store.mu.Unlock()
	// Wait out the backoff window.
	time.Sleep(120 * time.Millisecond)
	if got := assets.GetBytes(ctx, "store/branding/logo/g.png"); got == nil {
		t.Fatal("after the backoff window the retry must succeed")
	}
	if n := atomic.LoadInt32(&store.fetches); n != 2 {
		t.Fatalf("exactly one retry expected, got %d", n)
	}
}

func TestBrandingMissingObjectIsAbsentNotFailure(t *testing.T) {
	store := &fakeStore{objects: map[string][]byte{}}
	assets := testAssets(store, Options{FailureBackoff: time.Hour})
	ctx := context.Background()
	if got := assets.GetBytes(ctx, "store/branding/logo/missing.png"); got != nil {
		t.Fatal("missing object must yield nil")
	}
	// A missing object is NOT a failure: no backoff is recorded, so the
	// next call still attempts (and can succeed once the object appears).
	store.mu.Lock()
	store.objects["store/branding/logo/missing.png"] = pngMagic
	store.mu.Unlock()
	if got := assets.GetBytes(ctx, "store/branding/logo/missing.png"); got == nil {
		t.Fatal("a missing object must not poison the identity — the retry must succeed")
	}
}

func TestBrandingBoundedEviction(t *testing.T) {
	store := &fakeStore{objects: map[string][]byte{}}
	for i := 0; i < 6; i++ {
		key := string(rune('a'+i)) + ".png"
		store.objects[key] = pngMagic
	}
	assets := testAssets(store, Options{MaxEntries: 2})
	ctx := context.Background()
	assets.GetBytes(ctx, "a.png")
	assets.GetBytes(ctx, "b.png")
	assets.GetBytes(ctx, "c.png") // evicts a.png
	if n := atomic.LoadInt32(&store.fetches); n != 3 {
		t.Fatalf("expected 3 fetches, got %d", n)
	}
	assets.GetBytes(ctx, "b.png") // still cached
	if n := atomic.LoadInt32(&store.fetches); n != 3 {
		t.Fatalf("b must still be cached, got %d fetches", n)
	}
	assets.GetBytes(ctx, "a.png") // evicted → refetch
	if n := atomic.LoadInt32(&store.fetches); n != 4 {
		t.Fatalf("a must have been refetched, got %d", n)
	}
}

func TestBrandingNilStorageServesOnlyPrimed(t *testing.T) {
	assets := testAssets(nil, Options{})
	ctx := context.Background()
	if got := assets.GetBytes(ctx, "store/branding/logo/x.png"); got != nil {
		t.Fatal("nil storage must yield nil (absent, not failure)")
	}
	assets.Prime("store/branding/logo/x.png", pngMagic)
	if got := assets.GetBytes(ctx, "store/branding/logo/x.png"); got == nil {
		t.Fatal("primed entry must serve with nil storage")
	}
}

// errMissing/errTransient classify the fake's outcomes through the same
// sentinel the real boundary uses.
func errMissing() error {
	return &fakeErr{missing: true}
}

func errTransient() error {
	return &fakeErr{}
}

type fakeErr struct{ missing bool }

func (e *fakeErr) Error() string {
	if e.missing {
		return "object not found"
	}
	return "transient"
}

// Is makes errors.Is match objectstorage.ErrObjectNotFound for missing.
func (e *fakeErr) Is(target error) bool {
	if e.missing {
		return target == objectstorage.ErrObjectNotFound
	}
	return false
}
