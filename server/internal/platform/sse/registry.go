// Copyright (c) 2026 developerasaad
// All rights reserved.

// The SSE stream registry — bounded capacity and a coordinated shutdown
// path. One Registry per server process; every SSE route shares it.
package sse

import (
	"errors"
	"sync"
)

// DefaultMaxStreams is the process-wide bound on concurrently open SSE
// connections. Generous for the manual-send feedback use case (one stream
// per in-flight manual send) while keeping worst-case resource use explicit.
const DefaultMaxStreams = 64

// ErrClosed is returned by Begin once the Registry was closed for shutdown
// (or was constructed with a non-positive capacity). No response bytes have
// been written when it is returned.
var ErrClosed = errors.New("sse: registry closed")

// ErrCapacity is returned by Begin when the maximum number of concurrent
// streams is already open. No response bytes have been written when it is
// returned; callers should answer with a semantic 503.
var ErrCapacity = errors.New("sse: stream capacity reached")

// Registry bounds the number of concurrently open SSE streams and closes
// them all on shutdown. Close makes every open Stream's Done channel fire
// so the owning handlers return promptly; the HTTP server's Shutdown then
// completes without waiting on open event loops.
type Registry struct {
	maxStreams int

	mu     sync.Mutex
	active int
	closed bool
	done   chan struct{}
}

// NewRegistry creates a Registry with the given concurrent-stream bound
// (DefaultMaxStreams when maxStreams <= 0).
func NewRegistry(maxStreams int) *Registry {
	if maxStreams <= 0 {
		maxStreams = DefaultMaxStreams
	}
	return &Registry{maxStreams: maxStreams, done: make(chan struct{})}
}

// acquire reserves one stream slot. The returned release function must be
// called exactly once when the stream ends (Stream.Finish does).
func (r *Registry) acquire() (release func(), err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return nil, ErrClosed
	}
	if r.active >= r.maxStreams {
		return nil, ErrCapacity
	}
	r.active++
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.active > 0 {
			r.active--
		}
	}, nil
}

// doneCh exposes the shutdown broadcast channel (closed by Close).
func (r *Registry) doneCh() <-chan struct{} {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.done
}

// Close shuts the registry down: every open stream's Done channel fires, so
// handlers end their event loops and release their slots. Idempotent.
func (r *Registry) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return
	}
	r.closed = true
	close(r.done)
}

// Closed reports whether the registry was shut down.
func (r *Registry) Closed() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closed
}

// Active returns the number of currently open streams (observability for
// shutdown logging and tests).
func (r *Registry) Active() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.active
}
