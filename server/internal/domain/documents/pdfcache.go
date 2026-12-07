// Copyright (c) 2026 developerasaad
// All rights reserved.

// Bounded in-process cache of generated PDF documents plus single-flight
// rendering — the P6 (Phase 3b) artifact layer (mandate §18–§19).
//
//   - Key: document kind + object id + canonical document version. The
//     version digest covers every render-affecting input (including the
//     renderer revision), so an entry can never be stale for its own key
//     and a changed document lands on a different key by construction.
//   - The CURRENT version is always resolved fresh by the caller (one
//     snapshot round trip) BEFORE any cache lookup — a hit skips only the
//     render work, never the freshness check.
//   - Bounded: LRU by both entry count and total bytes; deterministic
//     eviction from the least-recently-used end; process restart simply
//     empties it (no correctness impact anywhere).
//   - Single-flight: concurrent callers for the exact same key share ONE
//     render execution (viewer + download + worker). The first caller's
//     context drives the render; a failure is returned to every waiter and
//     is never cached, so any later request retries cleanly.
//   - Cache entries are immutable after insertion: the stored
//     *PreparedDocument is shared by pointer and no consumer mutates it
//     (the HTTP writer, the messaging uploader, and the tests only read).
package documents

import (
	"container/list"
	"context"
	"sync"
	"sync/atomic"
)

// pdfCacheKey identifies one immutable rendered artifact.
type pdfCacheKey struct {
	kind    string
	id      string
	version string
}

// Cache bounds. The generated documents here are ~10–15 KB each, so 128
// entries is roughly 1.5–2 MB of process memory; the 32 MB byte ceiling is
// the hard backstop for pathological document sizes. Both bounds are far
// below any operational concern while covering the hot working set (the
// documents users and the messaging worker actively re-request).
const (
	pdfCacheMaxEntries = 128
	pdfCacheMaxBytes   = 32 << 20
)

// pdfCacheEntry is one LRU node.
type pdfCacheEntry struct {
	key  pdfCacheKey
	doc  *PreparedDocument
	size int64
}

// pdfCache is a concurrency-safe bounded LRU of rendered PDFs. The bounds
// are struct fields (production uses the constants above; tests may
// construct tightly bounded instances).
type pdfCache struct {
	mu         sync.Mutex
	ll         *list.List // front = most recently used
	entries    map[pdfCacheKey]*list.Element
	bytes      int64
	maxEntries int
	maxBytes   int64
	hits       atomic.Uint64
	misses     atomic.Uint64
}

func newPdfCache() *pdfCache {
	return newPdfCacheBounded(pdfCacheMaxEntries, pdfCacheMaxBytes)
}

// newPdfCacheBounded builds a cache with explicit bounds (test seams for
// the eviction logic; production always uses the package constants).
func newPdfCacheBounded(maxEntries int, maxBytes int64) *pdfCache {
	return &pdfCache{
		ll:         list.New(),
		entries:    make(map[pdfCacheKey]*list.Element),
		maxEntries: maxEntries,
		maxBytes:   maxBytes,
	}
}

// get returns the cached document and promotes it to most-recently-used.
func (c *pdfCache) get(key pdfCacheKey) (*PreparedDocument, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.entries[key]
	if !ok {
		c.misses.Add(1)
		return nil, false
	}
	c.ll.MoveToFront(el)
	c.hits.Add(1)
	return el.Value.(*pdfCacheEntry).doc, true
}

// put inserts (or refreshes) one entry and evicts least-recently-used
// entries until both the count and byte bounds hold.
func (c *pdfCache) put(key pdfCacheKey, doc *PreparedDocument) {
	size := int64(len(doc.PDF))
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.entries[key]; ok {
		entry := el.Value.(*pdfCacheEntry)
		c.bytes += size - entry.size
		entry.doc = doc
		entry.size = size
		c.ll.MoveToFront(el)
	} else {
		c.entries[key] = c.ll.PushFront(&pdfCacheEntry{key: key, doc: doc, size: size})
		c.bytes += size
	}
	for c.ll.Len() > 0 && (c.ll.Len() > c.maxEntries || c.bytes > c.maxBytes) {
		oldest := c.ll.Back()
		if oldest == nil {
			break
		}
		entry := c.ll.Remove(oldest).(*pdfCacheEntry)
		delete(c.entries, entry.key)
		c.bytes -= entry.size
	}
}

// inFlightCall is one shared render execution. done is closed after doc
// and err are final; waiters read them racily-safe through the channel's
// happens-before edge.
type inFlightCall struct {
	done chan struct{}
	doc  PreparedDocument
	err  error
}

// pdfRenderer combines the bounded PDF cache with single-flight dedupe of
// concurrent identical renders. renderExecutions counts completed render
// callback invocations (collapsed flights count once) — the observable for
// the single-flight tests and operational sanity.
type pdfRenderer struct {
	cache            *pdfCache
	mu               sync.Mutex
	inFlight         map[pdfCacheKey]*inFlightCall
	renderExecutions atomic.Uint64
}

func newPdfRenderer() *pdfRenderer {
	return &pdfRenderer{
		cache:    newPdfCache(),
		inFlight: make(map[pdfCacheKey]*inFlightCall),
	}
}

// render returns the document for key: from the cache when present,
// otherwise rendered exactly once for all concurrent callers. renderFn
// runs under the FIRST caller's context (end-to-end cancellation); its
// result is shared with every waiter, and only successful renders are
// cached — a failure reaches all current callers and the next request
// retries from scratch. The returned bool reports a cache hit.
func (p *pdfRenderer) render(ctx context.Context, key pdfCacheKey,
	renderFn func(context.Context) (PreparedDocument, error)) (PreparedDocument, bool, error) {
	if doc, ok := p.cache.get(key); ok {
		return *doc, true, nil
	}
	p.mu.Lock()
	if call, ok := p.inFlight[key]; ok {
		p.mu.Unlock()
		select {
		case <-call.done:
			return call.doc, false, call.err
		case <-ctx.Done():
			return PreparedDocument{}, false, ctx.Err()
		}
	}
	call := &inFlightCall{done: make(chan struct{})}
	p.inFlight[key] = call
	p.mu.Unlock()

	doc, err := renderFn(ctx)
	// Only canonical artifacts are cached: a render whose CONFIGURED
	// branding failed to load (fail-soft imageless) must never become the
	// long-lived cached result for its version — the next request retries
	// the branding load and, once the asset is reachable again, the
	// branded render is cached instead.
	if err == nil && !doc.BrandingDegraded {
		p.cache.put(key, &doc)
	}
	call.doc, call.err = doc, err
	p.renderExecutions.Add(1)

	p.mu.Lock()
	delete(p.inFlight, key)
	p.mu.Unlock()
	close(call.done)
	return doc, false, err
}
