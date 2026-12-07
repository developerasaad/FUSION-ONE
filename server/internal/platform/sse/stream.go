// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package sse is the server's reusable server-sent-events transport.
//
// It owns the transport/lifecycle behavior of one authenticated SSE
// connection — standards-compliant event formatting, flushing, per-write
// deadlines, proxy keepalives, bounded capacity, and a clean shutdown path —
// and nothing else. Business semantics (what a stream observes and when it
// may finish) belong to the domain handlers that use it.
//
// A Stream is used by exactly ONE goroutine (the HTTP handler that serves
// the connection); the Registry's close signal is the only cross-goroutine
// interaction. PostgreSQL remains the durable source of truth: a stream
// carries observations of committed state, never durable state itself.
package sse

import (
	"net/http"
	"sync/atomic"
	"time"
)

// DefaultWriteTimeout bounds ONE write to a client. A client that stopped
// draining its connection gets a write error within this budget, which ends
// its stream — no slow or half-open client can pin a handler or its
// connection indefinitely.
const DefaultWriteTimeout = 15 * time.Second

// Stream is one open text/event-stream connection. Events are written by
// the owning handler goroutine; Finish releases the Registry slot.
type Stream struct {
	w            http.ResponseWriter
	ctrl         *http.ResponseController
	done         <-chan struct{}
	release      func()
	writeTimeout time.Duration
	lastWrite    atomic.Int64 // unix nanos of the last successful write
	finished     atomic.Bool
}

// Begin starts the stream: it acquires a Registry slot, writes the SSE
// response headers with an immediate flush, and returns the Stream the
// handler writes events to. The returned error is one of ErrClosed /
// ErrCapacity (the caller answers with an appropriate HTTP error; no
// response bytes have been written in that case) or a write failure on the
// very first flush (treat as a client that is already gone).
func Begin(w http.ResponseWriter, registry *Registry) (*Stream, error) {
	release, err := registry.acquire()
	if err != nil {
		return nil, err
	}

	header := w.Header()
	header.Set("Content-Type", "text/event-stream; charset=utf-8")
	header.Set("Cache-Control", "no-cache")
	// Explicit no-buffering hint for nginx-style reverse proxies; harmless
	// elsewhere. Events are flushed individually regardless.
	header.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	stream := &Stream{
		w:            w,
		ctrl:         http.NewResponseController(w),
		done:         registry.doneCh(),
		release:      release,
		writeTimeout: DefaultWriteTimeout,
	}
	stream.lastWrite.Store(time.Now().UnixNano())

	// Establish the connection with an immediate flush so the client (and
	// any proxy) sees the stream headers without waiting for the first event.
	if err := stream.write(": connected\n\n"); err != nil {
		stream.Finish()
		return nil, err
	}
	return stream, nil
}

// Done is closed when the Registry shuts down; the owning handler selects
// on it (alongside the request context) so graceful shutdown ends streams.
func (s *Stream) Done() <-chan struct{} { return s.done }

// WriteEvent writes one named SSE event with JSON data. A write error means
// the client is gone (or cannot drain its buffer within the write timeout):
// the handler must return and let the deferred Finish release the slot.
func (s *Stream) WriteEvent(name string, data []byte) error {
	return s.write(formatEvent(name, data))
}

// WriteKeepalive writes an SSE comment line when more than interval has
// passed since the last successful write, and does nothing otherwise.
// Comments keep idle connections alive through proxies without carrying any
// semantic event. The handler calls this on its observation ticks.
func (s *Stream) WriteKeepalive(interval time.Duration) error {
	if time.Since(time.Unix(0, s.lastWrite.Load())) < interval {
		return nil
	}
	return s.write(": keepalive\n\n")
}

// Finish releases the Registry slot. Safe to call more than once (the
// handler's deferred call may follow an early internal Finish).
func (s *Stream) Finish() {
	if s.finished.CompareAndSwap(false, true) {
		s.release()
	}
}

// write sets a fresh write deadline, writes the payload, flushes, and
// records the success timestamp.
func (s *Stream) write(payload string) error {
	if s.finished.Load() {
		return ErrClosed
	}
	// A per-write deadline overrides the server-wide WriteTimeout for this
	// connection. A failure to set it (a wrapped writer chain without
	// Unwrap support) is not fatal: the server-wide deadline still bounds
	// the write.
	_ = s.ctrl.SetWriteDeadline(time.Now().Add(s.writeTimeout))
	if _, err := s.w.Write([]byte(payload)); err != nil {
		return err
	}
	if err := s.ctrl.Flush(); err != nil {
		return err
	}
	s.lastWrite.Store(time.Now().UnixNano())
	return nil
}

// formatEvent renders one event exactly as the SSE wire format requires:
//
//	event: <name>
//	data: <data>
//
// The data MUST be a single-line JSON document (the only producer is the
// domain handler marshaling a struct); newlines inside would terminate the
// data field early, so they are replaced with a safe placeholder event
// rather than corrupted silently.
func formatEvent(name string, data []byte) string {
	if name == "" {
		name = "message"
	}
	for _, b := range data {
		if b == '\n' || b == '\r' {
			return "event: sse_format_invalid\ndata: {\"error\":\"event data must be single-line\"}\n\n"
		}
	}
	return "event: " + name + "\ndata: " + string(data) + "\n\n"
}
