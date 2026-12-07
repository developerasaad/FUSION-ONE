// Copyright (c) 2026 developerasaad
// All rights reserved.

package messages

import (
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"fusionone.com/server/internal/integrations/meta"
)

func testMetaConfig(baseURL string) meta.Config {
	return meta.Config{
		AccessToken:    "test-token",
		GraphVersion:   "v19.0",
		WabaID:         "waba-1",
		AppID:          "app-1",
		AppSecret:      "test-secret",
		VerifyToken:    "verify-me",
		RequestTimeout: 5 * time.Second,
		BaseURL:        baseURL,
	}
}

func testMetaClient(baseURL string) *meta.Client {
	return meta.NewClient(testMetaConfig(baseURL))
}

// testSender binds the ONE WhatsApp identity the messaging contract tests
// use (the simulator captures the phone id in the request path).
func testSender(baseURL string) *meta.Sender {
	return meta.NewSender(testMetaClient(baseURL), "phone-1")
}

// ─── recipients + money ──────────────────────────────────────────────────────

func TestNormalizeIndianPhone(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{"9876543210", "919876543210"},
		{"+91 98765 43210", "919876543210"},
		{"091 9876543210", "919876543210"},
		{"0091 9876543210", "919876543210"},
		{"0 9876543210", "919876543210"},
		{"919876543210", "919876543210"},
		{"9876543210 ", "919876543210"},
		{"  98-765-432-10 ", "919876543210"},
		{"1234567890", ""},       // does not start 6-9
		{"987654321", ""},        // 9 digits
		{"98765432101", ""},      // 11 digits not starting 0
		{"123456789012", ""},     // 12 digits not starting 91
		{"", ""},                 // empty
		{"+44 20 7946 0958", ""}, // non-Indian
		{"022 2888 8888", ""},    // landline-form (10 digits starting 0 → strips 0 → 9 digits starting 2 … stays invalid)
	}
	for _, c := range cases {
		if got := normalizeIndianPhone(c.in); got != c.want {
			t.Errorf("normalizeIndianPhone(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	if got := formatPhoneDisplay("9876543210"); got != "+919876543210" {
		t.Errorf("formatPhoneDisplay = %q", got)
	}
}

func TestMoneyEnIN(t *testing.T) {
	cases := []struct {
		in   float64
		want string
	}{
		{18500, "18,500.00"},
		{7500, "7,500.00"},
		{4250, "4,250.00"},
		{0, "0.00"},
		{100000, "1,00,000.00"},
		{12345678, "1,23,45,678.00"},
		{999.995, "1,000.00"}, // half-away-from-zero
		{1920.5, "1,920.50"},
	}
	for _, c := range cases {
		if got := money(c.in); got != c.want {
			t.Errorf("money(%v) = %q, want %q", c.in, got, c.want)
		}
	}
}

// ─── aliases + UPI validation + caption ─────────────────────────────────────

func TestMatchPaymentDetailsAlias(t *testing.T) {
	for _, alias := range PaymentDetailsAliases {
		if got := MatchPaymentDetailsAlias("  " + alias + "  "); got != alias {
			t.Errorf("alias %q not matched (got %q)", alias, got)
		}
	}
	if MatchPaymentDetailsAlias("please send money") != "" {
		t.Error("no fuzzy matching — unsupported text must not match")
	}
	if MatchPaymentDetailsAlias("Pay   Now") != "pay now" {
		t.Error("whitespace collapsing + lowercase must match")
	}
}

func TestValidateUpiId(t *testing.T) {
	if ok, _ := ValidateUpiId("fusiongadget@upi"); !ok {
		t.Error("valid UPI rejected")
	}
	if ok, _ := ValidateUpiId("x@upi"); ok {
		t.Error("too-short handle accepted")
	}
	if ok, _ := ValidateUpiId("fusiongadget@u"); ok {
		t.Error("too-short PSP accepted")
	}
	if ok, _ := ValidateUpiId(""); ok {
		t.Error("empty accepted")
	}
}

func TestComposePaymentDetailsCaption(t *testing.T) {
	upi := "fusiongadget@upi"
	// Unknown/ambiguous sender → header only.
	if got := ComposePaymentDetailsCaption(upi, nil, false); got != "Pay by UPI — scan QR or use:\nfusiongadget@upi" {
		t.Errorf("header-only caption wrong: %q", got)
	}
	// No outstanding.
	if got := ComposePaymentDetailsCaption(upi, nil, true); got != "Pay by UPI — scan QR or use:\nfusiongadget@upi\n\nNo outstanding invoices." {
		t.Errorf("no-invoices caption wrong: %q", got)
	}
	// ≤3 visible.
	invoices := []OutstandingInvoice{
		{BillNumber: "SAL-0007", Due: 4250},
		{BillNumber: "SAL-0011", Due: 1800},
	}
	want := "Pay by UPI — scan QR or use:\nfusiongadget@upi\n\nOutstanding\nSAL-0007 · ₹4,250.00\nSAL-0011 · ₹1,800.00\nTotal · ₹6,050.00"
	if got := ComposePaymentDetailsCaption(upi, invoices, true); got != want {
		t.Errorf("two-invoice caption wrong:\n got: %q\nwant: %q", got, want)
	}
	// 5 invoices: 3 visible + "+2 more".
	five := []OutstandingInvoice{
		{BillNumber: "SAL-0007", Due: 4250},
		{BillNumber: "SAL-0011", Due: 1800},
		{BillNumber: "SAL-0012", Due: 1000},
		{BillNumber: "SAL-0013", Due: 920},
		{BillNumber: "SAL-0014", Due: 1000},
	}
	want5 := "Pay by UPI — scan QR or use:\nfusiongadget@upi\n\nOutstanding\nSAL-0007 · ₹4,250.00\nSAL-0011 · ₹1,800.00\nSAL-0012 · ₹1,000.00\n+2 more · ₹1,920.00\nTotal · ₹8,970.00"
	if got := ComposePaymentDetailsCaption(upi, five, true); got != want5 {
		t.Errorf("five-invoice caption wrong:\n got: %q\nwant: %q", got, want5)
	}
}

// ─── event timestamps ────────────────────────────────────────────────────────

func TestToISOEventTimestamp(t *testing.T) {
	epochSeconds := ToISOEventTimestamp("1792393780")
	if epochSeconds == "" || len(epochSeconds) < 20 {
		t.Errorf("epoch-seconds must normalize to ISO, got %q", epochSeconds)
	}
	if got := ToISOEventTimestamp("1792393780123"); got == "" {
		t.Error("epoch-millis must normalize")
	}
	if got := ToISOEventTimestamp("2026-10-28T09:01:00Z"); got == "" {
		t.Error("ISO passthrough must work")
	}
	if got := ToISOEventTimestamp("not-a-time"); got != "" {
		t.Errorf("unparsable must yield empty, got %q", got)
	}
	if got := ToISOEventTimestamp("12345"); got != "" {
		t.Errorf("digits outside the epoch windows must yield empty, got %q", got)
	}
	if got := ToISOEventTimestamp(""); got != "" {
		t.Errorf("empty must yield empty, got %q", got)
	}
}

// ─── webhook normalization ────────────────────────────────────────────────────

func sampleWebhookBody() []byte {
	return []byte(`{
          "object": "whatsapp_business_account",
          "entry": [{
            "id": "entry-1",
            "changes": [{
              "field": "messages",
              "value": {
                "metadata": {"display_phone_number": "+91 99999 00001", "phone_number_id": "phone-1"},
                "statuses": [{
                  "id": "wamid-1", "status": "delivered", "timestamp": "1792393780",
                  "recipient_id": "919876543210",
                  "biz_opaque_callback_data": "corr-1"
                }],
                "messages": [
                  {"id": "msg-1", "from": "919876543210", "timestamp": "1792393781", "type": "button",
                   "button": {"text": "Pay now", "payload": "payment_details"},
                   "context": {"id": "wamid-0"}},
                  {"id": "msg-2", "from": "919876543210", "timestamp": "1792393782", "type": "text",
                   "text": {"body": "  QR   Code "}},
                  {"id": "msg-3", "from": "+91 99999 00001", "timestamp": "1792393783", "type": "text",
                   "text": {"body": "echo from business app"}, "is_echo": true},
                  {"id": "msg-4", "from": "919876543210", "timestamp": "1792393784", "type": "audio"}
                ],
                "account_update": {"event": "DISABLED_UPDATE", "reason": "FLAGGED", "timestamp": "1792393780"}
              }
            }]
          }]
        }`)
}

func TestNormalizeWebhookBody(t *testing.T) {
	events := NormalizeWebhookBody(sampleWebhookBody())
	byType := map[string]NormalizedWebhookEvent{}
	for _, e := range events {
		byType[e.DedupeKey] = e
	}
	statusKey := "status:wamid-1:delivered"
	st, ok := byType[statusKey]
	if !ok {
		t.Fatalf("status event missing: %v", events)
	}
	if st.Payload["bizOpaqueCallbackData"] != "corr-1" {
		t.Errorf("biz opaque must carry through, got %v", st.Payload["bizOpaqueCallbackData"])
	}
	if ts, _ := st.Payload["timestamp"].(string); ts == "" || len(ts) < 20 {
		t.Errorf("status timestamp must be ISO, got %v", st.Payload["timestamp"])
	}
	// Pay Now button keyed off the machine payload.
	btn, ok := byType["msg:msg-1"]
	if !ok {
		t.Fatal("inbound button missing")
	}
	if btn.Payload["buttonPayload"] != PayNowActionPayload {
		t.Errorf("button payload must be the machine action id, got %v", btn.Payload["buttonPayload"])
	}
	if btn.Payload["contextWamid"] != "wamid-0" {
		t.Errorf("context wamid must carry, got %v", btn.Payload["contextWamid"])
	}
	// Inbound text (alias command).
	txt, ok := byType["msg:msg-2"]
	if !ok {
		t.Fatal("inbound text missing")
	}
	if txt.Payload["body"] != "  QR   Code " {
		t.Errorf("raw body retained in normalized event, got %v", txt.Payload["body"])
	}
	// Echo from the business app (display phone match) → echo type.
	if _, ok := byType["echo:msg-3"]; !ok {
		t.Fatal("echo detection (from === display phone) failed")
	}
	// Unhandled audio.
	if _, ok := byType["msg:msg-4"]; !ok {
		t.Fatal("unhandled audio event missing")
	}
	// Account update with deterministic dedupe key.
	if _, ok := byType["account:phone-1:DISABLED_UPDATE:FLAGGED:1792393780"]; !ok {
		t.Fatalf("account_update dedupe key wrong; events: %v", events)
	}

	// Non-WABA objects are dropped entirely.
	if got := NormalizeWebhookBody([]byte(`{"object":"other"}`)); got != nil {
		t.Errorf("non-WABA object must yield no events, got %v", got)
	}
	// Dedupe separation: same wamid, different statuses → distinct keys.
	body := `{"object":"whatsapp_business_account","entry":[{"changes":[{"value":{"statuses":[{"id":"w","status":"sent","timestamp":"1792393780"},{"id":"w","status":"delivered","timestamp":"1792393781"}],"metadata":{}}}]}]}`
	events2 := NormalizeWebhookBody([]byte(body))
	if len(events2) != 2 {
		t.Fatalf("status dedupe keys must separate statuses, got %d events", len(events2))
	}
}

// ─── the Meta error classification table ─────────────────────────────────────

func strPtr(s string) *string { return &s }

func TestClassifyMetaErrorTable(t *testing.T) {
	cases := []struct {
		code         string
		httpStatus   int
		wantCategory meta.ErrorCategory
		wantAction   meta.ErrorAction
	}{
		{"131048", 429, meta.CategoryRateLimited, meta.ActionRetry},
		{"131057", 503, meta.CategoryTransient, meta.ActionRetry},
		{"190", 401, meta.CategoryAuthentication, meta.ActionOperator},
		{"131045", 400, meta.CategoryAccountConfiguration, meta.ActionOperator},
		{"132000", 400, meta.CategoryTemplateConfiguration, meta.ActionTerminal},
		{"100", 400, meta.CategoryInvalidRequest, meta.ActionTerminal}, // the 400/code-100 trap
		{"131051", 400, meta.CategoryInvalidRequest, meta.ActionTerminal},
		{"131026", 400, meta.CategoryRecipientPermanent, meta.ActionTerminal},
		{"131047", 400, meta.CategoryServiceWindowExpired, meta.ActionTerminal},
		{"131052", 400, meta.CategoryTransient, meta.ActionRetry},
	}
	for _, c := range cases {
		classified := meta.ClassifyMetaError(meta.ErrorDetail{
			Code: strPtr(c.code), HTTPStatus: c.httpStatus,
			Message: strPtr("m"), ErrorUserMsg: strPtr("user msg"),
		})
		if classified.Category != c.wantCategory || classified.Action != c.wantAction {
			t.Errorf("code %s: got %s/%s want %s/%s", c.code, classified.Category, classified.Action, c.wantCategory, c.wantAction)
		}
	}

	// The OAuthException-type trap: 400 + OAuthException + a numeric code ≠
	// authentication (invalid_request path via code 100 covered above);
	// type-only auth evidence requires no code or 401/403.
	classified := meta.ClassifyMetaError(meta.ErrorDetail{Type: strPtr("OAuthException"), HTTPStatus: 401})
	if classified.Category != meta.CategoryAuthentication || classified.Action != meta.ActionOperator {
		t.Errorf("401 OAuthException must classify authentication/operator, got %s/%s", classified.Category, classified.Action)
	}
	classified = meta.ClassifyMetaError(meta.ErrorDetail{Type: strPtr("OAuthException"), HTTPStatus: 200, Code: strPtr("8888")})
	if classified.Category != meta.CategoryUnknown || classified.Action != meta.ActionRetry {
		t.Errorf("unknown code must classify unknown/retry, got %s/%s", classified.Category, classified.Action)
	}

	// Operator-readable formatting preserves diagnostics.
	classified = meta.ClassifyMetaError(meta.ErrorDetail{
		Code: strPtr("100"), HTTPStatus: 400, Message: strPtr("Invalid parameter"),
		ErrorUserTitle: strPtr("Invalid parameters"), FbtraceID: strPtr("FB123"),
	})
	formatted := meta.FormatClassifiedError(classified)
	for _, needle := range []string{"invalid_request", "Meta code 100", "HTTP 400", "fbtrace_id FB123"} {
		if !strings.Contains(formatted, needle) {
			t.Errorf("formatted line missing %q: %q", needle, formatted)
		}
	}
}

func TestClassifyNetworkFailure(t *testing.T) {
	// Connection refused (wrapped in url.Error like http.Client produces).
	refused := &url.Error{Op: "Post", URL: "https://graph/v/x", Err: &net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}}
	info := meta.ClassifyNetworkFailure(refused)
	if !info.DefinitelyNotSent || info.CauseCode != "ECONNREFUSED" {
		t.Errorf("connection refused must be pre-transmission, got %+v", info)
	}
	// DNS not found.
	dns := &url.Error{Op: "Post", URL: "https://graph/v/x", Err: &net.DNSError{Err: "no such host", Name: "graph", IsNotFound: true}}
	info = meta.ClassifyNetworkFailure(dns)
	if !info.DefinitelyNotSent || info.CauseCode != "ENOTFOUND" {
		t.Errorf("DNS not-found must be pre-transmission, got %+v", info)
	}
	// Timeout → ambiguous.
	timeout := &url.Error{Op: "Post", URL: "https://graph/v/x", Err: errors.New("context deadline exceeded")}
	info = meta.ClassifyNetworkFailure(timeout)
	if info.DefinitelyNotSent {
		t.Error("timeouts are ambiguous — never pre-transmission")
	}
}

// ─── template manifest ───────────────────────────────────────────────────────

func TestTemplateManifestContract(t *testing.T) {
	if len(TemplateManifest) != 11 {
		t.Fatalf("exactly 11 templates (10 business + 1 auth OTP), got %d", len(TemplateManifest))
	}
	payable := 0
	for key, entry := range TemplateManifest {
		isAuth := entry.RequestedCategory == "AUTHENTICATION"
		if !isAuth && entry.Footer != "FUSION GADGETS" {
			t.Errorf("%s: footer must be FUSION GADGETS", key)
		}
		if isAuth && (entry.Footer != "" || !entry.HasOtpButton || entry.OtpButtonText == "") {
			t.Errorf("%s: authentication template must have no footer and an OTP copy-code button", key)
		}
		if entry.MetaTemplateName != "fusionone_"+key+"_v1" {
			t.Errorf("%s: remote name %q does not follow fusionone_<purpose>_v1", key, entry.MetaTemplateName)
		}
		// {{n}} placeholders must be sequential and match the variable count.
		for i := range entry.Variables {
			needle := "{{" + strconv.Itoa(i+1) + "}}"
			if !strings.Contains(entry.Body, needle) {
				t.Errorf("%s: body missing placeholder %s", key, needle)
			}
		}
		if entry.HasPayButton {
			payable++
			if !strings.Contains(entry.Body, "Tap Pay now below") {
				t.Errorf("%s: payable body must carry the Pay now line", key)
			}
		}
		// No body ends with a positional parameter.
		lastPlaceholder := "{{" + strconv.Itoa(len(entry.Variables)) + "}}"
		if len(entry.Body) >= len(lastPlaceholder) && entry.Body[len(entry.Body)-len(lastPlaceholder):] == lastPlaceholder {
			t.Errorf("%s: body must not END with a positional parameter", key)
		}
	}
	if payable != 2 {
		t.Fatalf("exactly the two _payable variants carry the Pay now button, got %d", payable)
	}
	// The canonical JSON manifest order matches the logical key list and
	// every entry is self-describing (the TS operator tool parses the same
	// file — its shape is a cross-language contract).
	if len(AllTemplateLogicalKeys) != len(TemplateManifest) {
		t.Fatalf("key list %d vs manifest %d mismatch", len(AllTemplateLogicalKeys), len(TemplateManifest))
	}
	for key, entry := range TemplateManifest {
		if entry.LogicalKey != key {
			t.Errorf("%s: entry self-key %q mismatch", key, entry.LogicalKey)
		}
		if entry.Language != "en_US" {
			t.Errorf("%s: language must be en_US, got %s", key, entry.Language)
		}
		if entry.RequestedCategory != "UTILITY" && entry.RequestedCategory != "AUTHENTICATION" {
			t.Errorf("%s: category must be UTILITY or AUTHENTICATION, got %s", key, entry.RequestedCategory)
		}
		if entry.Version != 1 {
			t.Errorf("%s: version must be 1, got %d", key, entry.Version)
		}
		for _, v := range entry.Variables {
			if v.Name == "" || v.Sample == "" {
				t.Errorf("%s: variable %+v must carry name + provisioning sample", key, v)
			}
		}
	}
}

// ─── pay-now eligibility ─────────────────────────────────────────────────────

func TestPayNowEligibleForSale(t *testing.T) {
	if !payNowEligibleForSale("active", 100, true) {
		t.Error("active + due + configured must be eligible")
	}
	if payNowEligibleForSale("cancelled", 100, true) {
		t.Error("non-active is never eligible")
	}
	if payNowEligibleForSale("active", 0, true) {
		t.Error("zero due is never eligible")
	}
	if payNowEligibleForSale("active", 100, false) {
		t.Error("unconfigured payment details is never eligible")
	}
}

// ─── worker identity ─────────────────────────────────────────────────────────

func TestWorkerIDStable(t *testing.T) {
	a, b := WorkerID(), WorkerID()
	if a != b {
		t.Fatalf("worker id must be memoized: %q vs %q", a, b)
	}
	if len(a) == 0 || a[:len("messages-")] != "messages-" {
		t.Fatalf("worker id must start with messages-: %q", a)
	}
}
