// Copyright (c) 2026 developerasaad
// All rights reserved.

// Store assets — the public logo and signature images rendered on every
// document and message. Owner-only (store.write). Every upload receives a
// FRESH IMMUTABLE object key under the responsibility-oriented branding
// namespace:
//
//	store/branding/<kind>/<immutable-id>.<ext>
//
// A key is never reused and an object is never overwritten (the storage
// boundary enforces create-only puts), so any cached artifact keyed by the
// branding object identity is invalidated exactly by a new upload. The
// durable store row persists the provider-neutral object key; the public
// URL is derived for the browser on read.
package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"

	"fusionone.com/server/internal/integrations/objectstorage"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// brandingKeyPrefix is the immutable-key namespace for branding assets.
const brandingKeyPrefix = "store/branding/"

// assetMaxBytes bounds one asset upload.
const assetMaxBytes = 5 << 20

// assetExtensions maps the accepted image content types to file extensions.
var assetExtensions = map[string]string{
	"image/png":  "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif":  "gif",
}

// AssetUpload is the result of one branding upload: the immutable object
// key (to persist on the store row) and its resolved public URL.
type AssetUpload struct {
	Key string
	URL string
}

// immutableAssetID mints a fresh object identity (32 hex chars from
// crypto/rand). Uniqueness is cryptographic, not counter-based.
func immutableAssetID() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// UploadAsset stores one logo/signature image under a fresh immutable key
// and returns the key with its public URL. The caller persists the KEY on
// the store profile; nothing is written to the database here.
func (s *Service) UploadAsset(ctx context.Context, kind string, data []byte, contentType string) (AssetUpload, error) {
	if kind != "logo" && kind != "signature" {
		return AssetUpload{}, requestInvalid("Asset kind must be 'logo' or 'signature'.")
	}
	ext, ok := assetExtensions[contentType]
	if !ok {
		return AssetUpload{}, requestInvalid("The image must be a PNG, JPEG, WebP, or GIF file.")
	}
	if len(data) == 0 {
		return AssetUpload{}, requestInvalid("The image file is empty.")
	}
	if len(data) > assetMaxBytes {
		return AssetUpload{}, requestInvalid("The image must be 5 MB or smaller.")
	}
	if s.storage == nil || !s.storage.Configured() {
		return AssetUpload{}, apperrors.New("STORE_ASSETS_UNAVAILABLE", 503, apperrors.CategoryDependency,
			"Server-side storage access is not configured.")
	}
	id, err := immutableAssetID()
	if err != nil {
		return AssetUpload{}, apperrors.InternalError().WithCause(err)
	}
	key := fmt.Sprintf("%s%s/%s.%s", brandingKeyPrefix, kind, id, ext)
	if err := s.storage.Put(ctx, s.branding.Bucket, key, data, contentType); err != nil {
		return AssetUpload{}, err
	}
	url := s.storage.PublicURL(s.branding.Bucket, key)
	if url == "" {
		return AssetUpload{}, apperrors.New("STORE_ASSETS_UNAVAILABLE", 503, apperrors.CategoryDependency,
			"The public asset base URL is not configured.")
	}
	// Prime the branding cache with the already-validated bytes so the
	// first render after this upload is a cache hit, not a re-download.
	if s.brandCache != nil {
		s.brandCache.Prime(key, data)
	}
	return AssetUpload{Key: key, URL: url}, nil
}

// PrewarmBranding best-effort warms the branding asset cache with the
// currently configured logo/signature (startup use — run in a goroutine;
// never blocks readiness, failures are silently retried by the next
// render through the cache's backoff policy).
func (s *Service) PrewarmBranding(ctx context.Context) {
	if s.brandCache == nil {
		return
	}
	record, err := s.Read(ctx)
	if err != nil {
		return
	}
	keys := make([]string, 0, 2)
	if record.LogoKey != nil && *record.LogoKey != "" {
		keys = append(keys, *record.LogoKey)
	}
	if record.SignatureKey != nil && *record.SignatureKey != "" {
		keys = append(keys, *record.SignatureKey)
	}
	if len(keys) > 0 {
		s.brandCache.Prewarm(ctx, keys...)
	}
}

// ResolveBrandingURL derives the browser-facing URL for a branding object
// key ("" when the public base is unconfigured).
func (s *Service) ResolveBrandingURL(key string) string {
	if s.storage == nil || key == "" {
		return ""
	}
	return s.storage.PublicURL(s.branding.Bucket, key)
}

// BrandingLocation exposes the branding location for the document
// renderer's backend-side asset retrieval (branding cache).
func (s *Service) BrandingLocation() objectstorage.Location { return s.branding }

// BrandingKeyPrefix is the namespace every branding key lives under.
func BrandingKeyPrefix() string { return brandingKeyPrefix }

// ValidBrandingKey reports whether the key is a well-formed branding key
// (used to validate persisted keys before use).
func ValidBrandingKey(key string) bool {
	if !strings.HasPrefix(key, brandingKeyPrefix) {
		return false
	}
	rest := strings.TrimPrefix(key, brandingKeyPrefix)
	slash := strings.IndexByte(rest, '/')
	if slash <= 0 || slash == len(rest)-1 {
		return false
	}
	kind := rest[:slash]
	return kind == "logo" || kind == "signature"
}
