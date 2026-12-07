// Copyright (c) 2026 developerasaad
// All rights reserved.

// Resend transport contract tests against a deterministic fake provider:
// the exact REST request contract, bearer authentication, template
// references and variables, idempotency headers, acceptance-id parsing,
// rate limiting and Retry-After, error classification, timeout and
// cancellation, invalid responses, and sensitive-data redaction. No real
// Resend credentials are used.
package resend

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// fakeResend captures requests and scripts responses.
type fakeResend struct {
	mu           sync.Mutex
	requests     []capturedRequest
	status       int
	body         string
	headers      map[string]string
	handlerFuncs []func(r *http.Request)
}

type capturedRequest struct {
	Method string
	Path   string
	Auth   string
	Key    string
	Body   string
	CType  string
}

func (f *fakeResend) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.requests = append(f.requests, capturedRequest{
			Method: r.Method, Path: r.URL.Path,
			Auth:  r.Header.Get("Authorization"),
			Key:   r.Header.Get("Idempotency-Key"),
			Body:  string(body),
			CType: r.Header.Get("Content-Type"),
		})
		// Snapshot the scripted response under the SAME lock — the
		// concurrent-send test drives parallel requests through here and
		// read/write of the shared script fields would race otherwise.
		status, bodyText := f.status, f.body
		headers := make(map[string]string, len(f.headers))
		for k, v := range f.headers {
			headers[k] = v
		}
		f.mu.Unlock()
		for _, extra := range f.handlerFuncs {
			extra(r)
		}
		if status == 0 {
			status = 200
		}
		for k, v := range headers {
			w.Header().Set(k, v)
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(bodyText))
	})
}

func (f *fakeResend) start(t *testing.T) *Client {
	t.Helper()
	srv := httptest.NewServer(f.handler())
	t.Cleanup(srv.Close)
	return NewClient(Config{
		APIKey:         "re_test_secret_KEY",
		Endpoint:       srv.URL,
		RequestTimeout: 2 * time.Second,
	})
}

func (f *fakeResend) last(t *testing.T) capturedRequest {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests) == 0 {
		t.Fatal("no request was made")
	}
	return f.requests[len(f.requests)-1]
}

func TestResendSendTemplateRequestContract(t *testing.T) {
	fake := &fakeResend{body: `{"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}`}
	client := fake.start(t)

	id, err := client.SendTemplate(context.Background(),
		"user@example.com", "security-verification",
		Variables{"OTP_CODE": "482193", "PURPOSE": "Sign in", "EXPIRY_MINUTES": 5},
		"otp:0d1e2f3a-4b5c-6d7e-8f9a-bcdef0123456")
	if err != nil {
		t.Fatal(err)
	}
	if id != "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" {
		t.Fatalf("acceptance id = %q", id)
	}

	req := fake.last(t)
	if req.Method != http.MethodPost || req.Path != "/emails" {
		t.Fatalf("request line: %s %s", req.Method, req.Path)
	}
	if req.Auth != "Bearer re_test_secret_KEY" {
		t.Fatalf("authorization = %q", req.Auth)
	}
	if req.CType != "application/json" {
		t.Fatalf("content-type = %q", req.CType)
	}
	if req.Key != "otp:0d1e2f3a-4b5c-6d7e-8f9a-bcdef0123456" {
		t.Fatalf("idempotency key = %q", req.Key)
	}

	// The payload is EXACTLY the template contract: to + template
	// {id, variables}; html/text/from/subject are FORBIDDEN (the published
	// template owns them).
	var payload map[string]any
	if err := json.Unmarshal([]byte(req.Body), &payload); err != nil {
		t.Fatal(err)
	}
	to, ok := payload["to"].([]any)
	if !ok || len(to) != 1 || to[0] != "user@example.com" {
		t.Fatalf("to = %v", payload["to"])
	}
	for _, forbidden := range []string{"html", "text", "react", "from", "subject"} {
		if _, present := payload[forbidden]; present {
			t.Fatalf("template send must not carry %q", forbidden)
		}
	}
	tmpl, ok := payload["template"].(map[string]any)
	if !ok {
		t.Fatalf("template = %v", payload["template"])
	}
	if tmpl["id"] != "security-verification" {
		t.Fatalf("template id = %v", tmpl["id"])
	}
	vars, ok := tmpl["variables"].(map[string]any)
	if !ok {
		t.Fatalf("variables = %v", tmpl["variables"])
	}
	if vars["OTP_CODE"] != "482193" || vars["PURPOSE"] != "Sign in" {
		t.Fatalf("variables = %v", vars)
	}
	if exp, got := vars["EXPIRY_MINUTES"].(float64); exp != 5 {
		t.Fatalf("expiry variable = %v (want the number 5)", got)
	}

	// The API key never appears anywhere in the request body.
	if strings.Contains(req.Body, "re_test_secret_KEY") {
		t.Fatal("the API key leaked into the request body")
	}
}

func TestResendStableVariableSerialization(t *testing.T) {
	// Identical variable sets serialize byte-identically (Go maps marshal
	// with sorted keys) — the idempotency payload stays stable across
	// retries of one logical send.
	fake := &fakeResend{body: `{"id":"abc"}`}
	client := fake.start(t)
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"},
		"alert-email:1")
	if err != nil {
		t.Fatal(err)
	}
	body1 := fake.last(t).Body
	fake2 := &fakeResend{body: `{"id":"abc"}`}
	client2 := fake2.start(t)
	_, err = client2.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"APP_URL": "https://x", "MESSAGE": "M", "TITLE": "T"},
		"alert-email:1")
	if err != nil {
		t.Fatal(err)
	}
	if body1 != fake2.last(t).Body {
		t.Fatalf("variable order changed the payload:\n%s\n%s", body1, fake2.last(t).Body)
	}
}

func TestResendEmptyVariablesOmitted(t *testing.T) {
	fake := &fakeResend{body: `{"id":"abc"}`}
	client := fake.start(t)
	if _, err := client.SendTemplate(context.Background(), "a@b.co", "account-setup",
		nil, "notify:1"); err != nil {
		t.Fatal(err)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(fake.last(t).Body), &payload); err != nil {
		t.Fatal(err)
	}
	tmpl := payload["template"].(map[string]any)
	if _, present := tmpl["variables"]; present {
		t.Fatalf("empty variables must be omitted: %v", tmpl)
	}
}

func TestResendErrorClassification(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		body       string
		headers    map[string]string
		wantCode   string
		wantDetail string
	}{
		{"invalid api key", 401, `{"name":"validation_error","message":"API key is invalid"}`, nil, "EMAIL_SENDER_REJECTED", "validation_error"},
		{"missing key", 401, `{"name":"missing_api_key","message":"Missing API Key"}`, nil, "EMAIL_SENDER_REJECTED", "missing_api_key"},
		{"domain not verified", 403, `{"name":"validation_error","message":"The domain.com domain is not verified"}`, nil, "EMAIL_SENDER_REJECTED", "validation_error"},
		{"suspended key", 403, `{"name":"suspended_api_key","message":"This API key is suspended"}`, nil, "EMAIL_SENDER_REJECTED", "suspended_api_key"},
		{"validation 400", 400, `{"name":"validation_error","message":"An error was found with one or more fields"}`, nil, "EMAIL_SENDER_REJECTED", "validation_error"},
		{"validation 422", 422, `{"name":"missing_required_field","message":"missing fields"}`, nil, "EMAIL_SENDER_REJECTED", "missing_required_field"},
		{"bad idempotency key", 400, `{"name":"invalid_idempotency_key","message":"keys must be 1-256 chars"}`, nil, "EMAIL_SENDER_REJECTED", "invalid_idempotency_key"},
		{"conflicting idempotent request", 409, `{"name":"invalid_idempotent_request","message":"body modified"}`, nil, "EMAIL_SENDER_REJECTED", "invalid_idempotent_request"},
		{"concurrent idempotent requests", 409, `{"name":"concurrent_idempotent_requests","message":"in progress"}`, nil, "EMAIL_SENDER_UNAVAILABLE", "concurrent_idempotent_requests"},
		{"rate limit", 429, `{"name":"rate_limit_exceeded","message":"Too many requests"}`, map[string]string{"Retry-After": "7"}, "EMAIL_SENDER_RATE_LIMITED", "rate_limit_exceeded"},
		{"daily quota", 429, `{"name":"daily_quota_exceeded","message":"daily quota"}`, nil, "EMAIL_SENDER_QUOTA", "daily_quota_exceeded"},
		{"monthly quota", 429, `{"name":"monthly_quota_exceeded","message":"monthly quota"}`, nil, "EMAIL_SENDER_QUOTA", "monthly_quota_exceeded"},
		{"server error", 500, `{"name":"application_error","message":"unexpected"}`, nil, "EMAIL_SENDER_UNAVAILABLE", "application_error"},
		{"service unavailable", 503, `{"name":"service_unavailable","message":"API unavailable"}`, nil, "EMAIL_SENDER_UNAVAILABLE", "service_unavailable"},
		{"unexpected status", 418, `{"name":"teapot"}`, nil, "EMAIL_SENDER_UNAVAILABLE", "teapot"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			fake := &fakeResend{status: c.status, body: c.body, headers: c.headers}
			client := fake.start(t)
			_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
				Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "key-1")
			if err == nil {
				t.Fatal("expected an error")
			}
			appErr := errFor(t, err)
			if appErr.Code != c.wantCode {
				t.Fatalf("code = %s, want %s (%v)", appErr.Code, c.wantCode, err)
			}
			if appErr.Details["providerError"] != c.wantDetail {
				t.Fatalf("providerError detail = %q, want %q", appErr.Details["providerError"], c.wantDetail)
			}
			if appErr.Details["provider"] != "resend" {
				t.Fatalf("provider detail = %q", appErr.Details["provider"])
			}
		})
	}
}

func TestResendRateLimitRetryAfterSurfaced(t *testing.T) {
	fake := &fakeResend{
		status:  429,
		body:    `{"name":"rate_limit_exceeded","message":"Too many requests"}`,
		headers: map[string]string{"Retry-After": "23"},
	}
	client := fake.start(t)
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "key-1")
	if err == nil {
		t.Fatal("expected an error")
	}
	appErr := errFor(t, err)
	if appErr.Details["retryAfterSeconds"] != "23" {
		t.Fatalf("retryAfterSeconds = %q, want 23", appErr.Details["retryAfterSeconds"])
	}
	if !appErr.Retryable {
		t.Fatal("rate limiting must be retryable")
	}
}

func TestResendMalformedSuccessIsUncertain(t *testing.T) {
	// 2xx WITHOUT an acceptance id: acceptance cannot be proven and
	// non-delivery cannot be claimed — an uncertain, transient outcome.
	fake := &fakeResend{status: 200, body: `{"unexpected":"shape"}`}
	client := fake.start(t)
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "key-1")
	if err == nil {
		t.Fatal("expected an uncertain-outcome error")
	}
	if code := errFor(t, err).Code; code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("code = %s, want EMAIL_SENDER_UNAVAILABLE", code)
	}
}

func TestResendUnreachableIsTransient(t *testing.T) {
	// A server that is up but closes connections mid-flight behaves like
	// an unreachable provider — the outcome is uncertain, never "unsent".
	client := NewClient(Config{
		APIKey:         "re_test",
		Endpoint:       "http://127.0.0.1:1", // nothing listens
		RequestTimeout: 1 * time.Second,
	})
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "key-1")
	if err == nil {
		t.Fatal("expected an error")
	}
	if code := errFor(t, err).Code; code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("code = %s, want EMAIL_SENDER_UNAVAILABLE", code)
	}
}

func TestResendTimeoutAndCancellation(t *testing.T) {
	// Provider slower than the client timeout → uncertain unavailability.
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(3 * time.Second)
		_, _ = w.Write([]byte(`{"id":"late"}`))
	}))
	t.Cleanup(slow.Close)
	client := NewClient(Config{APIKey: "re_test", Endpoint: slow.URL, RequestTimeout: 200 * time.Millisecond})
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "key-1")
	if err == nil {
		t.Fatal("expected a timeout error")
	}
	if code := errFor(t, err).Code; code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("timeout code = %s, want EMAIL_SENDER_UNAVAILABLE", code)
	}

	// Context cancellation mid-send is a deliberate abort, not a
	// provider condition.
	fake := &fakeResend{status: 200, body: `{"id":"never"}`}
	client2 := fake.start(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = client2.SendTemplate(ctx, "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "key-1")
	if err == nil {
		t.Fatal("expected cancellation to fail the send")
	}
}

func TestResendNoRedirectFollowing(t *testing.T) {
	// A hostile redirect must never be followed (credential forwarding).
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("the redirect target must never be reached")
		w.WriteHeader(200)
	}))
	t.Cleanup(target.Close)
	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL+"/steal", http.StatusFound)
	}))
	t.Cleanup(redirector.Close)
	client := NewClient(Config{APIKey: "re_test", Endpoint: redirector.URL})
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "key-1")
	if err == nil {
		t.Fatal("the redirect response must not be treated as acceptance")
	}
	if code := errFor(t, err).Code; code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("redirect code = %s", code)
	}
}

func TestResendNotConfiguredFailsClosed(t *testing.T) {
	client := NewClient(Config{})
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert", nil, "key-1")
	if err == nil || errFor(t, err).Code != "EMAIL_SENDER_NOT_CONFIGURED" {
		t.Fatalf("unconfigured client must fail closed, got %v", err)
	}
}

func TestResendIntentValidation(t *testing.T) {
	fake := &fakeResend{body: `{"id":"abc"}`}
	client := fake.start(t)
	cases := []struct {
		name, to, template, key string
		vars                    Variables
	}{
		{"empty recipient", "", "system-alert", "k", Variables{}},
		{"empty template", "a@b.co", "", "k", Variables{}},
		{"empty key", "a@b.co", "system-alert", "", Variables{}},
		{"overlong key", "a@b.co", "system-alert", strings.Repeat("k", 257), Variables{}},
		{"bad variable type", "a@b.co", "system-alert", "k", Variables{"X": struct{}{}}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := client.SendTemplate(context.Background(), c.to, c.template, c.vars, c.key)
			if err == nil || errFor(t, err).Code != "EMAIL_INTENT_INVALID" {
				t.Fatalf("want EMAIL_INTENT_INVALID, got %v", err)
			}
		})
	}
}

func TestResendSensitiveDataRedaction(t *testing.T) {
	// Error causes carry the (clipped) provider response for diagnostics,
	// but the API key never appears in ANY error string, and variable
	// values (an OTP code) never ride error details.
	fake := &fakeResend{
		status: 422,
		body:   `{"name":"validation_error","message":"template variables missing"}`,
	}
	client := fake.start(t) // key: re_test_secret_KEY
	_, err := client.SendTemplate(context.Background(), "user@example.com", "security-verification",
		Variables{"OTP_CODE": "482193"}, "otp:abc")
	if err == nil {
		t.Fatal("expected a rejection")
	}
	appErr := errFor(t, err)
	full := err.Error()
	for _, v := range appErr.Details {
		full += " " + v
	}
	if strings.Contains(full, "re_test_secret_KEY") {
		t.Fatalf("API key leaked into an error: %s", full)
	}
	if strings.Contains(full, "482193") {
		t.Fatalf("OTP code leaked into an error: %s", full)
	}
}

func TestResendClipsLargeErrorBodies(t *testing.T) {
	fake := &fakeResend{status: 500, body: strings.Repeat("x", 100_000)}
	client := fake.start(t)
	_, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
		Variables{"TITLE": "T", "MESSAGE": "M", "APP_URL": "https://x"}, "k")
	if err == nil {
		t.Fatal("expected an error")
	}
	if len(err.Error()) > 4096 {
		t.Fatalf("error text is unbounded: %d bytes", len(err.Error()))
	}
}

func TestResendSharedClientConcurrency(t *testing.T) {
	// One client, concurrent sends: safe for concurrent use.
	fake := &fakeResend{body: `{"id":"abc"}`}
	client := fake.start(t)
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if _, err := client.SendTemplate(context.Background(), "a@b.co", "system-alert",
				Variables{"TITLE": "T"}, "key-run"); err != nil {
				t.Errorf("concurrent send %d: %v", i, err)
			}
		}(i)
	}
	wg.Wait()
}

// errFor asserts the error is an application error and returns it.
func errFor(t *testing.T, err error) *apperrors.Error {
	t.Helper()
	appErr, ok := err.(*apperrors.Error)
	if !ok {
		t.Fatalf("error is not an application error: %v", err)
	}
	return appErr
}
