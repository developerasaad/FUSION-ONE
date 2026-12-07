// Copyright (c) 2026 developerasaad
// All rights reserved.

package messages

import (
	"testing"
)

func strPtrPE(s string) *string { return &s }

func TestProductErrorFromFacts(t *testing.T) {
	cases := []struct {
		name                    string
		status                  string
		category, code, message *string
		wantCode                string
		wantText                string
	}{
		{"no facts", StatusSucceeded, nil, nil, nil, "", ""},
		{"template missing code", StatusFailed, strPtrPE("template_configuration"), strPtrPE("WHATSAPP_TEMPLATE_MISSING"), strPtrPE("The template sale_invoice is not approved yet."),
			ProductCodeTemplateUnavailable, "WhatsApp sending is currently unavailable for this message."},
		{"template category via meta 1320xx", StatusFailed, strPtrPE("template_configuration"), strPtrPE("132048"), strPtrPE("Reengage template: (131047) ..."),
			ProductCodeTemplateUnavailable, "WhatsApp sending is currently unavailable for this message."},
		{"recipient permanent", StatusFailed, strPtrPE("recipient_permanent"), strPtrPE("131026"), strPtrPE("Re-engagement message"),
			ProductCodeUndeliverable, "This message couldn't be delivered to the recipient."},
		{"provider delivery failed (webhook)", StatusFailed, strPtrPE("provider_delivery_failed"), strPtrPE("131003"), strPtrPE("Message undeliverable"),
			ProductCodeUndeliverable, "WhatsApp reported this message couldn't be delivered."},
		{"ambiguous status", StatusAmbiguous, strPtrPE("ambiguous"), strPtrPE("NETWORK_AMBIGUOUS"), strPtrPE("unprovable"),
			ProductCodeDeliveryUnclear, "We couldn't confirm whether the message was delivered. Check Message History before trying again."},
		{"stale awaiting delivery", StatusAmbiguous, strPtrPE("ambiguous"), strPtrPE("STALE_AWAITING_DELIVERY"), strPtrPE("stale"),
			ProductCodeDeliveryUnclear, "We couldn't confirm whether the message was delivered. Check Message History before trying again."},
		{"retry exhausted", StatusFailed, strPtrPE("retry_exhausted"), strPtrPE("RETRY_EXHAUSTED"), strPtrPE("The message reached the automatic retry limit."),
			ProductCodeSendFailed, "Couldn't send this message on WhatsApp after several tries. Please try again."},
		{"rate limited", StatusFailed, strPtrPE("rate_limited"), strPtrPE("130000"), strPtrPE("Rate limit hit"),
			ProductCodeSendFailed, "Couldn't send this message on WhatsApp. Please try again."},
		{"raw meta code without category", StatusFailed, nil, strPtrPE("190"), strPtrPE("Meta code 190, HTTP 401, fbtrace_id ABC"),
			ProductCodeSendFailed, "Couldn't send this message on WhatsApp. Please try again."},
		{"party phone missing passes through", StatusFailed, strPtrPE("business_data"), strPtrPE("PARTY_PHONE_MISSING"), strPtrPE("Party has no number"),
			"PARTY_PHONE_MISSING", "This party has no valid WhatsApp number."},
		{"reminder not eligible passes through", StatusCancelled, strPtrPE("business_data"), strPtrPE("REMINDER_NOT_ELIGIBLE"), strPtrPE("invoice fully paid"),
			"REMINDER_NOT_ELIGIBLE", "A reminder is not appropriate for this invoice right now."},
	}
	for _, c := range cases {
		got := productErrorFromFacts(c.status, c.category, c.code, c.message)
		if c.wantCode == "" {
			if got != nil {
				t.Errorf("%s: expected nil, got %+v", c.name, got)
			}
			continue
		}
		if got == nil {
			t.Fatalf("%s: expected a product error, got nil", c.name)
		}
		if got.Code != c.wantCode {
			t.Errorf("%s: code = %s, want %s", c.name, got.Code, c.wantCode)
		}
		if got.Message != c.wantText {
			t.Errorf("%s: message = %q, want %q", c.name, got.Message, c.wantText)
		}
		// The safe text never leaks provider vocabulary.
		for _, banned := range []string{"Meta code", "fbtrace", "HTTP 4", "1310", "subcode"} {
			if _, found := indexOf(got.Message, banned); found {
				t.Errorf("%s: message leaks %q", c.name, banned)
			}
		}
	}
}

func indexOf(s, sub string) (int, bool) {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i, true
		}
	}
	return -1, false
}

func TestFriendlyCancelReason(t *testing.T) {
	cases := []struct {
		reason *string
		want   string
	}{
		{nil, "The send was cancelled before delivery."},
		{strPtrPE(""), "The send was cancelled before delivery."},
		{strPtrPE("invoice fully paid while composing"), "The invoice was fully paid — the send was cancelled."},
		{strPtrPE("the sale no longer exists"), "The document changed — the send was cancelled."},
		{strPtrPE("cancelled by operator"), "The send was cancelled before delivery."},
	}
	for _, c := range cases {
		if got := friendlyCancelReason(c.reason); got != c.want {
			t.Errorf("friendlyCancelReason(%v) = %q, want %q", c.reason, got, c.want)
		}
	}
}

// The SSE terminal event carries the product-level projection alongside the
// raw operator fields; transient states stay bare (mandate §35 + §41).
func TestJobStatusEventProductProjection(t *testing.T) {
	// A transient state carries neither raw detail nor product fields.
	transient := jobStatusEventFromRead("job-1", jobStatusRead{Status: StatusProcessing})
	if transient.LastErrorCode != nil || transient.LastErrorMessage != nil ||
		transient.ProductCode != nil || transient.ProductMessage != nil {
		t.Errorf("transient event = %+v, want bare", transient)
	}

	// A terminal failure carries BOTH vocabularies: the raw facts for
	// operators and the stable product code + safe text for business UI.
	cat, code, msg := "template_configuration", "132048", "Reengage template: (131047) not approved"
	failed := jobStatusEventFromRead("job-1", jobStatusRead{
		Status: StatusFailed, LastErrorCategory: &cat, LastErrorCode: &code, LastErrorMessage: &msg,
	})
	if failed.LastErrorCode == nil || *failed.LastErrorCode != code {
		t.Errorf("terminal event lost raw code: %+v", failed)
	}
	if failed.ProductCode == nil || *failed.ProductCode != ProductCodeTemplateUnavailable {
		t.Errorf("terminal event product code = %v, want %s", failed.ProductCode, ProductCodeTemplateUnavailable)
	}
	if failed.ProductMessage == nil || *failed.ProductMessage != "WhatsApp sending is currently unavailable for this message." {
		t.Errorf("terminal event product message = %v, want the safe template wording", failed.ProductMessage)
	}
	if *failed.ProductMessage == msg {
		t.Error("terminal event leaked the raw provider message as the product text")
	}

	// A clean success carries no product error at all.
	succeeded := jobStatusEventFromRead("job-2", jobStatusRead{Status: StatusSucceeded})
	if succeeded.ProductCode != nil || succeeded.ProductMessage != nil {
		t.Errorf("succeeded event = %+v, want no product error", succeeded)
	}
}
