// Copyright (c) 2026 developerasaad
// All rights reserved.

// The CANONICAL FUSION ONE WhatsApp template manifest (Phase 6, mandate
// §38): one small source-controlled JSON contract — templates.json,
// embedded here — containing ONLY application-owned facts (logical
// purpose, Meta template name, language, category, component structure,
// parameter/button contracts, provisioning samples). It deliberately
// contains NO runtime Meta approval status: Meta is the authority for
// whether a template exists/is approved (§37); Go simply submits sends
// with the configured template and classifies Meta's response (§39).
// The operator TypeScript tool (tools/whatsapp-templates) reads the SAME
// JSON file to inspect/provision templates directly against Meta (§40).
package messages

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

//go:embed templates.json
var templateManifestJSON []byte

// Logical keys of the templates (ten business + one authentication OTP).
const (
	KeySaleInvoice            = "sale_invoice"
	KeySaleInvoicePayable     = "sale_invoice_payable"
	KeyPurchaseBill           = "purchase_bill"
	KeyProformaQuotation      = "proforma_quotation"
	KeyPaymentReceived        = "payment_received"
	KeyPaymentSent            = "payment_sent"
	KeyPaymentReminder        = "payment_reminder"
	KeyPaymentReminderPayable = "payment_reminder_payable"
	KeyPaymentStatementIn     = "payment_statement_in"
	KeyPaymentStatementOut    = "payment_statement_out"
	KeyAuthOTP                = "auth_otp"
)

// PayNowButtonText is the payable templates' quick-reply display text.
const PayNowButtonText = "Pay now"

// PayNowActionPayload is the send-time quick-reply PAYLOAD — the ONE
// static FUSION ONE machine action identifier for the Pay Now button,
// NEVER the button's display text and NEVER business state. Meta echoes
// the value we send back as `button.payload` in the tap webhook; inbound
// Pay Now matching keys off THIS payload.
const PayNowActionPayload = "payment_details"

// TemplateVariableSpec declares one positional variable.
type TemplateVariableSpec struct {
	Name   string `json:"name"`
	Sample string `json:"sample"`
}

// TemplateManifestEntry is one manifest entry (the application-owned
// contract — NOT Meta's remote state).
type TemplateManifestEntry struct {
	LogicalKey        string                 `json:"logicalKey"`
	MetaTemplateName  string                 `json:"metaTemplateName"`
	Version           int                    `json:"version"`
	Language          string                 `json:"language"`
	RequestedCategory string                 `json:"category"`
	Body              string                 `json:"body"`
	Variables         []TemplateVariableSpec `json:"variables"`
	Footer            string                 `json:"footer"`
	HasPayButton      bool                   `json:"hasPayButton"`

	// HasOtpButton marks the AUTHENTICATION-category template carrying
	// Meta's OTP copy-code button (template type OTP, otp_type COPY_CODE;
	// runtime sends use sub_type copy_code).
	HasOtpButton  bool   `json:"hasOtpButton"`
	OtpButtonText string `json:"otpButtonText"`
}

// AuthOTPTemplate returns the canonical authentication-OTP template
// coordinates (name + language) the authentication WhatsApp delivery
// sends with. One reusable approved template serves every auth purpose
// (login MFA, onboarding, reset, contact verification, step-up) — the
// purpose is an application concept, not a template distinction.
func AuthOTPTemplate() (name, language string) {
	entry := TemplateManifest[KeyAuthOTP]
	return entry.MetaTemplateName, entry.Language
}

// templateManifestFile is the parsed shape of templates.json.
type templateManifestFile struct {
	ManifestVersion int                     `json:"manifestVersion"`
	Templates       []TemplateManifestEntry `json:"templates"`
}

// AllTemplateLogicalKeys lists the keys in manifest order.
var AllTemplateLogicalKeys []string

// TemplateManifest is the full application-owned contract, keyed by
// logical key. Parsed once from the embedded canonical JSON.
var TemplateManifest map[string]TemplateManifestEntry

func init() {
	var file templateManifestFile
	if err := json.Unmarshal(templateManifestJSON, &file); err != nil {
		// A malformed canonical manifest is a programmer error caught by
		// the manifest contract test and the build gates — fail loudly.
		panic(fmt.Sprintf("messages: canonical template manifest is malformed: %v", err))
	}
	TemplateManifest = make(map[string]TemplateManifestEntry, len(file.Templates))
	for _, entry := range file.Templates {
		if _, dup := TemplateManifest[entry.LogicalKey]; dup {
			panic("messages: canonical template manifest has duplicate logical key " + entry.LogicalKey)
		}
		TemplateManifest[entry.LogicalKey] = entry
		AllTemplateLogicalKeys = append(AllTemplateLogicalKeys, entry.LogicalKey)
	}
}
