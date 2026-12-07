// Copyright (c) 2026 developerasaad
// All rights reserved.

package authentication

import (
	"sync"
	"time"
)

// RateLimiter is a small in-memory fixed-window rate limiter. No Redis by
// design: one server instance, small user base, and process-local windows
// are sufficient for login/reset abuse protection. Entries are bounded and
// pruned so the map can never grow without limit.
type RateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	buckets map[string]bucket
}

type bucket struct {
	windowStart time.Time
	count       int
}

// NewRateLimiter allows limit events per window for each key.
func NewRateLimiter(limit int, window time.Duration) *RateLimiter {
	return &RateLimiter{limit: limit, window: window, buckets: make(map[string]bucket)}
}

// Allow consumes one event for the key and reports whether it is within
// the limit.
func (l *RateLimiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now()
	if len(l.buckets) > 10000 {
		l.prune(now)
	}

	b, ok := l.buckets[key]
	if !ok || now.Sub(b.windowStart) >= l.window {
		l.buckets[key] = bucket{windowStart: now, count: 1}
		return true
	}
	if b.count >= l.limit {
		return false
	}
	b.count++
	l.buckets[key] = b
	return true
}

// Reset clears the bucket for a key (used after a successful login: an
// authenticated user's earlier typo should not accumulate against them).
func (l *RateLimiter) Reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.buckets, key)
}

// prune drops expired buckets (called under the lock when the map grows
// large).
func (l *RateLimiter) prune(now time.Time) {
	for key, b := range l.buckets {
		if now.Sub(b.windowStart) >= l.window {
			delete(l.buckets, key)
		}
	}
}
