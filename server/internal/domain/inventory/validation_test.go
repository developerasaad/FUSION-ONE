// Copyright (c) 2026 developerasaad
// All rights reserved.

package inventory

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// TestMapInventoryError verifies the database guards' semantic outcomes
// map to the friendly product errors.
func TestMapInventoryError(t *testing.T) {
	cases := []struct {
		label string
		err   error
		code  string
	}{
		{
			"in-stock IMEI index violation",
			&pgconn.PgError{Code: "23505", ConstraintName: "idx_unique_imei_in_stock"},
			"INVENTORY_IMEI_ALREADY_IN_STOCK",
		},
		{
			"identity-validation IMEI trigger",
			&pgconn.PgError{Code: "23514", Message: `IMEI "1234" is invalid: it must be exactly 15 digits (no spaces, +, hyphens or letters)`},
			"INVENTORY_IMEI_INVALID",
		},
		{
			"identity-validation RAM/ROM trigger",
			&pgconn.PgError{Code: "23514", Message: `RAM/ROM "12 GB/256 GB" is invalid: expected RAM/ROM with numeric values, e.g. 8/128 or 12/256`},
			"INVENTORY_RAM_ROM_INVALID",
		},
		{
			"sold-identity freeze trigger",
			&pgconn.PgError{Code: "P0001", Message: "Cannot change the identity of a sold device (GoTest One 7, IMEI 990000000000001). Identity fields are locked once a device is sold."},
			"INVENTORY_SOLD_IDENTITY_LOCKED",
		},
		{
			"open-year write guard",
			&pgconn.PgError{Code: "P0001", Message: "A device can only enter stock in an open financial year"},
			"INVENTORY_NO_OPEN_YEAR",
		},
	}
	for _, tc := range cases {
		if err := mapInventoryError(tc.err); !apperrors.Is(err, tc.code) {
			t.Errorf("%s: want %s, got %v", tc.label, tc.code, err)
		}
	}

	// Unknown database failures stay internal (never masked as friendly).
	if err := mapInventoryError(errors.New("boom")); apperrors.Is(err, "INVENTORY_IMEI_ALREADY_IN_STOCK") {
		t.Error("unknown error must not map to a friendly code")
	}
	// Already-app errors pass through unchanged.
	original := notFound()
	if err := mapInventoryError(original); !errors.Is(err, original) {
		t.Error("app errors must pass through")
	}
}

// TestSearchNormalization pins the retrieval-only query normalization to
// the private.search_norm / search_tokens contracts.
func TestSearchNormalization(t *testing.T) {
	if got := searchNorm("One Plus 12R"); got != "oneplus12r" {
		t.Errorf("searchNorm(One Plus 12R) = %q, want oneplus12r", got)
	}
	if got := searchNorm("12/256"); got != "12256" {
		t.Errorf("searchNorm(12/256) = %q, want 12256", got)
	}
	if got := digitsOnly("+91 98765 43210, one"); got != "919876543210" {
		t.Errorf("digitsOnly = %q, want 919876543210", got)
	}
	tokens := searchTokens("One Plus 12R")
	if len(tokens) != 3 || tokens[0] != "one" || tokens[1] != "plus" || tokens[2] != "12r" {
		t.Errorf("searchTokens(One Plus 12R) = %v, want [one plus 12r]", tokens)
	}
	if searchTokens("   ") != nil {
		t.Error("blank query must tokenize to nil")
	}
	if searchNorm("") != "" {
		t.Error("empty query must normalize to empty")
	}
}

// TestValidateImeiAndRamRom pins the field validators' friendly behavior.
func TestValidateImeiAndRamRom(t *testing.T) {
	if v, err := validateImei("  990000000000001  "); err != nil || v != "990000000000001" {
		t.Errorf("valid IMEI must trim and pass, got %q err %v", v, err)
	}
	for _, bad := range []string{"", "1234", "12345678901234", "1234567890123456", "abcdefghijklmno", "12345678901234a"} {
		if _, err := validateImei(bad); !apperrors.Is(err, "INVENTORY_IMEI_INVALID") {
			t.Errorf("validateImei(%q) must be INVENTORY_IMEI_INVALID, got %v", bad, err)
		}
	}
	if v, err := validateRamRom(strPtr("  12/256 ")); err != nil || v == nil || *v != "12/256" {
		t.Errorf("valid RAM/ROM must trim and pass, got %v err %v", v, err)
	}
	if v, err := validateRamRom(strPtr("  ")); err != nil || v != nil {
		t.Errorf("blank RAM/ROM must clear to NULL, got %v err %v", v, err)
	}
	if v, err := validateRamRom(nil); err != nil || v != nil {
		t.Errorf("absent RAM/ROM must stay NULL, got %v err %v", v, err)
	}
	for _, bad := range []string{"12 GB/256 GB", "12-256", "/256", "12/", "12 / 256", "twofiftysix"} {
		if _, err := validateRamRom(strPtr(bad)); !apperrors.Is(err, "INVENTORY_RAM_ROM_INVALID") {
			t.Errorf("validateRamRom(%q) must be INVENTORY_RAM_ROM_INVALID, got %v", bad, err)
		}
	}
}

func strPtr(v string) *string { return &v }
