// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package objectstorage is the provider-neutral object-storage boundary:
// the ONLY capability surface business domains may use for object
// persistence. The provider adapter is Cloudflare R2; no provider
// concept — bucket names aside — leaks above this line, and the browser
// never receives storage credentials.
//
// Semantics:
//
//   - Put is CREATE-ONLY: it fails with ErrObjectExists when the key is
//     already present. Every runtime upload uses a fresh immutable key, so
//     create-only is both the security property (immutability enforced at
//     the storage layer) and the compatibility property (the transitional
//     Supabase adapter has no overwrite). One-time migration tooling that
//     must tolerate re-runs checks Head first.
//   - Get/Head fail with ErrObjectNotFound for missing objects.
//   - Delete is idempotent (a missing object is an acceptable outcome);
//     runtime callers use it for compensation only.
//   - PresignGet yields a short-lived URL for a private object. It is a
//     PURE COMPUTATION on the active provider — it NEVER proves the
//     object exists (signing performs no remote call). Callers that need
//     an existence guarantee must Head first and presign only the
//     known-present object. The URL is transient and must never be
//     persisted or logged.
//   - PublicURL resolves the browser-facing URL for an object in the
//     PUBLIC bucket ("" when the public base is unconfigured). It is a
//     pure computation, never a network call.
package objectstorage

import (
	"context"
	"errors"
	"time"
)

// Sentinel errors every implementation must surface through errors.Is.
var (
	// ErrObjectNotFound is returned by Get and Head when the object does not
	// exist in the bucket. PresignGet never performs an existence check
	// (pure computation) — Head first when existence matters.
	ErrObjectNotFound = errors.New("object not found")

	// ErrObjectExists is returned by Put when the key is already present
	// (immutable-key enforcement).
	ErrObjectExists = errors.New("object already exists")
)

// ObjectInfo is the metadata Head returns for one stored object.
type ObjectInfo struct {
	Key  string
	Size int64
	ETag string // provider checksum token (hex digest, quotes stripped)
}

// Location addresses one object namespace: the physical bucket plus an
// optional key prefix. Wiring constructs the provider-specific locations
// once (R2: one bucket with namespaces; transitional Supabase: one bucket
// per namespace); domains only ever hold a Location, so no provider
// concept leaks into business code.
type Location struct {
	Bucket string
	Prefix string // "" = keys are used as-is
}

// Key derives the full object key for one business key.
func (l Location) Key(objectKey string) string {
	return l.Prefix + objectKey
}

// Storage is the object-storage boundary. One active implementation serves
// the whole process; safe for concurrent use.
type Storage interface {
	// Configured reports whether object storage is available. Domains fail
	// closed when it is not.
	Configured() bool

	// Put stores a NEW object (create-only; see package doc).
	Put(ctx context.Context, bucket, key string, data []byte, contentType string) error

	// Get fetches one object's bytes.
	Get(ctx context.Context, bucket, key string) ([]byte, error)

	// Head fetches one object's metadata without its bytes.
	Head(ctx context.Context, bucket, key string) (ObjectInfo, error)

	// Delete removes one object (idempotent, compensation-only).
	Delete(ctx context.Context, bucket, key string) error

	// PresignGet yields a short-lived GET URL for a private object. Pure
	// computation — no existence check; Head first when that matters.
	PresignGet(ctx context.Context, bucket, key string, ttl time.Duration) (string, error)

	// PublicURL resolves the public URL for an object in the public bucket
	// ("" when unconfigured). Only meaningful for public buckets.
	PublicURL(bucket, key string) string
}
