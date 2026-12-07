// Copyright (c) 2026 developerasaad
// All rights reserved.

package authentication

import (
	"strings"
	"testing"
)

func TestHashVerifyRoundtrip(t *testing.T) {
	hash, err := HashPassword("correct horse battery staple")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	if !strings.HasPrefix(hash, "argon2id$v=19$m=65536,t=2,p=2$") {
		t.Fatalf("unexpected hash format: %s", hash)
	}
	if !VerifyPassword("correct horse battery staple", hash) {
		t.Fatal("the correct password must verify")
	}
	if VerifyPassword("wrong horse battery staple", hash) {
		t.Fatal("a wrong password must not verify")
	}

	// Two hashes of the same password differ (unique salts) and both verify.
	second, _ := HashPassword("correct horse battery staple")
	if second == hash {
		t.Fatal("salts must be unique per hash")
	}
	if !VerifyPassword("correct horse battery staple", second) {
		t.Fatal("the second hash must verify too")
	}
}

func TestVerifyRejectsMalformedHashes(t *testing.T) {
	cases := map[string]string{
		"empty":            "",
		"not-argon":        "bcrypt$v=19$x$y",
		"missing fields":   "argon2id$v=19$m=65536,t=2,p=2$onlysalt",
		"bad version":      "argon2id$v=99$m=65536,t=2,p=2$00$00",
		"bad params":       "argon2id$v=19$m=abc,t=2,p=2$00$00",
		"bad hex salt":     "argon2id$v=19$m=65536,t=2,p=2$zz$00",
		"zero parameters":  "argon2id$v=19$m=0,t=0,p=0$00$00",
		"trailing garbage": "argon2id$v=19$m=65536,t=2,p=2$00$00$extra",
	}
	for name, stored := range cases {
		if VerifyPassword("anything", stored) {
			t.Errorf("%s: malformed hash must fail closed", name)
		}
	}
}

func TestValidateNewPassword(t *testing.T) {
	if err := ValidateNewPassword("short"); err == nil {
		t.Error("short passwords must be rejected")
	}
	if err := ValidateNewPassword(""); err == nil {
		t.Error("empty passwords must be rejected")
	}
	if err := ValidateNewPassword(strings.Repeat("x", 201)); err == nil {
		t.Error("overlong passwords must be rejected")
	}
	if err := ValidateNewPassword("a-reasonable-password"); err != nil {
		t.Errorf("reasonable password rejected: %v", err)
	}
}

// BenchmarkHashPassword documents the KDF cost on the build host (the
// production target is a small shared-vCPU VM, roughly 3–5× slower).
func BenchmarkHashPassword(b *testing.B) {
	for i := 0; i < b.N; i++ {
		if _, err := HashPassword("benchmark-password"); err != nil {
			b.Fatal(err)
		}
	}
}
