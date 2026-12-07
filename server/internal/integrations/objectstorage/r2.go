// Copyright (c) 2026 developerasaad
// All rights reserved.

// Cloudflare R2 implementation of the object-storage boundary, speaking
// R2's S3-compatible API with SigV4 request signing (sigv4.go). The client
// owns endpoint/auth configuration, request/response serialization,
// provider timeouts, and provider error normalization. It knows nothing
// about business objects — only bucket, key, bytes, and metadata.
//
// Endpoint topology: https://<account-id>.r2.cloudflarestorage.com with
// path-style URLs (/{bucket}/{key}). Conditional creates use the S3
// If-None-Match: * conditional put (R2 returns 412 on an existing key).
package objectstorage

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// DefaultPublicBucket and DefaultPrivateBucket are the operator-provided
// FUSION ONE buckets.
const (
	DefaultPublicBucket  = "fusionone-assets"
	DefaultPrivateBucket = "fusionone-private"
)

// R2Config is the R2 provider configuration snapshot (the environment is
// the only configuration authority).
type R2Config struct {
	// AccountID selects the R2 endpoint host
	// (<account>.r2.cloudflarestorage.com).
	AccountID string

	// AccessKeyID and SecretAccessKey are the R2 API token credentials.
	// Server-side only; never logged, never sent to the browser.
	AccessKeyID     string
	SecretAccessKey string

	// PublicBucket holds public store assets (default fusionone-assets).
	PublicBucket string

	// PrivateBucket holds private objects (default fusionone-private).
	PrivateBucket string

	// PublicBaseURL is the browser-facing base URL of the public bucket
	// (custom domain, e.g. https://asset-fusionone.fusiongadgets.in).
	// PublicURL joins it with the object key.
	PublicBaseURL string

	// Endpoint overrides the account-derived S3 endpoint (tests and
	// deployment variants). Empty → https://<account>.r2.cloudflarestorage.com.
	Endpoint string

	// RequestTimeout bounds each provider call (default 60s, matching the
	// previous storage client's budget).
	RequestTimeout time.Duration
}

// Configured reports whether the R2 credentials are present.
func (c R2Config) Configured() bool {
	return c.AccountID != "" && c.AccessKeyID != "" && c.SecretAccessKey != ""
}

// endpoint resolves the S3 API base URL.
func (c R2Config) endpoint() string {
	if c.Endpoint != "" {
		return strings.TrimRight(c.Endpoint, "/")
	}
	return "https://" + c.AccountID + ".r2.cloudflarestorage.com"
}

// R2Client is the Cloudflare R2 object-storage client. One per process;
// safe for concurrent use. Implements Storage.
type R2Client struct {
	cfg    R2Config
	client *http.Client
}

// NewR2Client creates the R2 client. cfg must be Configured().
func NewR2Client(cfg R2Config) *R2Client {
	timeout := cfg.RequestTimeout
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	return &R2Client{
		cfg:    cfg,
		client: &http.Client{Timeout: timeout},
	}
}

// Config exposes the configuration snapshot.
func (c *R2Client) Config() R2Config { return c.cfg }

// Configured implements Storage.
func (c *R2Client) Configured() bool { return c != nil && c.cfg.Configured() }

// objectURL builds the request URL for one object. The path uses the same
// canonical encoding the signer includes in the string-to-sign.
func (c *R2Client) objectURL(bucket, key string) string {
	return c.cfg.endpoint() + canonicalURI(bucket, key)
}

// do performs one signed S3 request and returns the response with a fully
// drained body. extraHeaders (e.g. If-None-Match) participate in signing.
func (c *R2Client) do(ctx context.Context, method, rawURL string, body []byte, contentType string, extraHeaders map[string]string) (*http.Response, []byte, error) {
	var payloadHash string
	var bodyReader io.Reader
	if body != nil {
		payloadHash = sha256Hex(body)
		bodyReader = bytes.NewReader(body)
	} else {
		payloadHash = emptyPayloadHash
	}

	req, err := http.NewRequestWithContext(ctx, method, rawURL, bodyReader)
	if err != nil {
		return nil, nil, apperrors.InternalError().WithCause(err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	// Extra headers (e.g. If-None-Match) must go on the wire exactly as
	// signed.
	for name, value := range extraHeaders {
		req.Header.Set(name, value)
	}
	signRequest(req, payloadHash, c.cfg.AccessKeyID, c.cfg.SecretAccessKey, sigV4R2Region, extraHeaders, time.Now())

	resp, err := c.client.Do(req)
	if err != nil {
		return nil, nil, c.transportError(method, err)
	}
	defer resp.Body.Close()
	payload, readErr := io.ReadAll(io.LimitReader(resp.Body, 256<<20))
	if readErr != nil {
		return nil, nil, apperrors.New("STORAGE_UNAVAILABLE", 502, apperrors.CategoryDependency,
			"Object storage returned an unreadable response.").WithCause(readErr)
	}
	return resp, payload, nil
}

// transportError normalizes a failed provider round trip. It never embeds
// credentials: the URL host is kept (operational), query strings and
// headers are not.
func (c *R2Client) transportError(method string, err error) error {
	return apperrors.New("STORAGE_UNAVAILABLE", 502, apperrors.CategoryDependency,
		"Object storage is currently unreachable.").WithCause(fmt.Errorf("r2 %s: %v", method, err))
}

// providerError builds the provider-failure application error for a
// non-2xx response.
func providerError(operation string, resp *http.Response, payload []byte) error {
	return apperrors.New("STORAGE_UNAVAILABLE", 502, apperrors.CategoryDependency,
		"Object storage rejected the request.").WithCause(
		fmt.Errorf("r2 %s: HTTP %d: %s", operation, resp.StatusCode, clipPayload(payload)))
}

// clipPayload bounds the provider error detail kept in logs.
func clipPayload(payload []byte) string {
	text := strings.TrimSpace(string(payload))
	if len(text) > 200 {
		text = text[:200]
	}
	return text
}

// Put implements Storage: create-only object storage.
func (c *R2Client) Put(ctx context.Context, bucket, key string, data []byte, contentType string) error {
	if !c.Configured() {
		return errNotConfigured()
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	resp, payload, err := c.do(ctx, http.MethodPut, c.objectURL(bucket, key), data, contentType, map[string]string{
		"If-None-Match": "*",
	})
	if err != nil {
		return err
	}
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return nil
	case resp.StatusCode == http.StatusPreconditionFailed || resp.StatusCode == http.StatusConflict:
		return apperrors.New("STORAGE_OBJECT_EXISTS", 409, apperrors.CategoryConflict,
			"The storage object already exists.").WithCause(ErrObjectExists)
	default:
		return providerError("put", resp, payload)
	}
}

// Get implements Storage.
func (c *R2Client) Get(ctx context.Context, bucket, key string) ([]byte, error) {
	if !c.Configured() {
		return nil, errNotConfigured()
	}
	resp, payload, err := c.do(ctx, http.MethodGet, c.objectURL(bucket, key), nil, "", nil)
	if err != nil {
		return nil, err
	}
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return payload, nil
	case resp.StatusCode == http.StatusNotFound:
		return nil, apperrors.New("STORAGE_OBJECT_NOT_FOUND", 500, apperrors.CategoryInternal,
			"The stored object is missing.").WithCause(ErrObjectNotFound)
	default:
		return nil, providerError("get", resp, payload)
	}
}

// Head implements Storage.
func (c *R2Client) Head(ctx context.Context, bucket, key string) (ObjectInfo, error) {
	if !c.Configured() {
		return ObjectInfo{}, errNotConfigured()
	}
	resp, payload, err := c.do(ctx, http.MethodHead, c.objectURL(bucket, key), nil, "", nil)
	if err != nil {
		return ObjectInfo{}, err
	}
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		info := ObjectInfo{Key: key, ETag: strings.Trim(resp.Header.Get("ETag"), `"`)}
		if size, convErr := strconv.ParseInt(resp.Header.Get("Content-Length"), 10, 64); convErr == nil {
			info.Size = size
		}
		return info, nil
	case resp.StatusCode == http.StatusNotFound:
		return ObjectInfo{}, apperrors.New("STORAGE_OBJECT_NOT_FOUND", 500, apperrors.CategoryInternal,
			"The stored object is missing.").WithCause(ErrObjectNotFound)
	default:
		return ObjectInfo{}, providerError("head", resp, payload)
	}
}

// Delete implements Storage (idempotent).
func (c *R2Client) Delete(ctx context.Context, bucket, key string) error {
	if !c.Configured() {
		return errNotConfigured()
	}
	resp, payload, err := c.do(ctx, http.MethodDelete, c.objectURL(bucket, key), nil, "", nil)
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusNotFound || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return nil
	}
	return providerError("delete", resp, payload)
}

// PresignGet implements Storage: SigV4 query presigning (pure computation;
// the existence of the object is NOT checked here — callers that need
// existence semantics use Head first, preserving the payment-QR
// missing-vs-transient distinction at the domain level).
func (c *R2Client) PresignGet(ctx context.Context, bucket, key string, ttl time.Duration) (string, error) {
	if !c.Configured() {
		return "", errNotConfigured()
	}
	if ttl < time.Second || ttl > 7*24*time.Hour {
		return "", apperrors.RequestInvalid().WithMessage("The presign lifetime must be between 1 second and 7 days.")
	}
	_ = ctx // presigning is a pure computation; ctx kept for interface parity
	return presignGetURL(c.cfg.endpoint(), bucket, key, c.cfg.AccessKeyID, c.cfg.SecretAccessKey, sigV4R2Region, ttl, time.Now()), nil
}

// PublicURL implements Storage: the public bucket's custom-domain URL.
func (c *R2Client) PublicURL(bucket, key string) string {
	if c == nil || c.cfg.PublicBaseURL == "" {
		return ""
	}
	return strings.TrimRight(c.cfg.PublicBaseURL, "/") + "/" + uriEncode(key, true)
}

// errNotConfigured is the fail-closed unconfigured error.
func errNotConfigured() error {
	return apperrors.New("DOCUMENTS_NOT_CONFIGURED", 503, apperrors.CategoryDependency,
		"Object storage is not configured.").WithDetail("reason", "R2 credentials missing")
}

// ParseObjectKeyFromURL extracts the bucket and object key from an S3
// path-style URL (used by one-time migration tooling and reference
// rewriting).
func ParseObjectKeyFromURL(rawURL string) (bucket, key string, ok bool) {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Path == "" {
		return "", "", false
	}
	path := strings.TrimPrefix(parsed.Path, "/")
	first := strings.IndexByte(path, '/')
	if first <= 0 || first == len(path)-1 {
		return "", "", false
	}
	return path[:first], path[first+1:], true
}
