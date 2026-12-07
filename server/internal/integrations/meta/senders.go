// Copyright (c) 2026 developerasaad
// All rights reserved.

// The ONE WhatsApp sender identity above the shared Meta cloud client. A
// single Meta access token authorizes ONE phone number; every WhatsApp
// send — authentication OTPs (synchronous, short-lived, never queued) and
// business/customer messages (the durable message_jobs pipeline) — goes
// through this sender. The separation between authentication and business
// messaging is DELIVERY SEMANTICS, never sender identity: auth never rides
// message_jobs, business always does, and both call this same bound
// transport.
package meta

import (
	"context"
)

// Sender sends WhatsApp messages through the ONE Meta phone-number
// identity. It is permanently bound to exactly one phone-number ID at
// construction, so no application code ever chooses a number at a call
// site.
type Sender struct {
	cloud         *Client
	phoneNumberID string
}

// NewSender binds the one WhatsApp phone-number identity. The
// phone-number ID must be the Meta phone-number node id (not the display
// number).
func NewSender(cloud *Client, phoneNumberID string) *Sender {
	return &Sender{cloud: cloud, phoneNumberID: phoneNumberID}
}

// IsConfigured reports whether this sender is usable (shared cloud SEND
// capability + the bound phone-number id).
func (s *Sender) IsConfigured() bool {
	return s != nil && s.cloud != nil && s.cloud.IsConfigured() && s.phoneNumberID != ""
}

// PhoneNumberID exposes the bound identity (telemetry/display only).
func (s *Sender) PhoneNumberID() string { return s.phoneNumberID }

// Cloud exposes the underlying shared client (webhook verification and
// integration health need transport-level configuration).
func (s *Sender) Cloud() *Client { return s.cloud }

// UploadDocument uploads a PDF for a send-time DOCUMENT header parameter.
func (s *Sender) UploadDocument(ctx context.Context, pdf []byte, filename string) Result[struct{ ID string }] {
	return s.cloud.UploadDocument(ctx, s.phoneNumberID, pdf, filename)
}

// SendTemplate sends an approved business template (the durable
// message_jobs pipeline's executor calls this).
func (s *Sender) SendTemplate(ctx context.Context, input SendTemplateInput) Result[SendResult] {
	return s.cloud.SendTemplate(ctx, s.phoneNumberID, input)
}

// SendImageByLink sends one free-form image message by link (payment
// details).
func (s *Sender) SendImageByLink(ctx context.Context, input SendImageByLinkInput) Result[SendResult] {
	return s.cloud.SendImageByLink(ctx, s.phoneNumberID, input)
}

// GetPhoneNumberDetails reads the phone-number node facts for the
// integration health sync.
func (s *Sender) GetPhoneNumberDetails(ctx context.Context) Result[PhoneNumberDetails] {
	return s.cloud.GetPhoneNumberDetails(ctx, s.phoneNumberID)
}

// AuthOTPInput is one authentication OTP template send: the already
// provisioned canonical template name/language plus the generated code
// (the value travels to Meta only — it is never logged).
type AuthOTPInput struct {
	To           string
	TemplateName string
	Language     string
	Code         string
}

// SendAuthOTP sends one authentication OTP template message through the
// one WhatsApp identity. It is synchronous by design: authentication OTPs
// are short lived and interactive; they are NEVER routed through
// message_jobs, the dispatcher, or any durable retry machinery (an
// expired OTP delivered late is worse than a failed send the user can
// retry). The payload carries the code as the single body parameter AND
// as the button parameter (sub_type "url" — see the note below).
//
// ── Why runtime uses sub_type "url" while template submission uses OTP ──
// The operator template tooling submits the AUTHENTICATION template with
// a button of type "OTP" and otp_type "COPY_CODE" (the submission shape
// Meta documents for authentication templates; the BODY omits the rejected
// `text` field). Meta's approval process then MATERIALIZES that approved
// button as a URL-type component pointing at WhatsApp's OTP copy-code
// URL. The runtime send MUST match the APPROVED component type: sending
// sub_type "copy_code" against that approved template fails with Meta
// error code 132018. Runtime sends therefore emit sub_type "url". Do NOT
// "fix" this back to "copy_code" — the submission tooling's OTP button
// type and the runtime url sub_type are intentionally different on
// purpose. (See tools/whatsapp-templates/meta.ts buildCreatePayload for
// the submission shape and server/internal/integrations/meta/senders_test.go
// for the strict regression assertion.)
func (s *Sender) SendAuthOTP(ctx context.Context, input AuthOTPInput) Result[SendResult] {
	code := []any{map[string]any{"type": "text", "text": input.Code}}
	body := map[string]any{
		"messaging_product": "whatsapp",
		"recipient_type":    "individual",
		"to":                input.To,
		"type":              "template",
		"template": map[string]any{
			"name":     input.TemplateName,
			"language": map[string]any{"code": input.Language},
			"components": []any{
				map[string]any{"type": "body", "parameters": code},
				map[string]any{
					"type":       "button",
					"sub_type":   "url",
					"index":      "0",
					"parameters": code,
				},
			},
		},
	}
	return s.cloud.sendAndExtractWamid(ctx, s.phoneNumberID, body)
}
