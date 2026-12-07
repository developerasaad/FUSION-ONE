// Copyright (c) 2026 developerasaad
// All rights reserved.

package sse

import (
	"bufio"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestFormatEventWireFormat(t *testing.T) {
	got := formatEvent("status", []byte(`{"jobId":"j1","status":"pending"}`))
	want := "event: status\ndata: {\"jobId\":\"j1\",\"status\":\"pending\"}\n\n"
	if got != want {
		t.Fatalf("formatEvent = %q, want %q", got, want)
	}
}

func TestFormatEventRejectsMultilineData(t *testing.T) {
	got := formatEvent("status", []byte("{\n\"a\":1}"))
	if !strings.Contains(got, "sse_format_invalid") {
		t.Fatalf("multiline data must produce the safe placeholder event, got %q", got)
	}
}

func TestFormatEventEmptyNameDefaults(t *testing.T) {
	got := formatEvent("", []byte(`{}`))
	if !strings.HasPrefix(got, "event: message\n") {
		t.Fatalf("empty event name must default to message, got %q", got)
	}
}

func TestRegistryCapacityAndRelease(t *testing.T) {
	reg := NewRegistry(2)
	release1, err := reg.acquire()
	if err != nil {
		t.Fatalf("acquire 1: %v", err)
	}
	release2, err := reg.acquire()
	if err != nil {
		t.Fatalf("acquire 2: %v", err)
	}
	if _, err := reg.acquire(); err != ErrCapacity {
		t.Fatalf("acquire 3 must hit capacity, got %v", err)
	}
	release1()
	if reg.Active() != 1 {
		t.Fatalf("active after one release = %d, want 1", reg.Active())
	}
	next, err := reg.acquire()
	if err != nil {
		t.Fatalf("acquire after release: %v", err)
	}
	next()
	release2()
	if reg.Active() != 0 {
		t.Fatalf("active after all releases = %d, want 0", reg.Active())
	}
}

func TestRegistryCloseEndsStreamsAndRejectsNew(t *testing.T) {
	reg := NewRegistry(1)
	release, err := reg.acquire()
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	done := reg.doneCh()
	reg.Close()
	select {
	case <-done:
	default:
		t.Fatal("Close must fire the done channel")
	}
	reg.Close() // idempotent
	if _, err := reg.acquire(); err != ErrClosed {
		t.Fatalf("acquire after Close must fail with ErrClosed, got %v", err)
	}
	release()
	if !reg.Closed() {
		t.Fatal("Closed must report true after Close")
	}
}

// streamHandler serves one SSE connection: the initial event, then one
// keepalive every 10 ms, ending when the stream's Done fires. Capacity and
// shutdown rejections are valid outcomes (answered 503), not errors.
func streamHandler(t testing.TB, reg *Registry) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		stream, err := Begin(w, reg)
		if err != nil {
			if err == ErrCapacity || err == ErrClosed {
				http.Error(w, "Stream capacity unavailable", http.StatusServiceUnavailable)
			} else {
				t.Errorf("Begin: %v", err)
			}
			return
		}
		defer stream.Finish()
		if err := stream.WriteEvent("status", []byte(`{"jobId":"j1","status":"pending"}`)); err != nil {
			return
		}
		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case <-stream.Done():
				return
			case <-ticker.C:
				if err := stream.WriteKeepalive(time.Duration(0)); err != nil {
					return
				}
			}
		}
	}
}

func TestStreamEndToEndThroughHTTP(t *testing.T) {
	reg := NewRegistry(0)
	server := httptest.NewServer(streamHandler(t, reg))
	defer server.Close()

	resp, err := server.Client().Get(server.URL)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("content type = %q", ct)
	}

	// A watchdog bounds every read phase: if the server stops sending (a
	// regression), the body close makes the reads error out instead of
	// hanging the test until the package timeout.
	watchdog := time.AfterFunc(5*time.Second, func() { resp.Body.Close() })
	defer watchdog.Stop()

	// Read the first frames: ": connected", the status event, then a
	// keepalive comment.
	reader := bufio.NewReader(resp.Body)
	lines := []string{}
	for len(lines) < 4 {
		line, err := reader.ReadString('\n')
		if err != nil {
			break
		}
		trimmed := strings.TrimRight(line, "\n")
		if trimmed != "" {
			lines = append(lines, trimmed)
		}
	}
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, ": connected") {
		t.Fatalf("missing connected comment: %q", joined)
	}
	if !strings.Contains(joined, "event: status") {
		t.Fatalf("missing status event: %q", joined)
	}
	if !strings.Contains(joined, `data: {"jobId":"j1","status":"pending"}`) {
		t.Fatalf("missing status payload: %q", joined)
	}
	if !strings.Contains(joined, ": keepalive") {
		t.Fatalf("missing keepalive: %q", joined)
	}

	// Registry Close must end the handler (the stream's Done fires) and
	// therefore close the connection.
	watchdog.Reset(5 * time.Second)
	reg.Close()
	_, _ = io.Copy(io.Discard, resp.Body) // returns once the server closes
	if reg.Active() != 0 {
		t.Fatalf("active streams after close+drain = %d, want 0", reg.Active())
	}
}

func TestBeginRejectsWhenFull(t *testing.T) {
	reg := NewRegistry(1)
	release, err := reg.acquire()
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	defer release()

	rec := httptest.NewRecorder()
	if _, err := Begin(rec, reg); err != ErrCapacity {
		t.Fatalf("Begin must reject with ErrCapacity, got %v", err)
	}
	if rec.Body.Len() != 0 {
		t.Fatalf("no response bytes must be written on rejection, got %q", rec.Body.String())
	}
}

func TestBeginRejectsWhenClosed(t *testing.T) {
	reg := NewRegistry(0)
	reg.Close()
	rec := httptest.NewRecorder()
	if _, err := Begin(rec, reg); err != ErrClosed {
		t.Fatalf("Begin must reject with ErrClosed, got %v", err)
	}
}

func TestConcurrentStreamsRemainBounded(t *testing.T) {
	reg := NewRegistry(8)
	server := httptest.NewServer(streamHandler(t, reg))
	defer server.Close()

	var wg sync.WaitGroup
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp, err := server.Client().Get(server.URL)
			if err != nil {
				return // capacity rejection is a valid outcome
			}
			resp.Body.Close()
		}()
	}
	// Give connections a moment to open, then shut down.
	time.Sleep(100 * time.Millisecond)
	if reg.Active() > 8 {
		t.Fatalf("active streams exceeded bound: %d", reg.Active())
	}
	reg.Close()
	wg.Wait()
	if reg.Active() != 0 {
		t.Fatalf("active after shutdown = %d, want 0", reg.Active())
	}
}
