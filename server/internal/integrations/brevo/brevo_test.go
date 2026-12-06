// Brevo transport contract tests against a deterministic fake provider:
// request authentication headers, expected template/body parameters, the
// success/message-id path, provider 4xx/5xx, timeout/network failure, and
// the no-secrets-in-errors invariant. No real Brevo credentials are used
// or required.
package brevo

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// fakeBrevo captures requests and scripts responses.
type fakeBrevo struct {
	mu sync.Mutex
	// captured request pieces
	apiKey     string
	authHeader string
	body       map[string]any
	// scripting
	status   int // 0 → default 201
	bodyText string
	hang     time.Duration
}

func (f *fakeBrevo) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		status, bodyText, hang := f.status, f.bodyText, f.hang
		f.mu.Unlock()
		if hang > 0 {
			time.Sleep(hang)
		}
		if r.URL.Path != "/v3/smtp/email" || r.Method != http.MethodPost {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		f.mu.Lock()
		f.apiKey = r.Header.Get("api-key")
		f.authHeader = r.Header.Get("Authorization")
		var parsed map[string]any
		_ = json.NewDecoder(r.Body).Decode(&parsed)
		f.body = parsed
		f.mu.Unlock()
		if status == 0 {
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"messageId":"<2026.123@smtp-relay.test>"}`))
			return
		}
		w.WriteHeader(status)
		w.Write([]byte(bodyText))
	})
}

func (f *fakeBrevo) start(t *testing.T) *Client {
	t.Helper()
	server := httptest.NewServer(f.handler())
	t.Cleanup(server.Close)
	return NewClient(Config{
		APIKey:      "xkeysib-test-secret-key",
		SenderEmail: "no-reply@fusiongadgets.in",
		SenderName:  "FUSION ONE",
		Endpoint:    server.URL,
	})
}

func TestBrevoSendTemplateRequestContract(t *testing.T) {
	fake := &fakeBrevo{}
	client := fake.start(t)

	messageID, err := client.SendTemplate(context.Background(), "hello@fusiongadgets.in", 42,
		map[string]string{"OTP_CODE": "123456", "purpose": "sign-in", "expiresIn": "5"})
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if messageID != "<2026.123@smtp-relay.test>" {
		t.Fatalf("message id: %q", messageID)
	}
	if fake.apiKey != "xkeysib-test-secret-key" {
		t.Fatalf("api-key header: %q", fake.apiKey)
	}
	if fake.authHeader != "" {
		t.Fatal("no bearer auth expected (api-key header is the Brevo contract)")
	}
	// Body shape: sender identity, single recipient, template id, params.
	if fake.body["templateId"].(float64) != 42 {
		t.Fatalf("template id: %v", fake.body["templateId"])
	}
	sender := fake.body["sender"].(map[string]any)
	if sender["email"] != "no-reply@fusiongadgets.in" || sender["name"] != "FUSION ONE" {
		t.Fatalf("sender: %v", sender)
	}
	to := fake.body["to"].([]any)[0].(map[string]any)
	if to["email"] != "hello@fusiongadgets.in" {
		t.Fatalf("recipient: %v", to)
	}
	params := fake.body["params"].(map[string]any)
	if params["OTP_CODE"] != "123456" || params["purpose"] != "sign-in" {
		t.Fatalf("params: %v", params)
	}
}

func TestBrevoProvider4xxIsPermanentRejection(t *testing.T) {
	fake := &fakeBrevo{status: http.StatusBadRequest, bodyText: `{"code":"invalid_parameter","message":"templateId is invalid"}`}
	client := fake.start(t)
	_, err := client.SendTemplate(context.Background(), "a@b.test", 1, nil)
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "EMAIL_SENDER_REJECTED" {
		t.Fatalf("4xx must be EMAIL_SENDER_REJECTED, got %v", err)
	}
}

func TestBrevoProvider5xxIsTransient(t *testing.T) {
	fake := &fakeBrevo{status: http.StatusInternalServerError, bodyText: `{"message":"internal"}`}
	client := fake.start(t)
	_, err := client.SendTemplate(context.Background(), "a@b.test", 1, nil)
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("5xx must be EMAIL_SENDER_UNAVAILABLE, got %v", err)
	}
}

func TestBrevo2xxWithoutMessageIDIsTransient(t *testing.T) {
	fake := &fakeBrevo{status: http.StatusOK, bodyText: `{"something":"else"}`}
	client := fake.start(t)
	_, err := client.SendTemplate(context.Background(), "a@b.test", 1, nil)
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("2xx without message id must be transient, got %v", err)
	}
}

func TestBrevoTimeoutIsTransient(t *testing.T) {
	fake := &fakeBrevo{hang: 3 * time.Second}
	client := fake.start(t)
	client.client.Timeout = 100 * time.Millisecond
	_, err := client.SendTemplate(context.Background(), "a@b.test", 1, nil)
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("timeout must be EMAIL_SENDER_UNAVAILABLE, got %v", err)
	}
}

func TestBrevoNetworkFailureIsTransientWithoutSecrets(t *testing.T) {
	client := NewClient(Config{
		APIKey:      "xkeysib-SECRET-VALUE",
		SenderEmail: "no-reply@test",
		Endpoint:    "http://127.0.0.1:1",
	})
	_, err := client.SendTemplate(context.Background(), "a@b.test", 1, nil)
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "EMAIL_SENDER_UNAVAILABLE" {
		t.Fatalf("network failure must be EMAIL_SENDER_UNAVAILABLE, got %v", err)
	}
	if strings.Contains(err.Error(), "xkeysib-SECRET-VALUE") {
		t.Fatal("the API key must never appear in errors")
	}
}

func TestBrevoUnconfiguredFailsClosed(t *testing.T) {
	client := NewClient(Config{})
	if client.Configured() {
		t.Fatal("empty config must not be configured")
	}
	_, err := client.SendTemplate(context.Background(), "a@b.test", 1, nil)
	appErr := apperrors.As(err)
	if appErr == nil || appErr.Code != "EMAIL_SENDER_NOT_CONFIGURED" {
		t.Fatalf("unconfigured must fail closed, got %v", err)
	}
}

func TestBrevoValidation(t *testing.T) {
	client := NewClient(Config{APIKey: "k", SenderEmail: "s@test"})
	if _, err := client.SendTemplate(context.Background(), "", 1, nil); err == nil {
		t.Fatal("empty recipient must be rejected")
	}
	if _, err := client.SendTemplate(context.Background(), "a@b.test", 0, nil); err == nil {
		t.Fatal("zero template id must be rejected")
	}
}
