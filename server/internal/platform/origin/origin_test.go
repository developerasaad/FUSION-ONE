// Copyright (c) 2026 developerasaad
// All rights reserved.

package origin

import (
	"net/http/httptest"
	"testing"
)

func TestNormalizeOrigin(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{in: "http://localhost:3000", want: "http://localhost:3000"},
		{in: "HTTPS://APP.Example.COM", want: "https://app.example.com"},
		{in: "https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai", want: "https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai"},
		{in: "https://app.example.com/", want: "https://app.example.com"},
		{in: "http://localhost", want: "http://localhost"},
		// Rejected: not a bare origin.
		{in: "https://app.example.com/path", wantErr: true},
		{in: "https://app.example.com/?q=1", wantErr: true},
		{in: "https://app.example.com#f", wantErr: true},
		{in: "https://user@app.example.com", wantErr: true},
		{in: "ftp://app.example.com", wantErr: true},
		{in: "app.example.com", wantErr: true},
		{in: "", wantErr: true},
		{in: "*", wantErr: true},
		{in: "https://*.example.com", wantErr: true},
	}
	for _, tc := range cases {
		got, err := NormalizeOrigin(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Errorf("NormalizeOrigin(%q) = %q, want error", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("NormalizeOrigin(%q) error: %v", tc.in, err)
			continue
		}
		if got != tc.want {
			t.Errorf("NormalizeOrigin(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestTrustedOriginsExactMatching(t *testing.T) {
	trusted, err := NewTrustedOrigins("http://localhost:3000, https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai")
	if err != nil {
		t.Fatalf("NewTrustedOrigins: %v", err)
	}

	allowed := []string{
		"http://localhost:3000",
		"http://LOCALHOST:3000", // case-insensitive scheme/host
		"https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai",
	}
	for _, origin := range allowed {
		if !trusted.Allows(origin) {
			t.Errorf("Allows(%q) = false, want true", origin)
		}
	}

	disallowed := []string{
		// Different port on the same host: a DIFFERENT origin.
		"http://localhost:3002",
		"http://localhost:3001",
		// Different scheme.
		"https://localhost:3000",
		// Suffix/prefix lookalikes must never match.
		"https://evil-preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai",
		"https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai.evil.com",
		"https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai:8443",
		// Wildcards and junk.
		"*",
		"",
		"https://evil.example",
		"null",
	}
	for _, origin := range disallowed {
		if trusted.Allows(origin) {
			t.Errorf("Allows(%q) = true, want false", origin)
		}
	}
}

func TestNewTrustedOriginsRejectsInvalidEntries(t *testing.T) {
	if _, err := NewTrustedOrigins("http://localhost:3000, https://app.example.com/path"); err == nil {
		t.Error("entry with a path must be rejected")
	}
	if _, err := NewTrustedOrigins("not-an-origin"); err == nil {
		t.Error("invalid entry must be rejected")
	}
	// Duplicates collapse; empty parts are skipped.
	trusted, err := NewTrustedOrigins("http://localhost:3000, http://localhost:3000,, ")
	if err != nil {
		t.Fatalf("duplicates: %v", err)
	}
	if got := trusted.Origins(); len(got) != 1 || got[0] != "http://localhost:3000" {
		t.Errorf("Origins() = %v, want exactly [http://localhost:3000]", got)
	}
}

func TestEmptyAuthorityGrantsNothing(t *testing.T) {
	var trusted *TrustedOrigins // nil receiver
	if !trusted.Empty() {
		t.Error("nil authority must be Empty")
	}
	if trusted.Allows("http://localhost:3000") {
		t.Error("nil authority must not Allow anything")
	}
	if trusted.RequestTrusted(nil) {
		t.Error("nil authority must not trust requests")
	}
	empty, err := NewTrustedOrigins("")
	if err != nil {
		t.Fatalf("NewTrustedOrigins(\"\"): %v", err)
	}
	if !empty.Empty() {
		t.Error("empty string must produce an empty authority")
	}
}

func TestRequestTrustedOriginAndReferer(t *testing.T) {
	trusted, err := NewTrustedOrigins("http://localhost:3000")
	if err != nil {
		t.Fatalf("NewTrustedOrigins: %v", err)
	}

	// Origin header: exact trust.
	r := httptest.NewRequest("POST", "/api/sales", nil)
	r.Header.Set("Origin", "http://localhost:3000")
	if !trusted.RequestTrusted(r) {
		t.Error("trusted Origin must pass")
	}
	r.Header.Set("Origin", "https://evil.example")
	if trusted.RequestTrusted(r) {
		t.Error("untrusted Origin must fail")
	}

	// Referer fallback: the referer's origin must be trusted.
	r = httptest.NewRequest("POST", "/api/sales", nil)
	r.Header.Set("Referer", "http://localhost:3000/sales/new")
	if !trusted.RequestTrusted(r) {
		t.Error("trusted Referer origin must pass")
	}
	r.Header.Set("Referer", "https://evil.example/")
	if trusted.RequestTrusted(r) {
		t.Error("untrusted Referer origin must fail")
	}

	// Neither header: fail closed.
	r = httptest.NewRequest("POST", "/api/sales", nil)
	if trusted.RequestTrusted(r) {
		t.Error("no Origin and no Referer must fail closed")
	}
}

func TestFirstPartyClient(t *testing.T) {
	// The closed vocabulary: each first-party native platform passes.
	for _, value := range []string{"android", "ios"} {
		r := httptest.NewRequest("POST", "/api/auth/login", nil)
		r.Header.Set(ClientIdentityHeader, value)
		if !FirstPartyClient(r) {
			t.Errorf("FirstPartyClient with %q: false, want true (first-party native platform)", value)
		}
	}

	// Unknown values are NOT first-party native clients — the vocabulary is
	// closed (an attacker-chosen or future value must not ride the seam
	// until this repository deliberately admits it).
	for _, value := range []string{"web", "browser", "android-native", "Android", "ANDROID", "native", "electron", "curl", "x"} {
		r := httptest.NewRequest("POST", "/api/auth/login", nil)
		r.Header.Set(ClientIdentityHeader, value)
		if FirstPartyClient(r) {
			t.Errorf("FirstPartyClient with %q: true, want false (outside the closed vocabulary)", value)
		}
	}

	// Absent header: not a native client (browsers and plain HTTP clients
	// send nothing here — the origin/referer routes are their only paths).
	r := httptest.NewRequest("POST", "/api/auth/login", nil)
	if FirstPartyClient(r) {
		t.Error("FirstPartyClient without the header: true, want false")
	}

	// Empty value: same as absent.
	r = httptest.NewRequest("POST", "/api/auth/login", nil)
	r.Header.Set(ClientIdentityHeader, "")
	if FirstPartyClient(r) {
		t.Error("FirstPartyClient with an empty value: true, want false")
	}

	// The canonical header name is part of the wire contract shared with
	// the React Native transport (mobile/src/platform/api/client.ts).
	if ClientIdentityHeader != "X-FusionOne-Client" {
		t.Errorf("ClientIdentityHeader = %q, want X-FusionOne-Client", ClientIdentityHeader)
	}
}
