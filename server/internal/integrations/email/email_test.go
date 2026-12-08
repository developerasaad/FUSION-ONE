// Copyright (c) 2026 developerasaad
// All rights reserved.

// The canonical email-contract unit tests: the typed constructors'
// validation canons, the catalogue's exact variable contracts (LINK-FREE —
// no variable carries an application URL anywhere), and the outbox intent
// rebuild (the durable JSON round-trip plus the catalogue membership
// discipline).
package email

import (
	"encoding/json"
	"strings"
	"testing"

	apperrors "fusionone.com/server/internal/platform/errors"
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
	intent, err := NewSecurityVerification("user@example.com", "048193", "Sign in", 5, "otp:abc123")
	if err != nil {
		t.Fatal(err)
	}
	if intent.Template != TemplateSecurityVerification || intent.To != "user@example.com" || intent.IdempotencyKey != "otp:abc123" {
		t.Fatalf("intent = %+v", intent)
	}
	// The exact three-variable contract — nothing more, nothing less.
	if len(intent.Variables) != 3 {
		t.Fatalf("variables = %v, want exactly OTP_CODE/PURPOSE/EXPIRY_MINUTES", intent.Variables)
	}
	if v, ok := intent.Variables["OTP_CODE"].(string); !ok || v != "048193" {
		t.Fatalf("OTP_CODE = %v (a string whose leading zero is preserved verbatim)", intent.Variables["OTP_CODE"])
	}
	if v, ok := intent.Variables["PURPOSE"].(string); !ok || v != "Sign in" {
		t.Fatalf("PURPOSE = %v", intent.Variables["PURPOSE"])
	}
	if v, ok := intent.Variables["EXPIRY_MINUTES"].(int); !ok || v != 5 {
		t.Fatalf("EXPIRY_MINUTES = %v (must be the number, the ACTUAL remaining validity)", intent.Variables["EXPIRY_MINUTES"])
	}
	if _, exists := intent.Variables["APP_URL"]; exists {
		t.Fatal("the link-free contract carries no APP_URL variable")
	}
}

func TestLinkFreeSimpleIntents(t *testing.T) {
	// account-setup / account-setup-reminder / password-reset-notification
	// have NO dynamic variables: the published link-free template carries
	// the complete instruction, and the constructor accepts only a recipient
	// and a delivery identity.
	cases := []struct {
		name     string
		identity string
		build    func() (Delivery, error)
		template string
	}{
		{"account-setup", "notify:1", func() (Delivery, error) {
			return NewAccountSetup("u@e.co", "notify:1")
		}, TemplateAccountSetup},
		{"account-setup-reminder", "notify:2", func() (Delivery, error) {
			return NewAccountSetupReminder("u@e.co", "notify:2")
		}, TemplateAccountSetupReminder},
		{"password-reset-notification", "notify:3", func() (Delivery, error) {
			return NewPasswordResetNotification("u@e.co", "notify:3")
		}, TemplatePasswordResetNotification},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			intent, err := c.build()
			if err != nil {
				t.Fatal(err)
			}
			if intent.Template != c.template || intent.To != "u@e.co" || intent.IdempotencyKey != c.identity {
				t.Fatalf("intent = %+v", intent)
			}
			if len(intent.Variables) != 0 {
				t.Fatalf("the link-free contract is the EMPTY variable set, got %v", intent.Variables)
			}
		})
	}
}

func TestAlertContracts(t *testing.T) {
	for _, c := range []struct {
		name     string
		template string
		title    string
		message  string
		build    func() (Delivery, error)
	}{
		{"security-alert", TemplateSecurityAlert, "Owner access granted", "The account x was granted OWNER access.", func() (Delivery, error) {
			return NewSecurityAlert("u@e.co", "Owner access granted", "The account x was granted OWNER access.", "notify:4")
		}},
		{"system-alert", TemplateSystemAlert, "Message delivery interrupted", "Outbound messaging paused.", func() (Delivery, error) {
			return NewSystemAlert("u@e.co", "Message delivery interrupted", "Outbound messaging paused.", "notify:5")
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			intent, err := c.build()
			if err != nil {
				t.Fatal(err)
			}
			if intent.Template != c.template {
				t.Fatalf("template = %q, want %q", intent.Template, c.template)
			}
			// The exact TITLE+MESSAGE contract — nothing more, nothing less.
			if len(intent.Variables) != 2 {
				t.Fatalf("variables = %v, want exactly TITLE/MESSAGE", intent.Variables)
			}
			if v, _ := intent.Variables["TITLE"].(string); v != c.title {
				t.Fatalf("TITLE variable = %q, want %q", v, c.title)
			}
			if v, _ := intent.Variables["MESSAGE"].(string); v != c.message {
				t.Fatalf("MESSAGE variable = %q, want %q", v, c.message)
			}
			if _, exists := intent.Variables["APP_URL"]; exists {
				t.Fatal("the link-free alert contract carries no APP_URL variable")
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
		{"overlong purpose", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", strings.Repeat("p", 121), 5, "k")
		}},
		{"zero expiry", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", "Sign in", 0, "k")
		}},
		{"over-60 expiry", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", "Sign in", 61, "k")
		}},
		{"empty identity", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", "Sign in", 5, "")
		}},
		{"overlong identity", func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "123456", "Sign in", 5, strings.Repeat("k", 257))
		}},
		{"empty recipient for simple intent", func() (Delivery, error) {
			return NewAccountSetup("not-an-address", "k")
		}},
		{"empty identity for simple intent", func() (Delivery, error) {
			return NewPasswordResetNotification("u@e.co", "")
		}},
		{"empty alert title", func() (Delivery, error) {
			return NewSecurityAlert("u@e.co", "", "m", "k")
		}},
		{"empty alert message", func() (Delivery, error) {
			return NewSystemAlert("u@e.co", "t", "", "k")
		}},
		{"overlong alert title", func() (Delivery, error) {
			return NewSecurityAlert("u@e.co", strings.Repeat("t", 201), "m", "k")
		}},
		{"overlong alert message", func() (Delivery, error) {
			return NewSystemAlert("u@e.co", "t", strings.Repeat("m", 4001), "k")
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

// TestOutboxIntentRebuildRoundTrip rehydrates every catalogue alias from its
// stored JSON exactly (a regression here sends template emails with NO
// variables — the provider then rejects or renders an empty email).
func TestOutboxIntentRebuildRoundTrip(t *testing.T) {
	builders := []struct {
		alias string
		build func() (Delivery, error)
	}{
		{TemplateSecurityVerification, func() (Delivery, error) {
			return NewSecurityVerification("u@e.co", "048193", "Sign in", 10, "otp:1")
		}},
		{TemplateAccountSetup, func() (Delivery, error) {
			return NewAccountSetup("u@e.co", "notify:1")
		}},
		{TemplateAccountSetupReminder, func() (Delivery, error) {
			return NewAccountSetupReminder("u@e.co", "notify:2")
		}},
		{TemplatePasswordResetNotification, func() (Delivery, error) {
			return NewPasswordResetNotification("u@e.co", "notify:3")
		}},
		{TemplateSecurityAlert, func() (Delivery, error) {
			return NewSecurityAlert("u@e.co", "T", "M", "notify:4")
		}},
		{TemplateSystemAlert, func() (Delivery, error) {
			return NewSystemAlert("u@e.co", "T", "M", "notify:5")
		}},
	}
	for _, b := range builders {
		t.Run(b.alias, func(t *testing.T) {
			original, err := b.build()
			if err != nil {
				t.Fatal(err)
			}
			encoded, err := encodeVariables(original.Variables)
			if err != nil {
				t.Fatal(err)
			}
			rebuilt, err := NewOutboxDelivery(original.To, b.alias, encoded, original.IdempotencyKey)
			if err != nil {
				t.Fatal(err)
			}
			if rebuilt.Template != original.Template || rebuilt.To != original.To || rebuilt.IdempotencyKey != original.IdempotencyKey {
				t.Fatalf("rebuilt = %+v", rebuilt)
			}
			// The stored JSON round-trips the intent's variables EXACTLY. The
			// JSON number decoding (float64) is normalized by comparing the
			// canonical JSON forms — the variable set and every value survive.
			rebuiltJSON, err := json.Marshal(map[string]any(rebuilt.Variables))
			if err != nil {
				t.Fatal(err)
			}
			originalJSON, err := json.Marshal(map[string]any(original.Variables))
			if err != nil {
				t.Fatal(err)
			}
			if string(rebuiltJSON) != string(originalJSON) {
				t.Fatalf("variables: rebuilt %s != original %s", rebuiltJSON, originalJSON)
			}
			// The number variable survives the JSON round-trip as a number.
			if b.alias == TemplateSecurityVerification {
				if v, ok := rebuilt.Variables["EXPIRY_MINUTES"].(float64); !ok || v != 10 {
					t.Fatalf("EXPIRY_MINUTES must round-trip as the number 10, got %v", rebuilt.Variables["EXPIRY_MINUTES"])
				}
				if v, ok := rebuilt.Variables["OTP_CODE"].(string); !ok || v != "048193" {
					t.Fatalf("OTP_CODE must round-trip verbatim (leading zero preserved), got %v", rebuilt.Variables["OTP_CODE"])
				}
			}
		})
	}
}

// TestOutboxCatalogueRejections enforces the rebuild discipline centrally:
// unknown aliases, wrong variable sets, wrong value types, APP_URL payloads,
// malformed or non-object stored intents are all rejected before any provider
// payload can exist.
func TestOutboxCatalogueRejections(t *testing.T) {
	cases := []struct {
		name      string
		alias     string
		variables string
	}{
		{"unknown alias", "reset-password", `{"TITLE":"t","MESSAGE":"m"}`},
		{"missing variable", TemplateSystemAlert, `{"TITLE":"t"}`},
		{"extra variable", TemplateSystemAlert, `{"TITLE":"t","MESSAGE":"m","EXTRA":"x"}`},
		{"APP_URL payload", TemplateSystemAlert, `{"TITLE":"t","MESSAGE":"m","APP_URL":"http://localhost:3000"}`},
		{"variables on the empty contract", TemplateAccountSetup, `{"APP_URL":"http://localhost:3000"}`},
		{"string where a number is required", TemplateSecurityVerification, `{"OTP_CODE":"123456","PURPOSE":"Sign in","EXPIRY_MINUTES":"5"}`},
		{"number where a string is required", TemplateSecurityVerification, `{"OTP_CODE":123456,"PURPOSE":"Sign in","EXPIRY_MINUTES":5}`},
		{"numbered title", TemplateSecurityAlert, `{"TITLE":42,"MESSAGE":"m"}`},
		{"empty variable set with required variables", TemplateSecurityVerification, `{}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := NewOutboxDelivery("u@e.co", c.alias, []byte(c.variables), "k")
			if err == nil {
				t.Fatal("the stored intent must be rejected")
			}
			if !apperrors.Is(err, "EMAIL_INTENT_INVALID") {
				t.Fatalf("want EMAIL_INTENT_INVALID, got %v", err)
			}
		})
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
	intent, err := NewSecurityVerification("user@example.com", "482193", "Sign in", 5, "otp:1")
	if err != nil {
		t.Fatal(err)
	}
	acceptance, err := sender.Send(nil, intent)
	if err != nil || acceptance == "" {
		t.Fatalf("dev outbox must accept: %q %v", acceptance, err)
	}
	// The dev log line carries the MASKED recipient (never the full
	// address) and the intent facts — including the variables, OTP code
	// included (this is the documented dev capture contract: the operator
	// reads the code through the log).
	if !strings.Contains(loggedFormat, "to=%s template=%s") || len(loggedArgs) < 4 {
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
	variables, _ := loggedArgs[3].(string)
	if !strings.Contains(variables, "OTP_CODE=482193") || !strings.Contains(variables, "PURPOSE=Sign in") {
		t.Fatalf("the dev capture must log the intent variables, got %q", variables)
	}
	if acceptance != "dev-outbox" {
		t.Fatalf("dev acceptance id = %q, want dev-outbox", acceptance)
	}
}

func TestMaskEmail(t *testing.T) {
	cases := []struct{ in, want string }{
		{"user@example.com", "us***@example.com"},
		{"ab@example.com", "a***@example.com"},
		{"not-an-address", "***"},
	}
	for _, c := range cases {
		if got := MaskEmail(c.in); got != c.want {
			t.Fatalf("MaskEmail(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}
