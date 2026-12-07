// Copyright (c) 2026 developerasaad
// All rights reserved.

// SigV4 known-answer and helper unit tests. The header-signing test uses
// the worked example from the AWS S3 documentation ("Authenticating
// Requests: Using the Authorization Header" — GET /test.txt with a Range
// header), proving the canonical-request pipeline byte-for-byte against an
// independent reference rather than only against itself.
package objectstorage

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

// TestSignRequestAWSDocumentedExample is the AWS S3 SigV4 worked example:
// GET /test.txt from examplebucket.s3.amazonaws.com with Range: bytes=0-9
// at 2013-05-24T00:00:00Z, region us-east-1, AKIDEXAMPLE — the documented
// signature is f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41.
func TestSignRequestAWSDocumentedExample(t *testing.T) {
	req, err := http.NewRequest(http.MethodGet, "https://examplebucket.s3.amazonaws.com/test.txt", nil)
	if err != nil {
		t.Fatal(err)
	}
	stamp := time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC)
	signRequest(req, emptyPayloadHash, "AKIDEXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "us-east-1",
		map[string]string{"Range": "bytes=0-9"}, stamp)

	auth := req.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20130524/us-east-1/s3/aws4_request, ") {
		t.Fatalf("credential scope wrong: %q", auth)
	}
	if !strings.Contains(auth, "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ") {
		t.Fatalf("signed headers wrong: %q", auth)
	}
	want := "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
	if !strings.HasSuffix(auth, want) {
		t.Fatalf("signature mismatch:\n got %q\nwant suffix %q", auth, want)
	}
	if req.Header.Get("x-amz-date") != "20130524T000000Z" {
		t.Fatalf("x-amz-date wrong: %q", req.Header.Get("x-amz-date"))
	}
}

// TestSignRequestWithBodyAndConditionalHeader signs a PUT with a payload
// and If-None-Match, asserting the deterministic pieces (algorithm,
// credential scope, payload hash header) and that the signature changes
// when the payload changes (body binding).
func TestSignRequestWithBodyAndConditionalHeader(t *testing.T) {
	build := func(bodyHash string) string {
		req, err := http.NewRequest(http.MethodPut, "https://acct.r2.cloudflarestorage.com/b/k", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "image/png")
		signRequest(req, bodyHash, "key", "secret", "auto", map[string]string{"If-None-Match": "*"}, time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC))
		return req.Header.Get("Authorization")
	}
	first := build(sha256Hex([]byte("payload-a")))
	second := build(sha256Hex([]byte("payload-b")))
	if first == second {
		t.Fatal("signature must bind the payload hash")
	}
	for _, auth := range []string{first, second} {
		if !strings.Contains(auth, "SignedHeaders=content-type;host;if-none-match;x-amz-content-sha256;x-amz-date") {
			t.Fatalf("signed headers must include content-type and if-none-match: %q", auth)
		}
		if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=key/20260102/auto/s3/aws4_request, ") {
			t.Fatalf("R2 scope must use region auto: %q", auth)
		}
	}
}

func TestURIEncode(t *testing.T) {
	cases := []struct {
		in        string
		slashSafe bool
		want      string
	}{
		{"a/b/c.png", true, "a/b/c.png"},
		{"a/b c.png", true, "a/b%20c.png"},
		{"a+b", true, "a%2Bb"},
		{"a~b-._c", true, "a~b-._c"},
		{"a/b", false, "a%2Fb"},
		{"key=&&x", false, "key%3D%26%26x"},
		{"ünïcode", true, "%C3%BCn%C3%AFcode"},
	}
	for _, tc := range cases {
		if got := uriEncode(tc.in, tc.slashSafe); got != tc.want {
			t.Errorf("uriEncode(%q, %v) = %q, want %q", tc.in, tc.slashSafe, got, tc.want)
		}
	}
}

func TestCanonicalHeadersValueSortsAndCollapses(t *testing.T) {
	headers := map[string]string{
		"host":       "example.test",
		"x-amz-date": "20260101T000000Z",
		"my-header":  "  a   b  ",
	}
	got := canonicalHeadersValue(headers, []string{"host", "x-amz-date", "my-header"})
	want := "host:example.test\nmy-header:a b\nx-amz-date:20260101T000000Z\n"
	if got != want {
		t.Fatalf("canonical headers:\n got %q\nwant %q", got, want)
	}
}

func TestCanonicalQueryString(t *testing.T) {
	got := canonicalQueryString(map[string]string{
		"X-Amz-Expires":   "300",
		"X-Amz-Algorithm": "AWS4-HMAC-SHA256",
	})
	want := "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300"
	if got != want {
		t.Fatalf("canonical query:\n got %q\nwant %q", got, want)
	}
}

func TestPresignGetURLShapeAndSignatureBinding(t *testing.T) {
	stamp := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	raw := presignGetURL("https://acct.r2.cloudflarestorage.com", "bucket", "party-documents/a b/c.bin",
		"key-id", "secret", "auto", 5*time.Minute, stamp)
	parsed, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Scheme != "https" || parsed.Host != "acct.r2.cloudflarestorage.com" {
		t.Fatalf("host wrong: %s", raw)
	}
	if parsed.EscapedPath() != "/bucket/party-documents/a%20b/c.bin" {
		t.Fatalf("path wrong: %q", parsed.EscapedPath())
	}
	q := parsed.Query()
	if q.Get("X-Amz-Algorithm") != "AWS4-HMAC-SHA256" ||
		q.Get("X-Amz-Credential") != "key-id/20260102/auto/s3/aws4_request" ||
		q.Get("X-Amz-Date") != "20260102T030405Z" ||
		q.Get("X-Amz-Expires") != "300" ||
		q.Get("X-Amz-SignedHeaders") != "host" ||
		q.Get("X-Amz-Signature") == "" {
		t.Fatalf("presign query wrong: %s", raw)
	}
	// Deterministic: same inputs → same URL.
	again := presignGetURL("https://acct.r2.cloudflarestorage.com", "bucket", "party-documents/a b/c.bin",
		"key-id", "secret", "auto", 5*time.Minute, stamp)
	if again != raw {
		t.Fatal("presign must be deterministic for fixed inputs")
	}
	// The signature binds the key.
	other := presignGetURL("https://acct.r2.cloudflarestorage.com", "bucket", "other-key",
		"key-id", "secret", "auto", 5*time.Minute, stamp)
	if other == raw {
		t.Fatal("presign signature must bind the object key")
	}
}
