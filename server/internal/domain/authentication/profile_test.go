// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage for the self-service profile endpoint (the cutover
// frontend's display-name flow): trim/length validation, the own-row
// update through the fusion_app grants, and the refreshed principal.
package authentication

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestUpdateDisplayName(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil, nil, nil, nil)
	ctx := context.Background()

	var userID string
	var original *string
	if err := pool.QueryRow(ctx,
		`SELECT id::text, display_name FROM public.users WHERE email = $1`, ownerEmail).
		Scan(&userID, &original); err != nil {
		t.Fatalf("owner fixture: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET display_name = $1 WHERE id = $2`, original, userID)
	})

	// Validation: empty and over-length names are rejected.
	if _, err := svc.UpdateDisplayName(ctx, userID, "   "); err == nil {
		t.Fatal("blank name must be rejected")
	}
	if _, err := svc.UpdateDisplayName(ctx, userID, strings.Repeat("a", 81)); err == nil {
		t.Fatal("81-character name must be rejected")
	}

	// Trim + persist + refreshed principal.
	principal, err := svc.UpdateDisplayName(ctx, userID, "  Owner E2E  ")
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if principal.DisplayName == nil || *principal.DisplayName != "Owner E2E" {
		t.Fatalf("principal display name: %+v", principal)
	}
	if principal.ID != userID || principal.Email != ownerEmail || principal.Role != "owner" {
		t.Fatalf("principal identity: %+v", principal)
	}

	// The database row carries the trimmed value.
	var stored string
	if err := pool.QueryRow(ctx,
		`SELECT display_name FROM public.users WHERE id = $1`, userID).Scan(&stored); err != nil {
		if err == pgx.ErrNoRows {
			t.Fatal("user row vanished")
		}
		t.Fatalf("row read: %v", err)
	}
	if stored != "Owner E2E" {
		t.Fatalf("stored display name: %q", stored)
	}

	// 80 characters is the boundary that must pass.
	if _, err := svc.UpdateDisplayName(ctx, userID, strings.Repeat("a", 80)); err != nil {
		t.Fatalf("80-character name must be accepted: %v", err)
	}
}
