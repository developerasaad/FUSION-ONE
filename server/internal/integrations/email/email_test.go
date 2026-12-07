// Copyright (c) 2026 developerasaad
// All rights reserved.

// The canonical email-contract unit tests: the typed constructors'
// validation canons, the catalogue's variable contracts, and the outbox
// intent rebuild (the durable JSON round-trip).
package email

import (
	"encoding/json"
	"strings"
	"testing"
)

// encodeVariables serializes an intent's variables the way the durable
// outbox stores them (JSON object).
func encodeVariables(variables map[string]any) ([]byte, error) {
	if len(variables) == 0 {
		return nil, nil
	}
	return json.Marshal(variables)
}

func TestSecurityVerificationContract(t *testing.T) {
	intent, err := NewSecurityVerification("user@example.com", "482193", "Sign in", 5, "otp:abc123")
	if err != nil {
		t.Fatal(err)
	}
	if intent.Template != TemplateSecurityVerification || intent.To != "user@example.com" || intent.IdempotencyKey != "otp:abc123" {
		t.Fatalf("intent = %+v", intent)
	}
	if v := intent.Variables["OTP_CODE"]; v != "482193" {
		t.Fatalf("OTP_CODE = %v", v)
	}
	if v := intent.Variables["PURPOSE"]; v != "Sign in" {
		t.Fatalf("PURPOSE = %v", v)
	}
	if v := intent.Variables["EXPIRY_MINUTES"]; v != 5 {
		t.Fatalf("EXPIRY_MINUTES = %v (must be the ACTUAL remaining validity)", v)
	}
}

func TestCatalogueURLContracts(t *testing.T) {
	cases := []struct {
		name     string
		build    func() (Delivery, error)
		template string
	}{
		{"account-setup", func() (Delivery, error) {
			return NewAccountSetup("u@e.co", "http://localhost:3000/account-setup", "notify:1")
		}, TemplateAccountSetup},
		{"account-setup-reminder", func() (Delivery, error) {
			return NewAccountSetupReminder("u@e.co", "http://localhost:3000/account-setup", "notify:2")
		}, TemplateAccountSetupReminder},
		{"password-reset-notification", func() (Delivery, error) {
			return NewPasswordResetNotification("u@e.co", "http://localhost:3000", "notify:3")
		}, TemplatePasswordResetNotification},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			intent, err := c.build()
			if err != nil {
				t.Fatal(err)
			}
			if intent.Template != c.template {
				t.Fatalf("template = %q, want %q", intent.Template, c.template)
			}
			url, ok := intent.Variables["APP_URL"].(string)
			if !ok || url == "" {
				t.Fatalf("APP_URL = %v", intent.Variables["APP_URL"])
			}
			// The static-route safety: no token, no query string.
			if url, ok := intent.Variables["APP_URL"].(string); ok {
				if len(url) > 500 || (containsAny(url, "?", "token=")) {
					t.Fatalf("APP_URL must be a static http(s) route, got %q", url)
				}
			}
		})
	}
}

func TestAlertContracts(t *testing.T) {
	for _, c := range []struct {
		name     string
		template string
		build    func() (Delivery, error)
	}{
		{"security-alert", TemplateSecurityAlert, func() (Delivery, error) {
			return NewSecurityAlert("u@e.co", "Owner access granted", "The account x was granted OWNER access.", "https://app.example.com", "notify:4")
		}},
		{"system-alert", TemplateSystemAlert, func() (Delivery, error) {
			return NewSystemAlert("u@e.co", "Message delivery interrupted", "Outbound messaging paused.", "https://app.example.com", "notify:5")
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			intent, err := c.build()
			if err != nil {
				t.Fatal(err)
			}
			if intent.Template != c.template {
				t.Fatalf("template = %q", intent.Template)
			}
			for _, key := range []string{"TITLE", "MESSAGE", "APP_URL"} {
				if _, ok := intent.Variables[key]; !ok {
					t.Fatalf("missing variable %q: %+v", key, intent.Variables)
				}
			}
		})
	}
}

func TestIntentValidationRejections(t *testing.T) {
	cases := []struct {
		name  string
		build func() (Delivery, error)
	}{
		{"bad recipient", func() (Delivery, error) {
			return NewSecurityVerification("not-an-address", "123456", "Sign in", 5, "k")
		}},
		{"empty code", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "", "Sign in", 5, "k")
		}},
		{"overlong code", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "12345678901234567", "Sign in", 5, "k")
		}},
		{"missing purpose", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", "", 5, "k")
		}},
		{"zero expiry", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", "Sign in", 0, "k")
		}},
		{"empty identity", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", "Sign in", 5, "")
		}},
		{"non-http url", func() (Delivery, error) {
			return NewAccountSetup("u@e.co", "ftp://x", "k")
		}},
		{"javascript url", func() (Delivery, error) {
			return NewAccountSetup("u@e.co", "javascript:alert(1)", "k")
		}},
		{"tokenized url", func() (Delivery, error) {
			return NewAccountSetup("u@e.co", "http://localhost:3000/account-setup?token=secret", "k")
		}},
		{"empty alert title", func() (Delivery, error) {
			return NewSecurityAlert("u@e.co", "", "m", "http://localhost:3000", "k")
		}},
		{"empty alert message", func() (Delivery, error) {
			return NewSystemAlert("u@e.co", "t", "", "http://localhost:3000", "k")
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if _, err := c.build(); err == nil {
				t.Fatal("the intent must be rejected")
			}
		})
	}
}

func TestOutboxIntentRebuildRoundTrip(t *testing.T) {
	// The durable JSON round-trip: the stored template_variables must
	// rehydrate the intent's variables EXACTLY (a regression here sends
	// template emails with NO variables — the provider then rejects or
	// renders an empty email).
	original, err := NewSystemAlert("u@e.co", "T", "M", "http://localhost:3000", "alert:1")
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := encodeVariables(original.Variables)
	if err != nil {
		t.Fatal(err)
	}
	rebuilt, err := NewOutboxDelivery("u@e.co", TemplateSystemAlert, encoded, "alert:1")
	if err != nil {
		t.Fatal(err)
	}
	if rebuilt.Template != original.Template || rebuilt.IdempotencyKey != original.IdempotencyKey {
		t.Fatalf("rebuilt = %+v", rebuilt)
	}
	for _, key := range []string{"TITLE", "MESSAGE", "APP_URL"} {
		if rebuilt.Variables[key] != original.Variables[key] {
			t.Fatalf("variable %q: rebuilt %v != original %v", key, rebuilt.Variables[key], original.Variables[key])
		}
	}

	// A malformed stored intent is rejected centrally (never an unvalidated
	// provider payload).
	if _, err := NewOutboxDelivery("u@e.co", TemplateSystemAlert, []byte(`{"TITLE":`), "k"); err == nil {
		t.Fatal("malformed stored variables must be rejected")
	}
	// A stored non-object variables shape is rejected.
	if _, err := NewOutboxDelivery("u@e.co", TemplateSystemAlert, []byte(`["array"]`), "k"); err == nil {
		t.Fatal("non-object stored variables must be rejected")
	}
}

func TestLogSenderDevelopmentCapture(t *testing.T) {
	var loggedFormat string
	var loggedArgs []any
	sender := NewLogSender(func(format string, args ...any) {
		loggedFormat, loggedArgs = format, args
	})
	acceptance, err := sender.Send(nil, Delivery{
		To: "user@example.com", Template: TemplateSecurityVerification,
		Variables: map[string]any{"OTP_CODE": "482193"}, IdempotencyKey: "otp:1",
	})
	if err != nil || acceptance == "" {
		t.Fatalf("dev outbox must accept: %q %v", acceptance, err)
	}
	// The dev log line carries the MASKED recipient (never the full
	// address) and the intent facts (this is the documented dev capture
	// contract — the code is visible to the operator through the log).
	if !strings.Contains(loggedFormat, "to=%s template=%s") || len(loggedArgs) < 3 {
		t.Fatalf("log shape: %q %v", loggedFormat, loggedArgs)
	}
	masked, _ := loggedArgs[0].(string)
	if masked != "us***@example.com" {
		t.Fatalf("recipient must be masked in the dev log, got %q", masked)
	}
	if template, _ := loggedArgs[1].(string); template != TemplateSecurityVerification {
		t.Fatalf("template fact = %q", template)
	}
	if key, _ := loggedArgs[2].(string); key != "otp:1" {
		t.Fatalf("idempotency fact = %q", key)
	}
}

func containsAny(s string, needles ...string) bool {
	for _, n := range needles {
		if strings.Contains(s, n) {
			return true
		}
	}
	return false
}
