// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package meta is the ONE concrete Meta Cloud API adapter: every outbound
// Meta HTTP call in FUSION ONE goes through this boundary. There is no
// provider factory and no runtime fake-provider switch — deterministic
// provider simulators point the client's base URL at a local test server
// and/or inject a transport, without weakening any production behavior.
//
// Current contract (ported verbatim from the reference client):
//   - Send:     POST {graph}/{v}/{PHONE_NUMBER_ID}/messages (Bearer token;
//     the PHONE_NUMBER_ID comes from the bound sender identity)
//   - Media:    POST {graph}/{v}/{PHONE_NUMBER_ID}/media (multipart:
//     file + type = MIME + messaging_product = whatsapp)
//   - Template listing/creation is NOT part of the runtime: the
//     operator TypeScript tool (tools/whatsapp-templates) talks to Meta
//     directly (Phase 6, mandate §§37–40).
//   - biz_opaque_callback_data is attached to FREE-FORM sends only (≤512);
//     template sends correlate by wamid.
//   - Template sends for templates that carry QUICK_REPLY buttons MUST
//     include the button component (sub_type "quick_reply", index, payload
//     parameter) — Meta rejects the send with HTTP 400 / code 100
//     "Invalid parameter" if it is omitted.
package meta

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// DefaultGraphBaseURL is the production Meta Graph API endpoint.
const DefaultGraphBaseURL = "https://graph.facebook.com"

// Config is the Meta Cloud API configuration snapshot: ONE shared access
// token and the WABA/app/webhook identity. The environment is the ONLY
// configuration authority; the message_integration telemetry row is never
// a credential fallback. Phone-number IDs are deliberately NOT part of
// this config — the ONE sender identity (meta.Sender) binds the single
// WhatsApp phone-number ID above the client, so no call site can choose
// a number and every send (authentication and business alike) goes out
// through the same number.
type Config struct {
	AccessToken    string
	GraphVersion   string
	WabaID         string
	AppID          string
	AppSecret      string
	VerifyToken    string
	RequestTimeout time.Duration
	// BaseURL overrides the Graph endpoint (deterministic provider
	// simulators in tests). Empty = DefaultGraphBaseURL.
	BaseURL string
}

// SendConfigured reports whether the transport-level SEND capability is
// complete (shared access token + graph version). A sender is usable when
// the cloud is SendConfigured AND its own phone-number id is present.
func (c Config) SendConfigured() bool {
	return c.AccessToken != "" && c.GraphVersion != ""
}

// WebhookConfigured reports whether webhook signature verification (POST
// HMAC) and the GET challenge are possible (APP secret + verify token).
func (c Config) WebhookConfigured() bool {
	return c.AppSecret != "" && c.VerifyToken != ""
}

// baseURL resolves the effective Graph endpoint.
func (c Config) baseURL() string {
	if c.BaseURL != "" {
		return c.BaseURL
	}
	return DefaultGraphBaseURL
}

// graphURL builds {base}/{version}{path}.
func (c Config) graphURL(path string) string {
	return fmt.Sprintf("%s/%s%s", c.baseURL(), c.GraphVersion, path)
}

func queryEscape(v string) string { return url.QueryEscape(v) }

// ─── Result envelope ────────────────────────────────────────────────────────

// FailureKind discriminates transport failures. Every call returns ok data
// or one of these; the caller never has to interpret raw transport errors.
type FailureKind string

const (
	FailureNotConfigured      FailureKind = "not_configured"
	FailureMetaRejection      FailureKind = "meta_rejection"
	FailureNetworkPreTransmit FailureKind = "network_pre_transmission"
	FailureNetworkAmbiguous   FailureKind = "network_ambiguous"
)

// Result is the discriminated call result.
type Result[T any] struct {
	OK         bool
	Data       T
	Kind       FailureKind
	Classified *ClassifiedError
	HTTPStatus int
	Message    string
}

func okResult[T any](data T) Result[T] {
	return Result[T]{OK: true, Data: data}
}

func failResult[T any](kind FailureKind, message string) Result[T] {
	return Result[T]{Kind: kind, Message: message}
}

// SendResult is the wamid Meta assigned to an accepted message.
type SendResult struct {
	Wamid string `json:"wamid"`
}

// SendTemplateInput is one template send: a DOCUMENT header (uploaded media
// id + filename), positional body parameters, and — for templates that
// carry quick-reply buttons — the button component payloads (the STABLE
// MACHINE ACTION identifiers; Meta echoes them back as button.payload).
type SendTemplateInput struct {
	To                 string
	TemplateName       string
	Language           string
	DocumentMediaID    string
	DocumentFilename   string
	BodyParameters     []string
	QuickReplyPayloads []string
}

// SendImageByLinkInput is one free-form image message by link (payment
// details): Meta fetches the HTTPS image server-side. The link is a
// short-lived signed URL; it is never logged or persisted.
type SendImageByLinkInput struct {
	To                    string
	ImageLink             string
	Caption               string
	BizOpaqueCallbackData string
}

// PhoneNumberDetails is the read-only phone-number node facts used by the
// integration health sync.
type PhoneNumberDetails struct {
	ID                 string
	DisplayPhoneNumber string
	VerifiedName       string
	QualityRating      string
	IsOnBizApp         *bool
	PlatformType       *string
}

// Client is the Meta Cloud API client. One per process; safe for
// concurrent use.
type Client struct {
	cfg    Config
	httpDo func(req *http.Request) (*http.Response, error)
}

// NewClient creates the client.
func NewClient(cfg Config) *Client {
	return &Client{
		cfg: cfg,
		httpDo: (&http.Client{
			Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
		}).Do,
	}
}

// Config exposes the client's configuration snapshot.
func (c *Client) Config() Config { return c.cfg }

// SetTransport swaps the HTTP transport (deterministic simulators only).
func (c *Client) SetTransport(do func(req *http.Request) (*http.Response, error)) {
	if do != nil {
		c.httpDo = do
	}
}

// IsConfigured reports the SEND capability truth for this client.
func (c *Client) IsConfigured() bool { return c.cfg.SendConfigured() }

// ─── transport core ─────────────────────────────────────────────────────────

type rawResponse struct {
	status int
	body   []byte
}

// errNotConfigured is the sentinel marking the fail-closed SEND check.
var errNotConfigured = errors.New("meta: SEND is not configured")

// metaFetch performs one HTTP call with the request timeout applied. The
// returned error is either errNotConfigured or the transport error — the
// caller classifies it through networkOutcome/ClassifyNetworkFailure.
func (c *Client) metaFetch(ctx context.Context, method, url string, build func() (*http.Request, error)) (rawResponse, error) {
	if !c.cfg.SendConfigured() {
		return rawResponse{}, errNotConfigured
	}
	timeout := c.cfg.RequestTimeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := build()
	if err != nil {
		return rawResponse{}, err
	}
	req = req.WithContext(reqCtx)
	res, err := c.httpDo(req)
	if err != nil {
		return rawResponse{}, err
	}
	defer res.Body.Close()
	body, readErr := io.ReadAll(res.Body)
	if readErr != nil {
		return rawResponse{}, readErr
	}
	return rawResponse{status: res.StatusCode, body: body}, nil
}

// networkOutcome maps a transport failure onto the failure kinds: a
// provably-never-sent failure is safe-retry; anything unprovable is
// ambiguous (never auto-retried).
func networkOutcome[T any](err error) Result[T] {
	if errors.Is(err, errNotConfigured) {
		return failResult[T](FailureNotConfigured, "Meta is not configured")
	}
	if err != nil {
		classified := ClassifyNetworkFailure(err)
		if classified.DefinitelyNotSent {
			return failResult[T](FailureNetworkPreTransmit, classified.Message)
		}
		return failResult[T](FailureNetworkAmbiguous, classified.Message)
	}
	var zero Result[T]
	return zero
}

// jsonCall performs a JSON GET/POST with Bearer auth and parses Meta's
// structured error bodies into the central classifier.
func jsonCall[T any](ctx context.Context, c *Client, method, url string, body any) Result[T] {
	var payload []byte
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return failResult[T](FailureNetworkAmbiguous, "request serialization failed")
		}
		payload = b
	}
	raw, err := c.metaFetch(ctx, method, url, func() (*http.Request, error) {
		var reader io.Reader
		if payload != nil {
			reader = bytes.NewReader(payload)
		}
		req, reqErr := http.NewRequest(method, url, reader)
		if reqErr != nil {
			return nil, reqErr
		}
		req.Header.Set("Authorization", "Bearer "+c.cfg.AccessToken)
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		return req, nil
	})
	if err != nil {
		return networkOutcome[T](err)
	}

	var parsed json.RawMessage
	if err := json.Unmarshal(raw.body, &parsed); err != nil {
		return failResult[T](FailureNetworkAmbiguous, fmt.Sprintf("invalid JSON response from Meta (HTTP %d)", raw.status))
	}
	if raw.status < 200 || raw.status >= 300 {
		detail := parseMetaErrorBody(parsed, raw.status)
		classified := classifyMetaError(detail)
		return Result[T]{
			Kind:       FailureMetaRejection,
			Classified: &classified,
			HTTPStatus: raw.status,
		}
	}
	var v T
	if err := json.Unmarshal(parsed, &v); err != nil {
		return failResult[T](FailureNetworkAmbiguous, "unexpected Meta response shape")
	}
	return okResult(v)
}

// ─── media upload ───────────────────────────────────────────────────────────

// UploadDocument uploads a PDF for a send-time DOCUMENT header parameter
// through the given phone-number identity.
func (c *Client) UploadDocument(ctx context.Context, phoneNumberID string, pdf []byte, filename string) Result[struct{ ID string }] {
	if !c.cfg.SendConfigured() {
		return failResult[struct{ ID string }](FailureNotConfigured, "Meta is not configured")
	}
	if phoneNumberID == "" {
		return failResult[struct{ ID string }](FailureNotConfigured, "no phone-number identity bound")
	}
	// Official Media Upload API contract: multipart fields file (binary),
	// messaging_product ("whatsapp") and type — the MIME TYPE of the file.
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	fw, err := w.CreateFormFile("file", filename)
	if err != nil {
		return failResult[struct{ ID string }](FailureNetworkAmbiguous, "multipart build failed")
	}
	if _, err := fw.Write(pdf); err != nil {
		return failResult[struct{ ID string }](FailureNetworkAmbiguous, "multipart write failed")
	}
	_ = w.WriteField("type", "application/pdf")
	_ = w.WriteField("messaging_product", "whatsapp")
	if err := w.Close(); err != nil {
		return failResult[struct{ ID string }](FailureNetworkAmbiguous, "multipart close failed")
	}

	mediaURL := c.cfg.graphURL("/" + phoneNumberID + "/media")
	raw, err := c.metaFetch(ctx, http.MethodPost, mediaURL, func() (*http.Request, error) {
		req, err := http.NewRequest(http.MethodPost, mediaURL, bytes.NewReader(buf.Bytes()))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+c.cfg.AccessToken)
		req.Header.Set("Content-Type", w.FormDataContentType())
		return req, nil
	})
	if err != nil {
		return networkOutcome[struct{ ID string }](err)
	}

	var parsed struct {
		ID    string          `json:"id"`
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(raw.body, &parsed); err != nil {
		return failResult[struct{ ID string }](FailureNetworkAmbiguous, "invalid JSON from media upload")
	}
	if raw.status < 200 || raw.status >= 300 || parsed.ID == "" {
		var errBody json.RawMessage
		if len(parsed.Error) > 0 {
			errBody = parsed.Error
		} else {
			errBody = raw.body
		}
		detail := parseMetaErrorBody(errBody, raw.status)
		classified := classifyMetaError(detail)
		return Result[struct{ ID string }]{
			Kind:       FailureMetaRejection,
			Classified: &classified,
			HTTPStatus: raw.status,
		}
	}
	return okResult(struct{ ID string }{ID: parsed.ID})
}

// ─── sends ──────────────────────────────────────────────────────────────────

// SendTemplate sends an approved template with a DOCUMENT header +
// positional body parameters + (for button-carrying templates) the
// QUICK_REPLY button components with the machine action payloads.
// biz_opaque_callback_data is deliberately NOT attached to template sends.
func (c *Client) SendTemplate(ctx context.Context, phoneNumberID string, input SendTemplateInput) Result[SendResult] {
	quickReplies := make([]string, 0, len(input.QuickReplyPayloads))
	for _, p := range input.QuickReplyPayloads {
		if p != "" {
			quickReplies = append(quickReplies, p)
		}
	}

	headerParams := []any{map[string]any{
		"type": "document",
		"document": map[string]any{
			"id":       input.DocumentMediaID,
			"filename": input.DocumentFilename,
		},
	}}
	bodyParams := make([]any, len(input.BodyParameters))
	for i, text := range input.BodyParameters {
		bodyParams[i] = map[string]any{"type": "text", "text": text}
	}
	components := []any{
		map[string]any{"type": "header", "parameters": headerParams},
		map[string]any{"type": "body", "parameters": bodyParams},
	}
	for i, payload := range quickReplies {
		components = append(components, map[string]any{
			"type":       "button",
			"sub_type":   "quick_reply",
			"index":      strconv.Itoa(i),
			"parameters": []any{map[string]any{"type": "payload", "payload": payload}},
		})
	}

	body := map[string]any{
		"messaging_product": "whatsapp",
		"recipient_type":    "individual",
		"to":                input.To,
		"type":              "template",
		"template": map[string]any{
			"name":       input.TemplateName,
			"language":   map[string]any{"code": input.Language},
			"components": components,
		},
	}
	return c.sendAndExtractWamid(ctx, phoneNumberID, body)
}

// SendImageByLink sends ONE free-form image message by link (payment
// details): image.link (HTTPS) + optional caption ≤1024 +
// biz_opaque_callback_data ≤512 (free-form correlation; echoed by Meta in
// status webhooks), through the given phone-number identity. The link is
// never logged.
func (c *Client) SendImageByLink(ctx context.Context, phoneNumberID string, input SendImageByLinkInput) Result[SendResult] {
	image := map[string]any{"link": input.ImageLink}
	caption := input.Caption
	if caption != "" {
		if len(caption) > 1024 {
			caption = caption[:1024]
		}
		image["caption"] = caption
	}
	body := map[string]any{
		"messaging_product": "whatsapp",
		"recipient_type":    "individual",
		"to":                input.To,
		"type":              "image",
		"image":             image,
	}
	if input.BizOpaqueCallbackData != "" {
		biz := input.BizOpaqueCallbackData
		if len(biz) > 512 {
			biz = biz[:512]
		}
		body["biz_opaque_callback_data"] = biz
	}
	return c.sendAndExtractWamid(ctx, phoneNumberID, body)
}

func (c *Client) sendAndExtractWamid(ctx context.Context, phoneNumberID string, body map[string]any) Result[SendResult] {
	if phoneNumberID == "" {
		return failResult[SendResult](FailureNotConfigured, "no phone-number identity bound")
	}
	res := jsonCall[struct {
		Messages []struct {
			ID string `json:"id"`
		} `json:"messages"`
	}](ctx, c, http.MethodPost, c.cfg.graphURL("/"+phoneNumberID+"/messages"), body)
	if !res.OK {
		return Result[SendResult]{Kind: res.Kind, Classified: res.Classified, HTTPStatus: res.HTTPStatus, Message: res.Message}
	}
	wamid := ""
	if len(res.Data.Messages) > 0 {
		wamid = res.Data.Messages[0].ID
	}
	if wamid == "" {
		// Meta returned 2xx without a message id — cannot prove acceptance.
		return failResult[SendResult](FailureNetworkAmbiguous, "Meta accepted the request but returned no message id")
	}
	return okResult(SendResult{Wamid: wamid})
}

// ─── account / integration ──────────────────────────────────────────────────

// GetPhoneNumberDetails reads the phone-number node facts (display number,
// verified name, quality, coexistence fields) for the health sync.
func (c *Client) GetPhoneNumberDetails(ctx context.Context, phoneNumberID string) Result[PhoneNumberDetails] {
	res := jsonCall[struct {
		ID                 string  `json:"id"`
		DisplayPhoneNumber string  `json:"display_phone_number"`
		VerifiedName       string  `json:"verified_name"`
		QualityRating      string  `json:"quality_rating"`
		IsOnBizApp         *bool   `json:"is_on_biz_app"`
		PlatformType       *string `json:"platform_type"`
	}](ctx, c, http.MethodGet, c.cfg.graphURL("/"+phoneNumberID+"?fields=id,display_phone_number,verified_name,quality_rating,is_on_biz_app,platform_type"), nil)
	if !res.OK {
		return Result[PhoneNumberDetails]{Kind: res.Kind, Classified: res.Classified, HTTPStatus: res.HTTPStatus, Message: res.Message}
	}
	id := res.Data.ID
	if id == "" {
		id = phoneNumberID
	}
	return okResult(PhoneNumberDetails{
		ID:                 id,
		DisplayPhoneNumber: res.Data.DisplayPhoneNumber,
		VerifiedName:       res.Data.VerifiedName,
		QualityRating:      res.Data.QualityRating,
		IsOnBizApp:         res.Data.IsOnBizApp,
		PlatformType:       res.Data.PlatformType,
	})
}
