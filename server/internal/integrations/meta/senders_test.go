// Copyright (c) 2026 developerasaad
// All rights reserved.

// The ONE WhatsApp sender identity contract: every business send —
// template messages, free-form images, media uploads — goes through the
// single bound phone-number identity; the request PATH proves it. Fake
// Graph servers capture the phone id and body of each request.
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

// TestOneSenderIdentityForAllSends proves every business send goes through
// the ONE sender identity — there is no second number.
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
	if len(capture.sends) != 2 {
		t.Fatalf("expected template+image sends, got %d", len(capture.sends))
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
	if len(capture.sends) != 0 {
		t.Fatal("no request may leave the process for an unbound sender")
	}
}
