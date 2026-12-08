// Copyright (c) 2026 developerasaad
// All rights reserved.

// The ONE WhatsApp sender identity above the shared Meta cloud client. A
// single Meta access token authorizes ONE phone number; every WhatsApp
// send — the business/customer messages of the durable message_jobs
// pipeline (template sends, media uploads) and the free-form payment
// details image — goes through this bound transport. FUSION ONE
// authentication is email-only, so this sender carries business messaging
// only.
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
