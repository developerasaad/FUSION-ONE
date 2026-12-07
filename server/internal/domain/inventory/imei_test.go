// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage for the exact-IMEI lookup (the cutover entry
// form's duplicate pre-check).
package inventory

import (
	"context"
	"fusionone.com/server/internal/domain/financialyear"
	"testing"
)

func price(v float64) *float64 { return &v }

func TestListByImei(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required for fixture cleanup")
	}
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)

	imei := nextImei()
	created, err := service.Create(ctx, ownerID, CreateInput{
		Brand: "GoImei", Model: "Lookup", Imei: imei, RamRom: strPtr("8/128"),
		Color: "Black", PurchasePrice: price(5000), BaseSellingPrice: price(7000),
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	t.Cleanup(func() { cleanupDevices(t, admin, created.ID) })

	// Exact match returns the device.
	matches, err := service.ListByImei(ctx, imei)
	if err != nil {
		t.Fatalf("lookup: %v", err)
	}
	if len(matches) != 1 || matches[0].ID != created.ID || matches[0].Imei != imei {
		t.Fatalf("exact match: %+v", matches)
	}

	// A different IMEI returns nothing (verbatim matching, no fuzzy).
	matches, err = service.ListByImei(ctx, imei+"0")
	if err != nil {
		t.Fatalf("lookup miss: %v", err)
	}
	if len(matches) != 0 {
		t.Fatalf("non-matching IMEI must return no rows, got %d", len(matches))
	}
}
