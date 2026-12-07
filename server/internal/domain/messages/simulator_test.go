// Copyright (c) 2026 developerasaad
// All rights reserved.

package messages

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"

	"fusionone.com/server/internal/integrations/meta"
)

// metaSimulator is a deterministic fake Meta Cloud API server for contract
// tests: every request is captured; behaviors are scriptable per endpoint.
type metaSimulator struct {
	server *httptest.Server
	mu     sync.Mutex
	// inst makes wamids unique per simulator instance (the wamid unique
	// index would otherwise collide across tests).
	inst int64

	// Captured requests (per endpoint).
	mediaUploads       []capturedUpload
	messages           []capturedMessage
	sampleSessions     []capturedSampleSession
	sampleUploads      []capturedSampleUpload
	phoneDetailFetches int

	// Scriptable behavior.
	messagesScript func(rec capturedMessage) (int, string) // status, body
	mediaScript    func() (int, string)
}

type capturedUpload struct {
	Filename string
	MimeType string
	Product  string
	Bytes    int
}

type capturedMessage struct {
	Path   string
	Body   map[string]any
	Header http.Header
}

type capturedSampleSession struct {
	Query string
}
type capturedSampleUpload struct {
	Auth   string
	Offset string
	Bytes  int
}

var simInstanceCounter atomic.Int64

func newMetaSimulator(t *testing.T) *metaSimulator {
	t.Helper()
	s := &metaSimulator{
		inst: simInstanceCounter.Add(1),
	}
	mux := http.NewServeMux()
	// Media upload.
	mux.HandleFunc("POST /v19.0/{phoneId}/media", func(w http.ResponseWriter, r *http.Request) {
		file, header, err := r.FormFile("file")
		if err != nil {
			http.Error(w, "bad multipart", http.StatusBadRequest)
			return
		}
		defer file.Close()
		data, _ := io.ReadAll(file)
		product := r.FormValue("messaging_product")
		typeField := r.FormValue("type")
		s.mu.Lock()
		s.mediaUploads = append(s.mediaUploads, capturedUpload{
			Filename: header.Filename, MimeType: typeField, Product: product, Bytes: len(data),
		})
		script := s.mediaScript
		s.mu.Unlock()
		if script != nil {
			code, body := script()
			w.WriteHeader(code)
			_, _ = w.Write([]byte(body))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"id":"media-%d"}`, len(s.mediaUploads))
	})
	// Messages (template sends + free-form).
	mux.HandleFunc("POST /v19.0/{phoneId}/messages", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var parsed map[string]any
		_ = json.Unmarshal(body, &parsed)
		s.mu.Lock()
		s.messages = append(s.messages, capturedMessage{Path: r.URL.Path, Body: parsed, Header: r.Header.Clone()})
		script := s.messagesScript
		next := len(s.messages)
		s.mu.Unlock()
		if script != nil {
			code, resp := script(capturedMessage{Path: r.URL.Path, Body: parsed, Header: r.Header})
			w.WriteHeader(code)
			_, _ = w.Write([]byte(resp))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"messages":[{"id":"wamid-sim-%d-%d"}]}`, s.inst, next)
	})
	// Resumable Upload session.
	mux.HandleFunc("POST /v19.0/{appId}/uploads", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.sampleSessions = append(s.sampleSessions, capturedSampleSession{Query: r.URL.RawQuery})
		s.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"id":"upload-session-%d"}`, len(s.sampleSessions))
	})
	mux.HandleFunc("POST /v19.0/{sessionId}", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		s.sampleUploads = append(s.sampleUploads, capturedSampleUpload{
			Auth: r.Header.Get("Authorization"), Offset: r.Header.Get("file_offset"), Bytes: len(body),
		})
		s.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"h":"handle-sim-%d"}`, len(s.sampleUploads))
	})
	// Phone number details.
	mux.HandleFunc("GET /v19.0/{phoneId}", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.phoneDetailFetches++
		s.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id":"` + r.PathValue("phoneId") + `",
			"display_phone_number":"+91 99999 00001",
			"verified_name":"FUSION GADGETS",
			"quality_rating":"GREEN",
			"is_on_biz_app":true,
			"platform_type":"CLOUD_API"
		}`))
	})
	s.server = httptest.NewServer(mux)
	t.Cleanup(s.server.Close)
	return s
}

func (s *metaSimulator) baseURL() string { return s.server.URL }

func (s *metaSimulator) captured() (media int, messages int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.mediaUploads), len(s.messages)
}

// lastMessage returns the most recent captured /messages body.
func (s *metaSimulator) lastMessage() capturedMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.messages) == 0 {
		return capturedMessage{}
	}
	return s.messages[len(s.messages)-1]
}

// ─── Unit-level contract checks over the simulator ──────────────────────────

func TestSendTemplatePayloadCarriesQuickReplyComponent(t *testing.T) {
	sim := newMetaSimulator(t)
	client := testMetaClient(sim.baseURL())
	res := client.SendTemplate(t.Context(), "phone-1", meta.SendTemplateInput{
		To:                 "919876543210",
		TemplateName:       "fusionone_sale_invoice_payable_v1",
		Language:           "en_US",
		DocumentMediaID:    "media-1",
		DocumentFilename:   "SAL-0001.pdf",
		BodyParameters:     []string{"Rahul", "SAL-0001", "18,500.00", "7,500.00"},
		QuickReplyPayloads: []string{PayNowActionPayload},
	})
	if !res.OK {
		t.Fatalf("send failed: %+v", res)
	}
	last := sim.lastMessage()
	body := last.Body
	template, _ := body["template"].(map[string]any)
	components, _ := template["components"].([]any)
	if len(components) < 3 {
		t.Fatalf("expected header+body+button components, got %d", len(components))
	}
	button, _ := components[2].(map[string]any)
	if button["type"] != "button" || button["sub_type"] != "quick_reply" {
		t.Fatalf("button component missing or wrong: %+v", components[2])
	}
	params, _ := button["parameters"].([]any)
	payload, _ := params[0].(map[string]any)
	if payload["payload"] != PayNowActionPayload {
		t.Fatalf("quick-reply payload must be the machine action id %q, got %+v", PayNowActionPayload, payload)
	}
	// biz_opaque must NOT be attached to template sends.
	if _, present := body["biz_opaque_callback_data"]; present {
		t.Fatal("template sends must never carry biz_opaque_callback_data")
	}
}

func TestSendImageByLinkShape(t *testing.T) {
	sim := newMetaSimulator(t)
	client := testMetaClient(sim.baseURL())
	long := make([]byte, 2000)
	for i := range long {
		long[i] = 'x'
	}
	res := client.SendImageByLink(t.Context(), "phone-1", meta.SendImageByLinkInput{
		To:                    "919876543210",
		ImageLink:             "https://example.supabase.co/storage/v1/object/sign/payment-qr/qr-v1?token=abc",
		Caption:               string(long),
		BizOpaqueCallbackData: "corr-123",
	})
	if !res.OK {
		t.Fatalf("send failed: %+v", res)
	}
	last := sim.lastMessage()
	if last.Body["biz_opaque_callback_data"] != "corr-123" {
		t.Fatalf("biz opaque must be the local correlation id, got %v", last.Body["biz_opaque_callback_data"])
	}
	image, _ := last.Body["image"].(map[string]any)
	caption, _ := image["caption"].(string)
	if len(caption) != 1024 {
		t.Fatalf("caption must be truncated to 1024, got %d", len(caption))
	}
}
