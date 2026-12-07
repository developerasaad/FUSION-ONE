// Copyright (c) 2026 developerasaad
// All rights reserved.

// Document render stage timings — the P1 (Phase 0) measurement instrument
// for the PDF pipeline: one structured log line per composition carrying
// per-stage durations, output size, and outcome. Pure timings and document
// identities only — never payloads, recipients, or secrets. Every method
// is nil-safe so uninstrumented callers (visual/parity harnesses, sample
// rendering) run with zero overhead.
package documents

import (
	"context"
	"log/slog"
	"time"
)

// stageTimings accumulates the wall-clock duration of every render stage
// for one document composition. The branding fetch happens inside the
// render closure (build* → loadBranding), so the reported renderMs is the
// NET layout/draw time (render closure minus the branding fetch window).
type stageTimings struct {
	kind        string
	id          string
	start       time.Time
	dbLoad      time.Duration
	model       time.Duration
	branding    time.Duration
	render      time.Duration
	serialize   time.Duration
	pdfBytes    int
	cacheHit    bool
	notModified bool
}

type stageTimingsKey struct{}

// newStageTimings starts collecting one composition's stage timings.
func newStageTimings(kind, id string) *stageTimings {
	return &stageTimings{kind: kind, id: id, start: time.Now()}
}

// withStageTimings attaches the collector to ctx so downstream render
// stages (branding fetch, layout, serialization) can record themselves.
func withStageTimings(ctx context.Context, t *stageTimings) context.Context {
	return context.WithValue(ctx, stageTimingsKey{}, t)
}

// stageTimingsFrom returns the collector attached to ctx (nil when absent).
func stageTimingsFrom(ctx context.Context) *stageTimings {
	if t, ok := ctx.Value(stageTimingsKey{}).(*stageTimings); ok {
		return t
	}
	return nil
}

func (t *stageTimings) addDBLoad(d time.Duration) {
	if t != nil {
		t.dbLoad += d
	}
}

func (t *stageTimings) addModel(d time.Duration) {
	if t != nil {
		t.model += d
	}
}

func (t *stageTimings) addBranding(d time.Duration) {
	if t != nil {
		t.branding += d
	}
}

func (t *stageTimings) addRender(d time.Duration) {
	if t != nil {
		t.render += d
	}
}

func (t *stageTimings) addSerialize(d time.Duration) {
	if t != nil {
		t.serialize += d
	}
}

func (t *stageTimings) setPDFBytes(n int) {
	if t != nil {
		t.pdfBytes = n
	}
}

// setCacheHit marks the composition as served from the generated-PDF
// cache (the render stages were skipped; dbLoad is the version-resolution
// snapshot round trip).
func (t *stageTimings) setCacheHit() {
	if t != nil {
		t.cacheHit = true
	}
}

// setNotModified marks the composition as a 304 Not Modified answer: the
// client's If-None-Match validator matched the freshly resolved current
// version, so neither rendering nor transfer happened.
func (t *stageTimings) setNotModified() {
	if t != nil {
		t.notModified = true
	}
}

// netRender returns the render closure duration minus the branding fetch
// window it contains (clamped at zero — pure layout/draw time).
func (t *stageTimings) netRender() time.Duration {
	if t.render > t.branding {
		return t.render - t.branding
	}
	return 0
}

// finish emits the one structured timings line for the composition.
func (t *stageTimings) finish(logger *slog.Logger, err error) {
	if t == nil || logger == nil {
		return
	}
	outcome := "rendered"
	switch {
	case err != nil:
		outcome = "failed"
	case t.notModified:
		outcome = "not_modified"
	case t.cacheHit:
		outcome = "cache_hit"
	}
	logger.Info("Document composition timings",
		"kind", t.kind,
		"documentId", t.id,
		"outcome", outcome,
		"dbLoadMs", t.dbLoad.Milliseconds(),
		"modelMs", t.model.Milliseconds(),
		"brandingMs", t.branding.Milliseconds(),
		"renderMs", t.netRender().Milliseconds(),
		"serializeMs", t.serialize.Milliseconds(),
		"pdfBytes", t.pdfBytes,
		"totalMs", time.Since(t.start).Milliseconds())
}
