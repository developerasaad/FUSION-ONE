// Copyright (c) 2026 developerasaad
// All rights reserved.

package store

import (
	"context"
	"testing"
	"time"

	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

const (
	ownerEmail = "owner.e2e@fusionone.test"
	staffEmail = "staff.e2e@fusionone.test"
)

func connectPool(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	pool, err := database.Connect(ctx, env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func userIDByEmail(t *testing.T, pool *database.Pool, emailAddr string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE email = $1`, emailAddr).Scan(&id); err != nil {
		t.Fatalf("load user %s: %v", emailAddr, err)
	}
	return id
}

// TestStoreReadAndProfileUpdates covers the store read, the owner-only
// profile update (with phone soft-canonicalization), the validation
// rejections, and the refused second setup. All mutations restore the
// original row.
func TestStoreReadAndProfileUpdates(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	service := NewService(pool, clock.System{}, nil, objectstorage.Location{Bucket: "store_assets"}, nil)
	ownerID := userIDByEmail(t, pool, ownerEmail)
	staffID := userIDByEmail(t, pool, staffEmail)

	// 1. Read returns the seeded singleton with its active-year pointer.
	original, err := service.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if original.ID == "" || original.Name == "" || original.Phone == "" {
		t.Fatalf("expected the seeded store row, got %+v", original)
	}
	if original.ActiveFinancialYearID == nil || !original.OnboardingComplete {
		t.Fatalf("seeded store must be onboarded with an active year: %+v", original)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `
			UPDATE public.store SET name = $2, phone = $3, address = $4
			 WHERE id = $1`,
			original.ID, original.Name, original.Phone, original.Address)
	})

	// 2. An empty patch is a no-op for the owner.
	unchanged, err := service.Update(ctx, ownerID, ProfilePatch{})
	if err != nil {
		t.Fatalf("no-op update: %v", err)
	}
	if unchanged.Phone != original.Phone || unchanged.Name != original.Name {
		t.Fatalf("no-op update changed the row: %+v", unchanged)
	}

	// 3. A staff actor is denied by the PostgreSQL second challenge.
	if _, err := service.Update(ctx, staffID, ProfilePatch{}); !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("staff updating the store must hit the permission guard, got %v", err)
	}

	// 4. Validation rejects an empty name before any write.
	empty := ""
	if _, err := service.Update(ctx, ownerID, ProfilePatch{Name: &empty}); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("empty name must be rejected, got %v", err)
	}

	// 5. A phone patch is soft-canonicalized by the database trigger
	//    (recognized Indian-mobile form → +91…; landlines stay verbatim).
	raw := "9876543210"
	updated, err := service.Update(ctx, ownerID, ProfilePatch{Phone: &raw})
	if err != nil {
		t.Fatalf("phone update: %v", err)
	}
	if updated.Phone != "+919876543210" {
		t.Fatalf("expected the canonical store phone, got %q", updated.Phone)
	}

	// 6. A second store setup is refused (the singleton exists).
	if _, _, err := service.CompleteSetup(ctx, ownerID, SetupPayload{
		Name: "Second Store", Phone: "9800000000", BankName: "Bank",
		FYStart: "2099-04-01", FYEnd: "2100-03-31",
	}); !apperrors.Is(err, "STORE_SETUP_COMPLETED") {
		t.Fatalf("second setup must be refused, got %v", err)
	}

	// 7. Setup validations are side-effect-free rejections.
	if _, _, err := service.CompleteSetup(ctx, ownerID, SetupPayload{
		Name: "X", Phone: "9800000000", BankName: "Bank",
		FYStart: "2100-04-01", FYEnd: "2099-03-31",
	}); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("reversed setup dates must be rejected, got %v", err)
	}
	if _, _, err := service.CompleteSetup(ctx, ownerID, SetupPayload{
		Name: "X", Phone: "", BankName: "Bank",
		FYStart: "2099-04-01", FYEnd: "2100-03-31",
	}); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("missing phone must be rejected, got %v", err)
	}
}
