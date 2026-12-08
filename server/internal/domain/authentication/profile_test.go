// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage for the self-service profile surface UpdateOwnProfile:
// display-name + ordinary phone text semantics (edit / clear / omit), the
// own-row update through the fusion_app grants, the security-field
// non-goals (the capability has no email/password/role parameters at all),
// and the plain-text phone contract (no uniqueness, no normalization).
package authentication

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

// strptr is the pointer helper for optional profile fields.
func strptr(v string) *string { return &v }

func TestUpdateOwnProfile(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil, nil, nil, nil)
	ctx := context.Background()

	var userID string
	var originalName, originalPhone *string
	if err := pool.QueryRow(ctx,
		`SELECT id::text, display_name, phone_number FROM public.users WHERE email = $1`, ownerEmail).
		Scan(&userID, &originalName, &originalPhone); err != nil {
		t.Fatalf("owner fixture: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET display_name = $1, phone_number = $2 WHERE id = $3`,
			originalName, originalPhone, userID)
	})

	// Validation: blank and over-length names, over-length and
	// control-character phones are rejected.
	if _, err := svc.UpdateOwnProfile(ctx, userID, strptr("   "), nil); err == nil {
		t.Fatal("blank name must be rejected")
	}
	if _, err := svc.UpdateOwnProfile(ctx, userID, strptr(strings.Repeat("a", 81)), nil); err == nil {
		t.Fatal("81-character name must be rejected")
	}
	if _, err := svc.UpdateOwnProfile(ctx, userID, nil, strptr(strings.Repeat("1", 33))); err == nil {
		t.Fatal("33-character phone must be rejected")
	}
	if _, err := svc.UpdateOwnProfile(ctx, userID, nil, strptr("+91\x0099999")); err == nil {
		t.Fatal("control-character phone must be rejected")
	}

	// Display name + phone together: trim, verbatim plain-text phone,
	// refreshed principal.
	principal, err := svc.UpdateOwnProfile(ctx, userID, strptr("  Owner E2E  "), strptr("+91 98765 43210"))
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if principal.DisplayName == nil || *principal.DisplayName != "Owner E2E" {
		t.Fatalf("principal display name: %+v", principal)
	}
	if principal.ID != userID || principal.Email != ownerEmail || principal.Role != "owner" {
		t.Fatalf("principal identity: %+v", principal)
	}
	var storedName string
	var storedPhone *string
	if err := pool.QueryRow(ctx,
		`SELECT display_name, phone_number FROM public.users WHERE id = $1`, userID).
		Scan(&storedName, &storedPhone); err != nil {
		t.Fatalf("row read: %v", err)
	}
	if storedName != "Owner E2E" {
		t.Fatalf("stored display name: %q", storedName)
	}
	if storedPhone == nil || *storedPhone != "+91 98765 43210" {
		t.Fatalf("the phone must be stored verbatim as plain text, got %v", storedPhone)
	}

	// A display-name-only update must NOT erase the phone.
	if _, err := svc.UpdateOwnProfile(ctx, userID, strptr("Owner Two"), nil); err != nil {
		t.Fatalf("name-only update: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`SELECT display_name, phone_number FROM public.users WHERE id = $1`, userID).
		Scan(&storedName, &storedPhone); err != nil {
		t.Fatalf("row read after name-only: %v", err)
	}
	if storedName != "Owner Two" || storedPhone == nil || *storedPhone != "+91 98765 43210" {
		t.Fatalf("an omitted phone must keep its stored value, got %q / %v", storedName, storedPhone)
	}

	// A phone-only update must NOT erase the display name; the phone
	// value stays verbatim (spaces, formatting — no E.164 normalization).
	if _, err := svc.UpdateOwnProfile(ctx, userID, nil, strptr("011 555 0199 ext. 4")); err != nil {
		t.Fatalf("phone-only update: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`SELECT display_name, phone_number FROM public.users WHERE id = $1`, userID).
		Scan(&storedName, &storedPhone); err != nil {
		t.Fatalf("row read after phone-only: %v", err)
	}
	if storedName != "Owner Two" || storedPhone == nil || *storedPhone != "011 555 0199 ext. 4" {
		t.Fatalf("an omitted display name must keep its value and the phone stays plain text, got %q / %v", storedName, storedPhone)
	}

	// An EXPLICIT empty phone clears the value to NULL; the name survives.
	if _, err := svc.UpdateOwnProfile(ctx, userID, nil, strptr("   ")); err != nil {
		t.Fatalf("phone clear: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`SELECT display_name, phone_number FROM public.users WHERE id = $1`, userID).
		Scan(&storedName, &storedPhone); err != nil {
		t.Fatalf("row read after clear: %v", err)
	}
	if storedPhone != nil {
		t.Fatalf("an explicit empty phone must clear to NULL, got %v", storedPhone)
	}
	if storedName != "Owner Two" {
		t.Fatalf("clearing the phone must not erase the display name, got %q", storedName)
	}

	// 80 characters is the boundary that must pass.
	if _, err := svc.UpdateOwnProfile(ctx, userID, strptr(strings.Repeat("a", 80)), nil); err != nil {
		t.Fatalf("80-character name must be accepted: %v", err)
	}
}

// TestUpdateOwnProfileCannotAlterSecurityFields: the own-profile capability
// has NO parameters for the security fields (email identity, verification
// state, password, role, status) — the signature IS the contract — and
// every removed security capability stays removed.
func TestUpdateOwnProfileCannotAlterSecurityFields(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil, nil, nil, nil)

	m, ok := reflect.TypeOf(svc).MethodByName("UpdateOwnProfile")
	if !ok {
		t.Fatal("UpdateOwnProfile must exist on the service")
	}
	// (receiver, context, userID, displayName, phoneNumber) — no email,
	// no password, no role, no verification parameter exists.
	if m.Type.NumIn() != 5 || m.Type.In(2).Kind() != reflect.String ||
		m.Type.In(3).Kind() != reflect.Ptr || m.Type.In(4).Kind() != reflect.Ptr {
		t.Fatalf("UpdateOwnProfile must take exactly (context, userID, displayName*, phoneNumber*), got %v", m.Type)
	}
	for _, removed := range []string{"UpdateDisplayName", "SetPreferredMFAChannel", "StartPhoneChange", "ConfirmPhoneChange", "RemovePhone", "MFAChannels", "MayCreatePassword"} {
		if _, ok := reflect.TypeOf(svc).MethodByName(removed); ok {
			t.Fatalf("the removed security capability %q must not exist on the service", removed)
		}
	}
}

// TestDuplicatePhoneAllowedAcrossAccounts: the phone is ordinary profile
// text — duplicates across accounts are allowed. The second account is
// shaped through DIRECT user-row inserts/updates (no service-mediated
// uniqueness backstop).
func TestDuplicatePhoneAllowedAcrossAccounts(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil, nil, nil, nil)
	ctx := context.Background()

	ownerID := userIDByEmail(t, pool, ownerEmail)
	staffID := userIDByEmail(t, pool, staffEmail)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET phone_number = NULL WHERE id IN ($1, $2)`, ownerID, staffID)
	})

	// The owner configures the phone through the SERVICE path.
	if _, err := svc.UpdateOwnProfile(ctx, ownerID, nil, strptr("+91 99999 11111")); err != nil {
		t.Fatalf("owner phone: %v", err)
	}
	// The same phone on the staff row: allowed (no uniqueness semantics).
	if _, err := pool.Exec(ctx,
		`UPDATE public.users SET phone_number = '+91 99999 11111' WHERE id = $1`, staffID); err != nil {
		t.Fatalf("a duplicate phone on another account must be allowed, got %v", err)
	}
	// A direct second-account INSERT with the same phone: equally allowed.
	dupID := "8c9e0000-0000-4000-8000-000000000001"
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.users (id, email, status, phone_number)
		VALUES ($1, 'phone.dup@fusionone.test', 'active', '+91 99999 11111')`, dupID); err != nil {
		t.Fatalf("a duplicate phone on a directly-inserted account must be allowed, got %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`DELETE FROM public.users WHERE id = $1`, dupID)
	})
	var duplicates int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.users WHERE phone_number = '+91 99999 11111'`).Scan(&duplicates); err != nil {
		t.Fatalf("count duplicates: %v", err)
	}
	if duplicates != 3 {
		t.Fatalf("all three accounts must carry the duplicate phone, got %d", duplicates)
	}
}
