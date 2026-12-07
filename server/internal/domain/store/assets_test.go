// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage for the store-asset upload (the cutover frontend's
// logo/signature pipeline): validation gates plus a REAL object landing in
// the public branding namespace under a fresh immutable key.
package store

import (
	"context"
	"strings"
	"testing"

	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/config"
)

// assetTestStorage builds the object-storage boundary from the same
// environment the server uses — Cloudflare R2 (the live path; branding
// lands in the PUBLIC bucket with the custom-domain base URL) — together
// with the branding location, mirroring the server wiring.
func assetTestStorage(t *testing.T) (objectstorage.Storage, objectstorage.Location, bool) {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["R2_ACCESS_KEY_ID"] != "" && env["R2_SECRET_ACCESS_KEY"] != "" {
		cfg := objectstorage.R2Config{
			AccountID:       env["R2_ACCOUNT_ID"],
			AccessKeyID:     env["R2_ACCESS_KEY_ID"],
			SecretAccessKey: env["R2_SECRET_ACCESS_KEY"],
			PublicBucket:    env["R2_PUBLIC_BUCKET"],
			PrivateBucket:   env["R2_PRIVATE_BUCKET"],
			PublicBaseURL:   env["R2_PUBLIC_BASE_URL"],
			Endpoint:        env["R2_ENDPOINT"],
		}
		if cfg.PublicBucket == "" {
			cfg.PublicBucket = objectstorage.DefaultPublicBucket
		}
		if cfg.PrivateBucket == "" {
			cfg.PrivateBucket = objectstorage.DefaultPrivateBucket
		}
		if cfg.Endpoint == "" && cfg.AccountID != "" {
			cfg.Endpoint = "https://" + cfg.AccountID + ".r2.cloudflarestorage.com"
		}
		return objectstorage.NewR2Client(cfg), objectstorage.Location{Bucket: cfg.PublicBucket}, true
	}
	return nil, objectstorage.Location{}, false
}

var assetPNGBytes = []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 'I', 'H', 'D', 'R'}

func TestUploadStoreAsset(t *testing.T) {
	pool := connectPool(t)
	storage, brandingLocation, ok := assetTestStorage(t)
	if !ok {
		t.Skip("R2 storage credentials required")
	}
	service := NewService(pool, clock.System{}, storage, brandingLocation, nil)
	ctx := context.Background()

	// Validation gates.
	if _, err := service.UploadAsset(ctx, "watermark", assetPNGBytes, "image/png"); err == nil {
		t.Fatal("unknown kind must be rejected")
	}
	if _, err := service.UploadAsset(ctx, "logo", assetPNGBytes, "text/html"); err == nil {
		t.Fatal("non-image content type must be rejected")
	}
	if _, err := service.UploadAsset(ctx, "logo", nil, "image/png"); err == nil {
		t.Fatal("empty file must be rejected")
	}
	if _, err := service.UploadAsset(ctx, "logo", make([]byte, assetMaxBytes+1), "image/png"); err == nil {
		t.Fatal("oversize file must be rejected")
	}

	// Real upload: immutable branding key + resolved public URL, plus the
	// provider-neutral Head read-back proving the object landed.
	upload, err := service.UploadAsset(ctx, "logo", assetPNGBytes, "image/png")
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	if !strings.HasPrefix(upload.Key, "store/branding/logo/") || !strings.HasSuffix(upload.Key, ".png") {
		t.Fatalf("immutable branding key format: %q", upload.Key)
	}
	if !ValidBrandingKey(upload.Key) {
		t.Fatalf("key must validate: %q", upload.Key)
	}
	if !strings.HasSuffix(upload.URL, "/"+upload.Key) {
		t.Fatalf("public URL must address the key: %q", upload.URL)
	}
	if info, err := storage.Head(ctx, brandingLocation.Bucket, upload.Key); err != nil {
		t.Fatalf("Head on the uploaded branding object: %v", err)
	} else if info.Size != int64(len(assetPNGBytes)) {
		t.Fatalf("Head size = %d, want %d", info.Size, len(assetPNGBytes))
	}
	t.Cleanup(func() {
		_ = storage.Delete(context.Background(), brandingLocation.Bucket, upload.Key)
	})

	// JPEG variant for the signature kind.
	sig, err := service.UploadAsset(ctx, "signature", []byte("\xff\xd8\xff\xe0JFIF"), "image/jpeg")
	if err != nil {
		t.Fatalf("signature upload: %v", err)
	}
	if !strings.HasPrefix(sig.Key, "store/branding/signature/") || !strings.HasSuffix(sig.Key, ".jpg") {
		t.Fatalf("signature key format: %q", sig.Key)
	}
	t.Cleanup(func() {
		_ = storage.Delete(context.Background(), brandingLocation.Bucket, sig.Key)
	})

	// Two uploads of identical bytes receive DIFFERENT immutable keys.
	again, err := service.UploadAsset(ctx, "logo", assetPNGBytes, "image/png")
	if err != nil {
		t.Fatalf("second upload: %v", err)
	}
	if again.Key == upload.Key {
		t.Fatal("keys must never repeat")
	}
	t.Cleanup(func() {
		_ = storage.Delete(context.Background(), brandingLocation.Bucket, again.Key)
	})
}

// TestUploadStoreAssetUnconfigured: nil storage fails closed.
func TestUploadStoreAssetUnconfigured(t *testing.T) {
	pool := connectPool(t)
	service := NewService(pool, clock.System{}, nil, objectstorage.Location{Bucket: "fusionone-assets"}, nil)
	if _, err := service.UploadAsset(context.Background(), "logo", assetPNGBytes, "image/png"); err == nil {
		t.Fatal("nil storage must fail closed")
	}
}
