// Copyright (c) 2026 developerasaad
// All rights reserved.

// AWS Signature Version 4 signing for the R2 S3-compatible API, implemented
// with the standard library only (crypto/hmac + crypto/sha256). This is the
// exact canonical-request algorithm from the S3 SigV4 reference; it exists
// here so the R2 adapter needs no SDK dependency.
//
// Two signing modes:
//
//   - Header signing (direct operations): an Authorization header carries
//     the signature; the signed headers list every header sent except
//     User-Agent and the trace/profiling hop-by-hop headers.
//   - Query presigning (PresignGet): the signature and credentials ride in
//     the query string; the only signed header is host. Payload hash is
//     UNSIGNED-PAYLOAD (a GET with no body).
package objectstorage

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

// sigV4 constants for the R2 S3-compatible surface.
const (
	sigV4Algorithm   = "AWS4-HMAC-SHA256"
	sigV4Service     = "s3"
	sigV4R2Region    = "auto"
	unsignedPayload  = "UNSIGNED-PAYLOAD"
	emptyPayloadHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
)

// hmacSHA256 computes HMAC-SHA256(key, data).
func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return mac.Sum(nil)
}

// sha256Hex returns the hex-encoded SHA-256 digest of data.
func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// sigV4SigningKey derives the signing key:
// kSecret → kDate → kRegion → kService → kSigning.
func sigV4SigningKey(secretKey, date, region, service string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+secretKey), []byte(date))
	kRegion := hmacSHA256(kDate, []byte(region))
	kService := hmacSHA256(kRegion, []byte(service))
	return hmacSHA256(kService, []byte("aws4_request"))
}

// uriEncodePathSegment encodes one path segment per RFC 3986: unreserved
// characters (A-Za-z0-9-._~) and '/' pass through; everything else is
// percent-encoded uppercase. When slashSafe is false, '/' is encoded too
// (used for query values).
func uriEncode(value string, slashSafe bool) string {
	var b strings.Builder
	for i := 0; i < len(value); i++ {
		c := value[i]
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9',
			c == '-', c == '.', c == '_', c == '~':
			b.WriteByte(c)
		case c == '/' && slashSafe:
			b.WriteByte(c)
		default:
			const hexDigits = "0123456789ABCDEF"
			b.WriteByte('%')
			b.WriteByte(hexDigits[c>>4])
			b.WriteByte(hexDigits[c&0x0f])
		}
	}
	return b.String()
}

// canonicalURI builds the S3 path-style canonical URI: /{bucket}/{key}
// with each key segment URI-encoded.
func canonicalURI(bucket, key string) string {
	return "/" + uriEncode(bucket, true) + "/" + uriEncode(key, true)
}

// signedHeadersValue extracts the signed header names, lowercase and
// semicolon-joined in the order they appear in the canonical headers.
func signedHeadersValue(names []string) string {
	sorted := make([]string, len(names))
	copy(sorted, names)
	sort.Strings(sorted)
	return strings.Join(sorted, ";")
}

// canonicalHeadersValue renders the canonical header block: every header
// as name:trimmed-values-collapse-whitespace, one entry per line, sorted by
// name, with a trailing newline.
func canonicalHeadersValue(headers map[string]string, names []string) string {
	sorted := make([]string, len(names))
	copy(sorted, names)
	sort.Strings(sorted)
	var b strings.Builder
	for _, name := range sorted {
		b.WriteString(name)
		b.WriteByte(':')
		b.WriteString(collapseSpaces(headers[name]))
		b.WriteByte('\n')
	}
	return b.String()
}

// collapseSpaces trims and collapses internal whitespace runs, matching the
// SigV4 header-value normalization.
func collapseSpaces(value string) string {
	value = strings.TrimSpace(value)
	if !strings.Contains(value, "  ") {
		return value
	}
	fields := strings.Fields(value)
	return strings.Join(fields, " ")
}

// canonicalQueryString renders sorted, URI-encoded query parameters
// (values encoded with '/' escaped).
func canonicalQueryString(params map[string]string) string {
	if len(params) == 0 {
		return ""
	}
	names := make([]string, 0, len(params))
	for name := range params {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for i, name := range names {
		if i > 0 {
			b.WriteByte('&')
		}
		b.WriteString(uriEncode(name, false))
		b.WriteByte('=')
		b.WriteString(uriEncode(params[name], false))
	}
	return b.String()
}

// stringToSign builds the SigV4 string-to-sign.
func stringToSign(amzDate, credentialScope, canonicalRequest string) string {
	return sigV4Algorithm + "\n" +
		amzDate + "\n" +
		credentialScope + "\n" +
		sha256Hex([]byte(canonicalRequest))
}

// credentialScope builds <date>/<region>/s3/aws4_request.
func credentialScope(date, region string) string {
	return date + "/" + region + "/" + sigV4Service + "/aws4_request"
}

// amzDateTime renders the SigV4 timestamp pair: (compact 20130524T000000Z,
// date 20130524).
func amzDateTime(t time.Time) (string, string) {
	stamp := t.UTC().Format("20060102T150405Z")
	return stamp, stamp[:8]
}

// signRequest applies SigV4 header signing to req in place. payloadHash is
// the hex SHA-256 of the request body (or emptyPayloadHash /
// unsignedPayload). extraHeaders are additional headers to sign (e.g.
// If-None-Match) alongside host, x-amz-content-sha256, x-amz-date and any
// content-type. The Authorization header is set.
func signRequest(req *http.Request, payloadHash, accessKeyID, secretKey, region string, extraHeaders map[string]string, t time.Time) {
	amzDate, date := amzDateTime(t)
	scope := credentialScope(date, region)

	// Assemble the signed header set: the request's own headers (except
	// hop-by-hop) plus the extra headers.
	headers := map[string]string{}
	names := make([]string, 0, 8)
	for name, values := range req.Header {
		lower := strings.ToLower(name)
		if lower == "user-agent" || lower == "authorization" {
			continue
		}
		if len(values) == 0 {
			continue
		}
		headers[lower] = values[0]
		names = append(names, lower)
	}
	for name, value := range extraHeaders {
		lower := strings.ToLower(name)
		if _, exists := headers[lower]; !exists {
			names = append(names, lower)
		}
		headers[lower] = value
	}
	// host is always signed.
	headers["host"] = req.URL.Host
	if !containsName(names, "host") {
		names = append(names, "host")
	}
	headers["x-amz-date"] = amzDate
	if !containsName(names, "x-amz-date") {
		names = append(names, "x-amz-date")
	}
	headers["x-amz-content-sha256"] = payloadHash
	if !containsName(names, "x-amz-content-sha256") {
		names = append(names, "x-amz-content-sha256")
	}

	// Canonical request: method, URI, empty query, headers, signed list,
	// payload hash.
	canonicalRequest := strings.Join([]string{
		req.Method,
		req.URL.EscapedPath(),
		canonicalQueryString(nil),
		canonicalHeadersValue(headers, names),
		signedHeadersValue(names),
		payloadHash,
	}, "\n")

	sts := stringToSign(amzDate, scope, canonicalRequest)
	signature := hex.EncodeToString(hmacSHA256(sigV4SigningKey(secretKey, date, region, sigV4Service), []byte(sts)))

	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("x-amz-content-sha256", payloadHash)
	req.Header.Set("Authorization", sigV4Algorithm+" Credential="+accessKeyID+"/"+scope+
		", SignedHeaders="+signedHeadersValue(names)+", Signature="+signature)
}

// presignGetURL builds a SigV4 query-presigned GET URL. ttl must be within
// the S3 bounds (1s..7 days).
func presignGetURL(endpoint, bucket, key, accessKeyID, secretKey, region string, ttl time.Duration, t time.Time) string {
	amzDate, date := amzDateTime(t)
	scope := credentialScope(date, region)
	expires := int64(ttl / time.Second)

	// Presign query parameters (X-Amz-* names sort before nothing else
	// matters — canonicalQueryString sorts them).
	params := map[string]string{
		"X-Amz-Algorithm":     sigV4Algorithm,
		"X-Amz-Credential":    accessKeyID + "/" + scope,
		"X-Amz-Date":          amzDate,
		"X-Amz-Expires":       strconv.FormatInt(expires, 10),
		"X-Amz-SignedHeaders": "host",
	}

	// Canonical request for presigning: the payload hash line is the
	// literal UNSIGNED-PAYLOAD marker — REQUIRED by Cloudflare R2 (verified
	// against the live endpoint: the empty-string hash is rejected with
	// SignatureDoesNotMatch).
	canonicalRequest := strings.Join([]string{
		http.MethodGet,
		canonicalURI(bucket, key),
		canonicalQueryString(params),
		"host:" + presignHost(endpoint) + "\n",
		"host",
		unsignedPayload, // the UNSIGNED-PAYLOAD marker (R2 requirement)
	}, "\n")

	sts := stringToSign(amzDate, scope, canonicalRequest)
	signature := hex.EncodeToString(hmacSHA256(sigV4SigningKey(secretKey, date, region, sigV4Service), []byte(sts)))

	// The final URL keeps the same parameters plus the signature.
	query := canonicalQueryString(params) + "&X-Amz-Signature=" + signature
	return strings.TrimRight(endpoint, "/") + canonicalURI(bucket, key) + "?" + query
}

// presignHost extracts the host (with optional port) from an endpoint URL.
func presignHost(endpoint string) string {
	trimmed := strings.TrimPrefix(strings.TrimPrefix(endpoint, "https://"), "http://")
	return strings.TrimRight(trimmed, "/")
}

// containsName reports whether names contains name.
func containsName(names []string, name string) bool {
	for _, n := range names {
		if n == name {
			return true
		}
	}
	return false
}
