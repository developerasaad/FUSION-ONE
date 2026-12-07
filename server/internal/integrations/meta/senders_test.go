// Copyright (c) 2026 developerasaad
// All rights reserved.

// The ONE WhatsApp sender identity contract: every send — authentication
// OTP (synchronous) and business messaging — goes through the single
// bound phone-number identity; the request PATH proves it. The auth OTP
// payload shape is asserted EXACTLY: the runtime button component uses
// sub_type "url" (the APPROVED component type Meta materializes for an
// authentication template submitted with button type "OTP" + otp_type
// "COPY_CODE"). The obsolete runtime "copy_code"/"otp" sub_types must
// never be sent (Meta error 132018). Fake Graph servers capture the
// phone id and body of each request.
package meta

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// pathCapture records the phone-number id of every /{phoneId}/messages
// request and one media upload path.
type pathCapture struct {
	mu      sync.Mutex
	sends   []string
	media   []string
	details []string
	bodies  []map[string]any
}

func (p *pathCapture) start(t *testing.T) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v19.0/{phoneId}/messages", func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		p.sends = append(p.sends, r.PathValue("phoneId"))
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		p.bodies = append(p.bodies, body)
		p.mu.Unlock()
		if body["messaging_product"] != "whatsapp" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Write([]byte(`{"messages":[{"id":"wamid-x"}]}`))
	})
	mux.HandleFunc("POST /v19.0/{phoneId}/media", func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		p.media = append(p.media, r.PathValue("phoneId"))
		p.mu.Unlock()
		w.Write([]byte(`{"id":"media-1"}`))
	})
	mux.HandleFunc("GET /v19.0/{phoneId}", func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		p.details = append(p.details, r.PathValue("phoneId"))
		p.mu.Unlock()
		w.Write([]byte(`{"id":"x","display_phone_number":"+911111111111"}`))
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func senderTestClient(server *httptest.Server) *Client {
	return NewClient(Config{
		AccessToken:    "shared-token",
		GraphVersion:   "v19.0",
		RequestTimeout: 5 * time.Second,
		BaseURL:        server.URL,
	})
}

// TestOneSenderIdentityForAllSends proves the ONE sender identity carries
// business sends AND authentication OTPs — there is no second number.
func TestOneSenderIdentityForAllSends(t *testing.T) {
	capture := &pathCapture{}
	server := capture.start(t)
	cloud := senderTestClient(server)
	sender := NewSender(cloud, "the-one-phone-id")
	ctx := context.Background()

	if !sender.IsConfigured() {
		t.Fatal("the sender must be configured")
	}
	if res := sender.SendTemplate(ctx, SendTemplateInput{To: "919876543210", TemplateName: "t", Language: "en_US", BodyParameters: []string{"a"}}); !res.OK {
		t.Fatalf("send template: %+v", res)
	}
	if res := sender.SendImageByLink(ctx, SendImageByLinkInput{To: "919876543210", ImageLink: "https://x/y.png"}); !res.OK {
		t.Fatalf("send image: %+v", res)
	}
	if res := sender.UploadDocument(ctx, []byte("%PDF"), "a.pdf"); !res.OK {
		t.Fatalf("upload: %+v", res)
	}
	if res := sender.GetPhoneNumberDetails(ctx); !res.OK {
		t.Fatalf("details: %+v", res)
	}
	if res := sender.SendAuthOTP(ctx, AuthOTPInput{To: "919876543210", TemplateName: "fusionone_auth_otp_v1", Language: "en_US", Code: "493721"}); !res.OK {
		t.Fatalf("auth otp: %+v", res)
	}
	for i, id := range capture.sends {
		if id != "the-one-phone-id" {
			t.Fatalf("send %d used phone id %q — every send must use the ONE identity", i, id)
		}
	}
	for i, id := range capture.media {
		if id != "the-one-phone-id" {
			t.Fatalf("media %d used phone id %q", i, id)
		}
	}
	for i, id := range capture.details {
		if id != "the-one-phone-id" {
			t.Fatalf("details %d used phone id %q", i, id)
		}
	}
	if len(capture.sends) != 3 {
		t.Fatalf("expected template+image+auth sends, got %d", len(capture.sends))
	}
}

// TestAuthOTPPayloadExactShape asserts the EXACT outgoing authentication
// OTP send payload: the body parameter carries the code, and the runtime
// button component uses sub_type "url" (the APPROVED component type Meta
// materializes for an authentication template submitted with button type
// "OTP" + otp_type "COPY_CODE"). The obsolete runtime "copy_code"/"otp"
// sub_types must never be sent (Meta error 132018).
func TestAuthOTPPayloadExactShape(t *testing.T) {
	capture := &pathCapture{}
	server := capture.start(t)
	cloud := senderTestClient(server)
	sender := NewSender(cloud, "the-one-phone-id")

	if res := sender.SendAuthOTP(context.Background(), AuthOTPInput{
		To:           "919876543210",
		TemplateName: "fusionone_auth_otp_v1",
		Language:     "en_US",
		Code:         "493721",
	}); !res.OK {
		t.Fatalf("send: %+v", res)
	}
	if res := sender.SendAuthOTP(context.Background(), AuthOTPInput{
		To:           "919876543210",
		TemplateName: "fusionone_auth_otp_v1",
		Language:     "en_US",
		Code:         "000111",
	}); !res.OK {
		t.Fatalf("send 2: %+v", res)
	}

	capture.mu.Lock()
	defer capture.mu.Unlock()
	if len(capture.bodies) != 2 {
		t.Fatalf("expected 2 captured sends, got %d", len(capture.bodies))
	}
	for _, body := range capture.bodies {
		if body["to"] != "919876543210" || body["type"] != "template" || body["messaging_product"] != "whatsapp" {
			t.Fatalf("envelope: %v", body)
		}
		template := body["template"].(map[string]any)
		if template["name"] != "fusionone_auth_otp_v1" {
			t.Fatalf("template name: %v", template["name"])
		}
		if lang := template["language"].(map[string]any); lang["code"] != "en_US" {
			t.Fatalf("language: %v", lang)
		}
		components := template["components"].([]any)
		if len(components) != 2 {
			t.Fatalf("expected body + button components, got %d", len(components))
		}
		bodyComp := components[0].(map[string]any)
		if bodyComp["type"] != "body" {
			t.Fatalf("first component must be the body: %v", bodyComp)
		}
		params := bodyComp["parameters"].([]any)
		if len(params) != 1 {
			t.Fatalf("body must carry exactly one parameter: %v", params)
		}
		button := components[1].(map[string]any)
		if button["type"] != "button" {
			t.Fatalf("second component must be the button: %v", button)
		}
		// Runtime sub_type must be "url" (Meta materializes the
		// approved OTP template's button as a URL-type component;
		// sending "copy_code" against it fails with error 132018).
		if button["sub_type"] != "url" {
			t.Fatalf("button sub_type must be url, got %v", button["sub_type"])
		}
		if button["sub_type"] == "copy_code" || button["sub_type"] == "otp" {
			t.Fatalf("obsolete runtime button sub_type %q must never be sent", button["sub_type"])
		}
		if button["index"] != "0" {
			t.Fatalf("button index: %v", button["index"])
		}
		buttonParams := button["parameters"].([]any)
		if len(buttonParams) != 1 {
			t.Fatalf("button must carry exactly one parameter: %v", buttonParams)
		}
		// The body and button parameters carry the SAME code.
		if params[0].(map[string]any)["text"] != buttonParams[0].(map[string]any)["text"] {
			t.Fatalf("body and button parameters must carry the same code: %v vs %v", params, buttonParams)
		}
	}
	// The two sends carried their respective codes.
	first := capture.bodies[0]["template"].(map[string]any)["components"].([]any)[0].(map[string]any)["parameters"].([]any)[0].(map[string]any)["text"]
	second := capture.bodies[1]["template"].(map[string]any)["components"].([]any)[0].(map[string]any)["parameters"].([]any)[0].(map[string]any)["text"]
	if first != "493721" || second != "000111" {
		t.Fatalf("codes must travel verbatim: %q, %q", first, second)
	}
}

func TestSenderUnboundPhoneIDFailsClosed(t *testing.T) {
	capture := &pathCapture{}
	server := capture.start(t)
	cloud := senderTestClient(server)

	sender := NewSender(cloud, "")
	if sender.IsConfigured() {
		t.Fatal("unbound sender must not be configured")
	}
	if res := sender.SendTemplate(context.Background(), SendTemplateInput{To: "919876543210", TemplateName: "t", Language: "en"}); res.OK || res.Kind != FailureNotConfigured {
		t.Fatalf("unbound send must fail closed, got %+v", res)
	}
	if res := sender.SendAuthOTP(context.Background(), AuthOTPInput{To: "919876543210", TemplateName: "t", Language: "en", Code: "000000"}); res.OK || res.Kind != FailureNotConfigured {
		t.Fatalf("unbound auth send must fail closed, got %+v", res)
	}
	if len(capture.sends) != 0 {
		t.Fatal("no request may leave the process for an unbound sender")
	}
}
