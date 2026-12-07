// Copyright (c) 2026 developerasaad
// All rights reserved.

// Product-level messaging error vocabulary — the P10 (Phase 5) contract
// (mandate §35, §49): the BACKEND owns provider error interpretation, and
// every frontend-facing surface receives stable product-level codes plus
// safe human-readable text — never raw Meta codes, subcodes, fbtrace ids,
// or provider bodies.
//
// The DURABLE job row keeps the full operational facts (category, raw code,
// raw message) for Message History and operators; the mapping below derives
// the normal-UI projection (`product_error` on job views, the productCode/
// productMessage fields on the SSE terminal event) from those facts. The
// wording rules (mandate §35):
//   - undeliverable outcomes never overclaim that the phone number itself
//     is wrong (Meta's evidence rarely establishes that);
//   - ambiguous outcomes point at Message History before retrying;
//   - template unavailability is a temporary product condition, not a
//     provider diagnostic.
package messages

import "strings"

// The stable product-level outcome codes (the frontend contract).
const (
	ProductCodeTemplateUnavailable = "WHATSAPP_TEMPLATE_UNAVAILABLE"
	ProductCodeSendFailed          = "WHATSAPP_SEND_FAILED"
	ProductCodeUndeliverable       = "WHATSAPP_UNDELIVERABLE"
	ProductCodeDeliveryUnclear     = "WHATSAPP_DELIVERY_UNCLEAR"
)

// productErrorView is the normal-UI projection of a job's error facts.
type productErrorView struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// productErrorFromFacts maps the durable error facts (job status +
// category/code/message) to the product vocabulary. A nil result means the
// job has no failure to report. Business validation codes that are already
// product-level (PARTY_PHONE_MISSING, REMINDER_NOT_ELIGIBLE, …) pass
// through with safe wording of their own.
func productErrorFromFacts(status string, category, code, message *string) *productErrorView {
	if code == nil && message == nil && category == nil {
		return nil
	}
	cat, cod := derefStr(category), derefStr(code)
	if cat == "" && cod == "" {
		return nil
	}

	// Business validation outcomes — already product-level codes; safe text.
	switch cod {
	case "PARTY_PHONE_MISSING":
		return &productErrorView{Code: cod, Message: "This party has no valid WhatsApp number."}
	case "REMINDER_NOT_ELIGIBLE":
		return &productErrorView{Code: cod, Message: "A reminder is not appropriate for this invoice right now."}
	case "INVOICE_NOT_FOUND", "PAYMENT_NOT_FOUND":
		return &productErrorView{Code: cod, Message: "The related document no longer exists."}
	case "WHATSAPP_TEMPLATE_MISSING":
		return &productErrorView{Code: ProductCodeTemplateUnavailable,
			Message: "WhatsApp sending is currently unavailable for this message."}
	case "PAYMENT_DETAILS_NOT_CONFIGURED", "PAYMENT_DETAILS_WINDOW_CLOSED", "QR_ASSET_MISSING":
		return &productErrorView{Code: ProductCodeSendFailed,
			Message: "Couldn't send this message on WhatsApp. Please try again."}
	}

	// Ambiguous submissions — never a silent retry.
	if status == StatusAmbiguous || cat == "ambiguous" || cod == "STALE_AWAITING_DELIVERY" {
		return &productErrorView{Code: ProductCodeDeliveryUnclear,
			Message: "We couldn't confirm whether the message was delivered. Check Message History before trying again."}
	}

	switch cat {
	case "template_configuration":
		return &productErrorView{Code: ProductCodeTemplateUnavailable,
			Message: "WhatsApp sending is currently unavailable for this message."}
	case "recipient_permanent":
		// Deliberately does NOT claim the number is wrong — Meta's evidence
		// rarely establishes that.
		return &productErrorView{Code: ProductCodeUndeliverable,
			Message: "This message couldn't be delivered to the recipient."}
	case "provider_delivery_failed":
		return &productErrorView{Code: ProductCodeUndeliverable,
			Message: "WhatsApp reported this message couldn't be delivered."}
	case "retry_exhausted":
		return &productErrorView{Code: ProductCodeSendFailed,
			Message: "Couldn't send this message on WhatsApp after several tries. Please try again."}
	default:
		// rate_limited, transient, network, authentication, account
		// configuration, invalid_request, unknown, runtime_invariant,
		// business_data, composition — the single friendly failure.
		return &productErrorView{Code: ProductCodeSendFailed,
			Message: "Couldn't send this message on WhatsApp. Please try again."}
	}
}

// friendlyCancelReason renders a cancelled job's reason for the normal UI
// (the raw reason stays in the durable row + History).
func friendlyCancelReason(message *string) string {
	if message == nil {
		return "The send was cancelled before delivery."
	}
	reason := strings.TrimSpace(*message)
	switch {
	case reason == "":
		return "The send was cancelled before delivery."
	case strings.Contains(reason, "fully paid"):
		return "The invoice was fully paid — the send was cancelled."
	case strings.Contains(reason, "no longer"):
		return "The document changed — the send was cancelled."
	default:
		return "The send was cancelled before delivery."
	}
}

func derefStr(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
