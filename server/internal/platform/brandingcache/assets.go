// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package branding owns the store branding asset cache: a bounded,
// key-level-singleflight in-memory cache of the logo and signature images
// the document renderer places on every PDF. It exists so an uncached
// render never performs repeated remote fetches for the same immutable
// branding identity, and so a temporarily unreachable asset fails fast
// for a short backoff window instead of hanging every render.
//
// Identity model:
//
//   - Object identity "obj:<bucket>/<key>" — the immutable branding object
//     key (every upload receives a fresh key, so a cached entry can never
//     be stale for its identity). Retrieved through the object-storage
//     boundary (backend-side; no public URL dependency). The immutable
//     key is the ONE branding identity: there is no URL fallback.
//
// Failure policy: a failed fetch is NEVER cached as a value. The failure
// is remembered only for a short backoff window during which later
// requests fail fast (nil) without a network round trip; after the window
// the next request retries. Priming (upload-time) and prewarming
// (startup, best-effort) insert the already-validated bytes directly.
package brandingcache

import (
	"container/list"
	"context"
	"errors"
	"sync"
	"time"

	"fusionone.com/server/internal/integrations/objectstorage"
)

// Bounds. Branding uploads are capped at 5 MiB each by the store domain;
// 8 entries (logo+signature history) and 16 MiB total is generous while
// staying trivially bounded.
const (
	DefaultMaxEntries     = 8
	DefaultMaxBytes       = 16 << 20
	DefaultFetchTimeout   = 5 * time.Second
	DefaultFailureBackoff = 30 * time.Second
	maxAssetBytes         = 64 << 20 // per-fetch read bound (defense in depth)
)

// Assets is the branding asset cache. One per process; safe for
// concurrent use.
type Assets struct {
	storage  objectstorage.Storage
	location objectstorage.Location

	fetchTimeout   time.Duration
	failureBackoff time.Duration
	maxEntries     int
	maxBytes       int64

	mu       sync.Mutex
	ll       *list.List // front = most recently used
	entries  map[string]*list.Element
	bytes    int64
	failures map[string]time.Time
	flights  map[string]*flight
}

type cacheEntry struct {
	key  string
	data []byte
	size int64
}

type flight struct {
	done chan struct{}
	data []byte
}

// Options configures Assets (tests may tighten the bounds).
type Options struct {
	FetchTimeout   time.Duration
	FailureBackoff time.Duration
	MaxEntries     int
	MaxBytes       int64
}

// NewAssets creates the cache over the object-storage boundary at the
// branding location. A nil storage yields a cache that only serves
// primed entries — the renderer treats a nil result as absent branding.
func NewAssets(storage objectstorage.Storage, location objectstorage.Location, opts Options) *Assets {
	if opts.FetchTimeout <= 0 {
		opts.FetchTimeout = DefaultFetchTimeout
	}
	if opts.FailureBackoff <= 0 {
		opts.FailureBackoff = DefaultFailureBackoff
	}
	if opts.MaxEntries <= 0 {
		opts.MaxEntries = DefaultMaxEntries
	}
	if opts.MaxBytes <= 0 {
		opts.MaxBytes = DefaultMaxBytes
	}
	return &Assets{
		storage:        storage,
		location:       location,
		fetchTimeout:   opts.FetchTimeout,
		failureBackoff: opts.FailureBackoff,
		maxEntries:     opts.MaxEntries,
		maxBytes:       opts.MaxBytes,
		ll:             list.New(),
		entries:        make(map[string]*list.Element),
		failures:       make(map[string]time.Time),
		flights:        make(map[string]*flight),
	}
}

// GetBytes returns the branding object for an immutable object key, from
// cache or from object storage (singleflight per key). nil means absent
// or currently unavailable (fail-fast inside the backoff window).
func (a *Assets) GetBytes(ctx context.Context, key string) []byte {
	if key == "" {
		return nil
	}
	identity := "obj:" + a.location.Bucket + "/" + key
	return a.fetch(ctx, identity, func(ctx context.Context) ([]byte, bool) {
		if a.storage == nil || !a.storage.Configured() {
			return nil, false // absent (unconfigured), not a failure
		}
		data, err := a.storage.Get(ctx, a.location.Bucket, key)
		switch {
		case errors.Is(err, objectstorage.ErrObjectNotFound):
			return nil, false // absent, not a failure
		case err != nil:
			return nil, true // a real failure worth backing off from
		case !validImage(data):
			return nil, true // stored bytes that cannot be branding → failure
		}
		return data, false
	})
}

// Prime inserts the already-validated uploaded bytes under their object
// identity — the upload path uses this so the first render after a
// branding upload never re-downloads the asset it just wrote.
func (a *Assets) Prime(key string, data []byte) {
	if key == "" || !validImage(data) {
		return
	}
	a.store("obj:"+a.location.Bucket+"/"+key, data)
}

// Prewarm best-effort fetches the given branding object keys into the
// cache (startup use; never blocks readiness — the caller runs it in a
// goroutine and each fetch is bounded by the fetch timeout).
func (a *Assets) Prewarm(ctx context.Context, keys ...string) {
	for _, key := range keys {
		if key == "" {
			continue
		}
		keyCtx, cancel := context.WithTimeout(ctx, a.fetchTimeout)
		a.GetBytes(keyCtx, key)
		cancel()
	}
}

// fetch is the shared cache+singleflight+backoff pipeline. fetchFn
// returns (data, failed): failed=true records a failure for the backoff
// window; failed=false with nil data means "absent, not a failure" (no
// backoff — e.g. unconfigured storage).
func (a *Assets) fetch(ctx context.Context, identity string, fetchFn func(context.Context) ([]byte, bool)) []byte {
	a.mu.Lock()
	if elem, ok := a.entries[identity]; ok {
		a.ll.MoveToFront(elem)
		data := elem.Value.(*cacheEntry).data
		a.mu.Unlock()
		return data
	}
	if failedAt, ok := a.failures[identity]; ok {
		if time.Since(failedAt) < a.failureBackoff {
			a.mu.Unlock()
			return nil // fail fast inside the backoff window
		}
		delete(a.failures, identity) // window elapsed → retry
	}
	if existing, ok := a.flights[identity]; ok {
		a.mu.Unlock()
		select {
		case <-existing.done:
			return existing.data
		case <-ctx.Done():
			return nil
		}
	}
	f := &flight{done: make(chan struct{})}
	a.flights[identity] = f
	a.mu.Unlock()

	// The in-flight fetch runs detached from the caller's context so every
	// concurrent waiter shares ONE completed attempt; the fetch timeout is
	// the only bound.
	data, failed := func() ([]byte, bool) {
		fetchCtx, cancel := context.WithTimeout(context.Background(), a.fetchTimeout)
		defer cancel()
		return fetchFn(fetchCtx)
	}()

	a.mu.Lock()
	delete(a.flights, identity)
	if failed {
		a.failures[identity] = time.Now()
	} else if data != nil {
		a.storeLocked(identity, data)
	}
	f.data = data
	a.mu.Unlock()
	close(f.done)
	return data
}

// store inserts a successful value (bounded LRU).
func (a *Assets) store(identity string, data []byte) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.storeLocked(identity, data)
}

func (a *Assets) storeLocked(identity string, data []byte) {
	if elem, ok := a.entries[identity]; ok {
		a.ll.MoveToFront(elem)
		entry := elem.Value.(*cacheEntry)
		a.bytes += int64(len(data)) - entry.size
		entry.data = data
		entry.size = int64(len(data))
		return
	}
	entry := &cacheEntry{key: identity, data: data, size: int64(len(data))}
	a.entries[identity] = a.ll.PushFront(entry)
	a.bytes += entry.size
	for a.bytes > a.maxBytes || a.ll.Len() > a.maxEntries {
		oldest := a.ll.Back()
		if oldest == nil {
			break
		}
		removed := oldest.Value.(*cacheEntry)
		a.ll.Remove(oldest)
		delete(a.entries, removed.key)
		a.bytes -= removed.size
	}
}

// validImage sniffs the JPEG/PNG magic bytes (the renderer's accepted
// branding formats).
func validImage(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	jpeg := len(data) > 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff
	png := len(data) > 8 && data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4e && data[3] == 0x47
	return jpeg || png
}
