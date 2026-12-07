// Copyright (c) 2026 developerasaad
// All rights reserved.

// R2 client contract tests against a deterministic fake S3 server. The
// fake re-derives the SigV4 signature from the bytes it actually receives
// (method, path, headers, payload hash), so a passing test proves the
// client signs exactly what it sends — the provider contract minus the
// live endpoint. No real credentials are used or required.
package objectstorage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// fakeS3 is a minimal in-memory S3-compatible server that VERIFIES the
// SigV4 Authorization header of every request it accepts.
type fakeS3 struct {
	t *testing.T

	accessKeyID string
	secretKey   string

	mu       sync.Mutex
	objects  map[string][]byte // "bucket/key" → bytes
	sizes    map[string]int64  // "bucket/key" → size (for HEAD)
	types    map[string]string // "bucket/key" → content type
	failNext map[string]int    // method → status (scripted failure)

	muSeen         sync.Mutex
	lastAuth       string
	sawCT          string
	sawIfNoneMatch string
}

func newFakeS3(t *testing.T) *fakeS3 {
	t.Helper()
	return &fakeS3{
		t:           t,
		accessKeyID: "test-access-key",
		secretKey:   "test-secret-key",
		objects:     make(map[string][]byte),
		sizes:       make(map[string]int64),
		types:       make(map[string]string),
		failNext:    make(map[string]int),
	}
}

// verifySignature re-derives the expected signature for the received
// request and compares it with the client's. Any mismatch is a test
// failure — the client must sign exactly what goes on the wire.
func (f *fakeS3) verifySignature(r *http.Request, payload []byte) bool {
	f.t.Helper()
	auth := r.Header.Get("Authorization")
	f.muSeen.Lock()
	f.lastAuth = auth
	f.muSeen.Unlock()
	if auth == "" {
		f.t.Errorf("request to %s carried no Authorization header", r.URL.Path)
		return false
	}
	// Authorization: AWS4-HMAC-SHA256 Credential=<id>/<scope>, SignedHeaders=..., Signature=...
	parts := strings.Split(auth, ", ")
	if len(parts) != 3 || !strings.HasPrefix(parts[0], "AWS4-HMAC-SHA256 Credential=") {
		f.t.Errorf("malformed Authorization header: %q", auth)
		return false
	}
	credential := strings.TrimPrefix(parts[0], "AWS4-HMAC-SHA256 Credential=")
	scope := credential[strings.IndexByte(credential, '/')+1:]
	signedHeaders := strings.TrimPrefix(parts[1], "SignedHeaders=")
	clientSignature := strings.TrimPrefix(parts[2], "Signature=")

	// Rebuild the canonical request from the wire bytes.
	body, err := io.ReadAll(r.Body)
	if err != nil {
		f.t.Fatalf("fake read body: %v", err)
	}
	r.Body = io.NopCloser(strings.NewReader(string(body)))
	payloadHash := r.Header.Get("x-amz-content-sha256")
	if payloadHash == "" {
		payloadHash = emptyPayloadHash
	}
	if len(body) > 0 {
		sum := sha256.Sum256(body)
		if payloadHash != hex.EncodeToString(sum[:]) {
			f.t.Errorf("payload hash header does not match the transmitted body")
			return false
		}
	}

	names := strings.Split(signedHeaders, ";")
	headers := map[string]string{}
	for _, name := range names {
		switch name {
		case "host":
			headers[name] = r.Host
		default:
			headers[name] = r.Header.Get(name)
		}
	}
	canonicalRequest := strings.Join([]string{
		r.Method,
		r.URL.EscapedPath(),
		"", // no query on direct calls
		canonicalHeadersValue(headers, names),
		signedHeaders,
		payloadHash,
	}, "\n")

	amzDate := r.Header.Get("x-amz-date")
	sts := stringToSign(amzDate, scope, canonicalRequest)
	date := amzDate[:8]
	region := strings.Split(scope, "/")[1]
	expected := hex.EncodeToString(hmacSHA256(sigV4SigningKey(f.secretKey, date, region, "s3"), []byte(sts)))
	if expected != clientSignature {
		f.t.Errorf("signature mismatch for %s %s:\n client %s\nserver %s", r.Method, r.URL.Path, clientSignature, expected)
		return false
	}
	return true
}

func (f *fakeS3) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		if status, ok := f.failNext[r.Method]; ok {
			delete(f.failNext, r.Method)
			f.mu.Unlock()
			w.WriteHeader(status)
			w.Write([]byte(`{"error":{"code":"InternalError"}}`))
			return
		}
		f.mu.Unlock()

		key := strings.TrimPrefix(r.URL.Path, "/")
		if !f.verifySignature(r, nil) {
			w.WriteHeader(http.StatusForbidden)
			return
		}

		switch r.Method {
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			f.muSeen.Lock()
			f.sawCT = r.Header.Get("Content-Type")
			f.sawIfNoneMatch = r.Header.Get("If-None-Match")
			f.muSeen.Unlock()
			f.mu.Lock()
			if r.Header.Get("If-None-Match") == "*" {
				if _, exists := f.objects[key]; exists {
					f.mu.Unlock()
					w.WriteHeader(http.StatusPreconditionFailed)
					w.Write([]byte(`{"code":"PreconditionFailed"}`))
					return
				}
			}
			f.objects[key] = body
			f.sizes[key] = int64(len(body))
			f.types[key] = r.Header.Get("Content-Type")
			f.mu.Unlock()
			w.Header().Set("ETag", `"`+sha256Hex(body)+`"`)
			w.WriteHeader(http.StatusOK)

		case http.MethodGet:
			f.mu.Lock()
			data, exists := f.objects[key]
			f.mu.Unlock()
			if !exists {
				w.WriteHeader(http.StatusNotFound)
				w.Write([]byte(`<Error><Code>NoSuchKey</Code></Error>`))
				return
			}
			w.Header().Set("ETag", `"`+sha256Hex(data)+`"`)
			w.WriteHeader(http.StatusOK)
			w.Write(data)

		case http.MethodHead:
			f.mu.Lock()
			data, exists := f.objects[key]
			f.mu.Unlock()
			if !exists {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("ETag", `"`+sha256Hex(data)+`"`)
			w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
			w.WriteHeader(http.StatusOK)

		case http.MethodDelete:
			f.mu.Lock()
			delete(f.objects, key)
			delete(f.sizes, key)
			delete(f.types, key)
			f.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)

		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	})
}

// start launches the fake and returns a client pointed at it.
func (f *fakeS3) start(t *testing.T) (*R2Client, *httptest.Server) {
	t.Helper()
	server := httptest.NewServer(f.handler())
	t.Cleanup(server.Close)
	cfg := R2Config{
		AccountID:       "test-account",
		AccessKeyID:     f.accessKeyID,
		SecretAccessKey: f.secretKey,
		PublicBucket:    "fusionone-assets",
		PrivateBucket:   "fusionone-private",
		PublicBaseURL:   "https://asset.example.test",
		Endpoint:        server.URL,
	}
	return NewR2Client(cfg), server
}

func TestR2PutGetHeadDeleteRoundtrip(t *testing.T) {
	fake := newFakeS3(t)
	client, _ := fake.start(t)
	ctx := context.Background()

	if err := client.Put(ctx, "fusionone-private", "party-documents/p1/d1", []byte("cipher-bytes"), "application/octet-stream"); err != nil {
		t.Fatalf("put: %v", err)
	}
	if fake.sawCT != "application/octet-stream" {
		t.Fatalf("content type not transmitted: %q", fake.sawCT)
	}
	data, err := client.Get(ctx, "fusionone-private", "party-documents/p1/d1")
	if err != nil || string(data) != "cipher-bytes" {
		t.Fatalf("get: %v %q", err, data)
	}
	info, err := client.Head(ctx, "fusionone-private", "party-documents/p1/d1")
	if err != nil || info.Size != int64(len("cipher-bytes")) || info.ETag == "" {
		t.Fatalf("head: %+v %v", info, err)
	}
	if err := client.Delete(ctx, "fusionone-private", "party-documents/p1/d1"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	// Delete is idempotent.
	if err := client.Delete(ctx, "fusionone-private", "party-documents/p1/d1"); err != nil {
		t.Fatalf("idempotent delete: %v", err)
	}
	if _, err := client.Get(ctx, "fusionone-private", "party-documents/p1/d1"); !hasSentinel(err, ErrObjectNotFound) {
		t.Fatalf("get after delete must be ErrObjectNotFound, got %v", err)
	}
}

func TestR2PutExistingKeyFailsWithObjectExists(t *testing.T) {
	fake := newFakeS3(t)
	client, _ := fake.start(t)
	ctx := context.Background()

	if err := client.Put(ctx, "fusionone-assets", "store/branding/logo/a.png", []byte("one"), "image/png"); err != nil {
		t.Fatalf("first put: %v", err)
	}
	if fake.sawIfNoneMatch != "*" {
		t.Fatalf("put must send If-None-Match: * (create-only), saw %q", fake.sawIfNoneMatch)
	}
	err := client.Put(ctx, "fusionone-assets", "store/branding/logo/a.png", []byte("two"), "image/png")
	if !hasSentinel(err, ErrObjectExists) {
		t.Fatalf("second put must be ErrObjectExists, got %v", err)
	}
	if appErr := apperrors.As(err); appErr == nil || appErr.Code != "STORAGE_OBJECT_EXISTS" {
		t.Fatalf("error must carry STORAGE_OBJECT_EXISTS, got %v", err)
	}
	// The stored value is unchanged (create-only, not overwrite).
	data, err := client.Get(ctx, "fusionone-assets", "store/branding/logo/a.png")
	if err != nil || string(data) != "one" {
		t.Fatalf("immutable key was overwritten: %q %v", data, err)
	}
}

func TestR2MissingObjectSemantics(t *testing.T) {
	fake := newFakeS3(t)
	client, _ := fake.start(t)
	ctx := context.Background()

	if _, err := client.Get(ctx, "b", "missing"); !hasSentinel(err, ErrObjectNotFound) {
		t.Fatalf("get missing: %v", err)
	}
	if _, err := client.Head(ctx, "b", "missing"); !hasSentinel(err, ErrObjectNotFound) {
		t.Fatalf("head missing: %v", err)
	}
}

func TestR2ProviderFailureMapsToStorageUnavailable(t *testing.T) {
	fake := newFakeS3(t)
	client, _ := fake.start(t)
	ctx := context.Background()

	fake.mu.Lock()
	fake.failNext[http.MethodGet] = http.StatusInternalServerError
	fake.mu.Unlock()
	_, err := client.Get(ctx, "b", "k")
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "STORAGE_UNAVAILABLE" {
		t.Fatalf("provider 5xx must map to STORAGE_UNAVAILABLE, got %v", err)
	}
}

func TestR2UnconfiguredClientFailsClosed(t *testing.T) {
	client := NewR2Client(R2Config{AccountID: "acct"}) // no keys
	ctx := context.Background()
	if client.Configured() {
		t.Fatal("client without keys must not be Configured")
	}
	check := func(op string, err error) {
		if appErr := apperrors.As(err); appErr == nil || appErr.Code != "DOCUMENTS_NOT_CONFIGURED" {
			t.Fatalf("%s on unconfigured client: %v", op, err)
		}
	}
	check("put", client.Put(ctx, "b", "k", []byte("x"), "text/plain"))
	if _, err := client.Get(ctx, "b", "k"); err == nil {
		t.Fatal("get must fail closed")
	}
	if _, err := client.Head(ctx, "b", "k"); err == nil {
		t.Fatal("head must fail closed")
	}
	check("delete", client.Delete(ctx, "b", "k"))
	if _, err := client.PresignGet(ctx, "b", "k", time.Minute); err == nil {
		t.Fatal("presign must fail closed")
	}
}

func TestR2PublicURL(t *testing.T) {
	fake := newFakeS3(t)
	client, _ := fake.start(t)
	got := client.PublicURL("fusionone-assets", "store/branding/logo/abc.png")
	if got != "https://asset.example.test/store/branding/logo/abc.png" {
		t.Fatalf("public url: %q", got)
	}
	if client.PublicURL("fusionone-assets", "a b.png") != "https://asset.example.test/a%20b.png" {
		t.Fatalf("public url encoding wrong")
	}
	bare := NewR2Client(R2Config{AccountID: "a", AccessKeyID: "k", SecretAccessKey: "s"})
	if bare.PublicURL("fusionone-assets", "k") != "" {
		t.Fatal("unconfigured public base must yield empty URL")
	}
}

func TestR2PresignGetServesThroughSignatureVerifiedURL(t *testing.T) {
	fake := newFakeS3(t)
	client, server := fake.start(t)
	ctx := context.Background()

	if err := client.Put(ctx, "fusionone-private", "payment-qr/qr-1.png", []byte("png-bytes"), "image/png"); err != nil {
		t.Fatalf("put: %v", err)
	}
	urlStr, err := client.PresignGet(ctx, "fusionone-private", "payment-qr/qr-1.png", 5*time.Minute)
	if err != nil {
		t.Fatalf("presign: %v", err)
	}
	if !strings.HasPrefix(urlStr, server.URL+"/fusionone-private/payment-qr/qr-1.png?") {
		t.Fatalf("presign url host/path wrong: %q", urlStr)
	}

	// The presigned URL must pass a full server-side SigV4 verification.
	presignVerified := false
	verifying := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Presign verification: recompute from query parameters.
		q := r.URL.Query()
		if q.Get("X-Amz-Algorithm") != sigV4Algorithm {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		credential := q.Get("X-Amz-Credential")
		scope := credential[strings.IndexByte(credential, '/')+1:]
		params := map[string]string{
			"X-Amz-Algorithm":     q.Get("X-Amz-Algorithm"),
			"X-Amz-Credential":    q.Get("X-Amz-Credential"),
			"X-Amz-Date":          q.Get("X-Amz-Date"),
			"X-Amz-Expires":       q.Get("X-Amz-Expires"),
			"X-Amz-SignedHeaders": q.Get("X-Amz-SignedHeaders"),
		}
		canonicalRequest := strings.Join([]string{
			http.MethodGet,
			r.URL.EscapedPath(),
			canonicalQueryString(params),
			"host:" + r.Host + "\n",
			"host",
			unsignedPayload, // R2 requirement: the literal marker, not the empty hash
		}, "\n")
		amzDate := q.Get("X-Amz-Date")
		sts := stringToSign(amzDate, scope, canonicalRequest)
		date := amzDate[:8]
		region := strings.Split(scope, "/")[1]
		expected := hex.EncodeToString(hmacSHA256(sigV4SigningKey(fake.secretKey, date, region, "s3"), []byte(sts)))
		if expected != q.Get("X-Amz-Signature") {
			fake.t.Errorf("presigned signature mismatch: got %s want %s", q.Get("X-Amz-Signature"), expected)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		presignVerified = true
		// Serve the object directly: a presigned request carries no
		// Authorization header, so the ordinary header-verification
		// handler must be bypassed for this path.
		fake.mu.Lock()
		data, exists := fake.objects[strings.TrimPrefix(r.URL.Path, "/")]
		fake.mu.Unlock()
		if !exists {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(http.StatusOK)
		w.Write(data)
	})
	server.Config.Handler = verifying

	resp, err := http.Get(urlStr)
	if err != nil {
		t.Fatalf("presigned fetch: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(body) != "png-bytes" {
		t.Fatalf("presigned fetch failed: %d %q", resp.StatusCode, body)
	}
	if !presignVerified {
		t.Fatal("presign signature was never verified server-side")
	}

	// TTL bounds.
	if _, err := client.PresignGet(ctx, "b", "k", 500*time.Millisecond); err == nil {
		t.Fatal("sub-second ttl must be rejected")
	}
	if _, err := client.PresignGet(ctx, "b", "k", 8*24*time.Hour); err == nil {
		t.Fatal("over-7-day ttl must be rejected")
	}
}

func TestR2TransportFailureMapsToUnavailable(t *testing.T) {
	// Point at a closed port: the transport error must normalize to
	// STORAGE_UNAVAILABLE without leaking the secret.
	client := NewR2Client(R2Config{
		AccountID:       "a",
		AccessKeyID:     "k",
		SecretAccessKey: "SUPER-SECRET",
		Endpoint:        "http://127.0.0.1:1",
		RequestTimeout:  2 * time.Second,
	})
	_, err := client.Get(context.Background(), "b", "k")
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "STORAGE_UNAVAILABLE" {
		t.Fatalf("transport failure must map to STORAGE_UNAVAILABLE, got %v", err)
	}
	if strings.Contains(err.Error(), "SUPER-SECRET") {
		t.Fatal("secret leaked through error chain")
	}
}

func TestParseObjectKeyFromURL(t *testing.T) {
	bucket, key, ok := ParseObjectKeyFromURL("https://acct.r2.cloudflarestorage.com/fusionone-private/party-documents/p/d")
	if !ok || bucket != "fusionone-private" || key != "party-documents/p/d" {
		t.Fatalf("parse: %q %q %v", bucket, key, ok)
	}
	if _, _, ok := ParseObjectKeyFromURL("https://host.only/"); ok {
		t.Fatal("no-key URL must not parse")
	}
	if _, _, ok := ParseObjectKeyFromURL("https://host.only/bucketonly"); ok {
		t.Fatal("bucket-only URL must not parse")
	}
}

// hasSentinel reports whether err (or its app-error cause chain) carries
// the sentinel.
func hasSentinel(err error, sentinel error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, sentinel) {
		return true
	}
	if appErr := apperrors.As(err); appErr != nil {
		return errors.Is(appErr.Unwrap(), sentinel)
	}
	return false
}
