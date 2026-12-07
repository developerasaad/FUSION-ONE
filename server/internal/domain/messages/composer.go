// Copyright (c) 2026 developerasaad
// All rights reserved.

// Business message composers — every message composes from CURRENT
// authoritative database state at execution: party, phone, invoice state,
// totals, balance, payments, store, reminder configuration, the
// payment-details configuration, automation settings. The job holds only
// stable references; nothing authoritative is snapshotted into it.
// Ported from core/composers.ts (document compositions via the M11
// documents pipeline — one load per message).
package messages

import (
	"context"
	"strconv"
	"strings"

	"fusionone.com/server/internal/domain/documents"
)

// revalidationFingerprint is the critical mutable state the pre-submission
// revalidation compares. HasSaleState gates the sale-tracked fields.
type revalidationFingerprint struct {
	HasSaleState        bool
	SaleStatus          string
	Due                 float64
	Recipient           string
	PaymentDetailsReady bool
	LogicalTemplateKey  string
}

// composedMessage is the composition result.
type composedMessage struct {
	Kind               string // invoice | reminder | receipt | statement
	LogicalTemplateKey string
	SaleID             string // the sale reference for sale/reminder messages ("" otherwise)
	Recipient          string
	BodyParameters     []string
	Document           documents.PreparedDocument
	Fingerprint        revalidationFingerprint
}

// payNowEligibleForSale: Pay now appears ONLY for Sales invoices and
// Payment reminders, when the sale is active, balance due > 0, and the
// payment-details capability is configured. The backend decides; the
// frontend never does.
func payNowEligibleForSale(status string, due float64, paymentDetailsReady bool) bool {
	if status != "active" {
		return false
	}
	if !(due > 0) {
		return false
	}
	return paymentDetailsReady
}

// requireRecipient resolves the recipient (PARTY_PHONE_MISSING when the
// party has no valid Indian mobile).
func requireRecipient(phone string, documentNumber, what string) (string, error) {
	digits := normalizeIndianPhone(phone)
	if digits == "" {
		return "", partyPhoneMissingError(what)
	}
	_ = documentNumber // correlation detail retained for future diagnostics
	return digits, nil
}

// ─── Invoice composition (sale / purchase / proforma) ───────────────────────

// composeInvoiceMessage composes an invoice send from CURRENT state.
func (s *Service) composeInvoiceMessage(ctx context.Context, invoiceType string, invoiceID string) (composedMessage, error) {
	var data documents.InvoiceData
	var doc documents.PreparedDocument
	var err error

	switch invoiceType {
	case "sale":
		data, doc, err = s.documents.ComposeSaleInvoice(ctx, invoiceID)
	case "purchase":
		data, doc, err = s.documents.ComposePurchaseInvoice(ctx, invoiceID)
	default:
		data, doc, err = s.documents.ComposeProformaInvoice(ctx, invoiceID)
	}
	if err != nil {
		return composedMessage{}, err
	}

	partyNumber := ""
	if data.Party != nil && data.Party.Number != nil {
		partyNumber = *data.Party.Number
	}
	partyName := ""
	if data.Party != nil && data.Party.Name != nil {
		partyName = *data.Party.Name
	}
	recipient, err := requireRecipient(partyNumber, data.BillNumber, "invoice")
	if err != nil {
		return composedMessage{}, err
	}

	// Template choice: the payable variant only when eligible; never
	// dynamically remove a template button.
	var logicalTemplateKey string
	paymentDetailsReady := false
	isSale := invoiceType == "sale"
	if isSale {
		settings, settingsErr := s.loadMessageSettingsForComposition(ctx)
		if settingsErr != nil {
			return composedMessage{}, settingsErr
		}
		paymentDetailsReady = paymentDetailsConfigured(settings)
		// The reference passes 'active' literally here (the invoice
		// composition never re-reads the sale status) — preserved.
		if payNowEligibleForSale("active", data.Due, paymentDetailsReady) {
			logicalTemplateKey = "sale_invoice_payable"
		} else {
			logicalTemplateKey = "sale_invoice"
		}
	} else if invoiceType == "purchase" {
		logicalTemplateKey = "purchase_bill"
	} else {
		logicalTemplateKey = "proforma_quotation"
	}

	out := composedMessage{
		Kind:               "invoice",
		LogicalTemplateKey: logicalTemplateKey,
		Recipient:          recipient,
		BodyParameters:     invoiceBodyValues(partyName, data),
		Document:           doc,
	}
	if isSale {
		out.SaleID = invoiceID
		// The reference fingerprints the sale invoice with the literal
		// 'active' status — preserved exactly (see composer quirk note).
		out.Fingerprint = revalidationFingerprint{
			HasSaleState:        true,
			SaleStatus:          "active",
			Due:                 data.Due,
			Recipient:           recipient,
			PaymentDetailsReady: paymentDetailsReady,
			LogicalTemplateKey:  logicalTemplateKey,
		}
	} else {
		out.Fingerprint = revalidationFingerprint{
			Recipient:           recipient,
			PaymentDetailsReady: false,
			LogicalTemplateKey:  logicalTemplateKey,
		}
	}
	return out, nil
}

// loadMessageSettingsForComposition is the composition-path settings read.
func (s *Service) loadMessageSettingsForComposition(ctx context.Context) (MessageSettings, error) {
	return loadMessageSettings(ctx, s.pool)
}

// invoiceBodyValues builds the four positional invoice values shared by
// both sale templates (party_name, invoice_number, grand_total,
// balance_due).
func invoiceBodyValues(partyName string, data documents.InvoiceData) []string {
	return []string{
		partyName,
		data.BillNumber,
		money(data.FinalTotal),
		money(data.Due),
	}
}

// ─── Reminder composition (invoice-level, CURRENT state) ────────────────────

// composeReminderMessage composes a reminder. ONE composition read:
// eligibility gate + message content from the SAME CURRENT state.
func (s *Service) composeReminderMessage(ctx context.Context, saleID string) (composedMessage, error) {
	// Eligibility read: the sale's status/due + the reminder chain config.
	st, err := s.loadSaleValidationState(ctx, saleID)
	if err != nil {
		return composedMessage{}, err
	}
	if !st.Exists {
		return composedMessage{}, invoiceNotFoundError()
	}
	cfg, err := s.loadReminderConfig(ctx, saleID)
	if err != nil {
		return composedMessage{}, err
	}

	reason := ""
	switch {
	case st.Status != "active":
		reason = "invoice " + st.Status
	case st.Due <= 0:
		reason = "invoice fully paid"
	case cfg != nil && (!cfg.Enabled || cfg.RemindersSent >= cfg.MaxReminders):
		if cfg.Enabled {
			reason = "configured reminder limit reached"
		} else {
			reason = "reminders disabled"
		}
	}
	if reason != "" {
		return composedMessage{}, reminderNotEligibleWithReason(reason)
	}

	// The document composition (same pipeline the invoice path uses).
	data, doc, err := s.documents.ComposeSaleInvoice(ctx, saleID)
	if err != nil {
		return composedMessage{}, err
	}
	partyNumber := ""
	if data.Party != nil && data.Party.Number != nil {
		partyNumber = *data.Party.Number
	}
	partyName := ""
	if data.Party != nil && data.Party.Name != nil {
		partyName = *data.Party.Name
	}
	recipient, err := requireRecipient(partyNumber, data.BillNumber, "invoice")
	if err != nil {
		return composedMessage{}, err
	}

	// The reminder carries the CURRENT Sales invoice PDF + CURRENT balance;
	// the payable variant (Pay now) requires the payment-details capability.
	settings, settingsErr := s.loadMessageSettingsForComposition(ctx)
	if settingsErr != nil {
		return composedMessage{}, settingsErr
	}
	ready := paymentDetailsConfigured(settings)
	key := "payment_reminder"
	if payNowEligibleForSale("active", data.Due, ready) {
		key = "payment_reminder_payable"
	}

	return composedMessage{
		Kind:               "reminder",
		LogicalTemplateKey: key,
		SaleID:             saleID,
		Recipient:          recipient,
		// (party_name, balance_due, invoice_number, invoice_date)
		BodyParameters: []string{partyName, money(data.Due), data.BillNumber, data.Date},
		Document:       doc,
		Fingerprint: revalidationFingerprint{
			HasSaleState:        true,
			SaleStatus:          st.Status,
			Due:                 st.Due,
			Recipient:           recipient,
			PaymentDetailsReady: ready,
			LogicalTemplateKey:  key,
		},
	}, nil
}

// reminderNotEligibleWithReason carries the eligibility reason as an
// internal detail on the canonical REMINDER_NOT_ELIGIBLE error.
func reminderNotEligibleWithReason(reason string) error {
	return reminderNotEligibleError().WithDetail("reason", reason)
}

// ─── Receipt composition ────────────────────────────────────────────────────

// composeReceiptMessage composes a payment receipt from CURRENT state.
func (s *Service) composeReceiptMessage(ctx context.Context, paymentID string, direction string) (composedMessage, error) {
	data, doc, err := s.documents.ComposePaymentReceipt(ctx, paymentID, documents.PaymentDirection(direction))
	if err != nil {
		return composedMessage{}, err
	}
	if data.Party == nil {
		// The payment loader throws PAYMENT_NOT_FOUND itself; a missing
		// party shape here is a data-integrity failure.
		return composedMessage{}, paymentNotFoundError()
	}
	partyNumber := ""
	if data.Party.Number != nil {
		partyNumber = *data.Party.Number
	}
	partyName := ""
	if data.Party.Name != nil {
		partyName = *data.Party.Name
	}
	recipient, err := requireRecipient(partyNumber, data.ReceiptNumber, "payment")
	if err != nil {
		return composedMessage{}, err
	}

	key := "payment_received"
	if direction == "out" {
		key = "payment_sent"
	}
	invoiceNumber := ""
	if data.InvoiceNumber != nil {
		invoiceNumber = *data.InvoiceNumber
	}
	balanceDue := money(0)
	if data.InvoiceDue != nil {
		balanceDue = money(*data.InvoiceDue)
	}
	return composedMessage{
		Kind:               "receipt",
		LogicalTemplateKey: key,
		Recipient:          recipient,
		// (party_name, payment_amount, payment_date, invoice_number, balance_due)
		BodyParameters: []string{partyName, money(data.Amount), data.Date, invoiceNumber, balanceDue},
		Document:       doc,
		Fingerprint: revalidationFingerprint{
			PaymentDetailsReady: false,
			LogicalTemplateKey:  key,
		},
	}, nil
}

// ─── Statement composition ──────────────────────────────────────────────────

// composeStatementMessage composes a payment statement from CURRENT state.
func (s *Service) composeStatementMessage(ctx context.Context, invoiceID string, direction string) (composedMessage, error) {
	data, doc, err := s.documents.ComposePaymentStatement(ctx, invoiceID, documents.PaymentDirection(direction))
	if err != nil {
		return composedMessage{}, err
	}
	if data.Party == nil {
		return composedMessage{}, invoiceNotFoundError()
	}
	partyNumber := ""
	if data.Party.Number != nil {
		partyNumber = *data.Party.Number
	}
	partyName := ""
	if data.Party.Name != nil {
		partyName = *data.Party.Name
	}
	recipient, err := requireRecipient(partyNumber, data.StatementNumber, "payment")
	if err != nil {
		return composedMessage{}, err
	}

	key := "payment_statement_in"
	if direction == "out" {
		key = "payment_statement_out"
	}
	invoiceNumber := ""
	if data.InvoiceNumber != nil {
		invoiceNumber = *data.InvoiceNumber
	}
	totalPaid := money(0)
	if data.TotalPaid != nil {
		totalPaid = money(*data.TotalPaid)
	}
	balanceDue := money(0)
	if data.BalanceDue != nil {
		balanceDue = money(*data.BalanceDue)
	}
	return composedMessage{
		Kind:               "statement",
		LogicalTemplateKey: key,
		Recipient:          recipient,
		// (party_name, invoice_number, total_paid, balance_due)
		BodyParameters: []string{partyName, invoiceNumber, totalPaid, balanceDue},
		Document:       doc,
		Fingerprint: revalidationFingerprint{
			PaymentDetailsReady: false,
			LogicalTemplateKey:  key,
		},
	}, nil
}

// ─── Final pre-submission revalidation (ONE focused fingerprint query) ──────

// revalidateBeforeSubmission reloads the CURRENT critical mutable state and
// compares it to the composition fingerprint. Returns the mismatch reason
// ("" = unchanged). The caller cancels or recomposes (bounded) — never
// sends stale payable content blindly.
func (s *Service) revalidateBeforeSubmission(ctx context.Context, composed composedMessage) (string, error) {
	fp := composed.Fingerprint

	// Non-sale documents: no critical mutable state beyond composition.
	if composed.Kind != "invoice" && composed.Kind != "reminder" {
		return "", nil
	}

	saleID := composed.SaleID
	isSaleMessage := strings.HasPrefix(composed.LogicalTemplateKey, "sale_invoice")
	isReminder := composed.Kind == "reminder"

	if (isSaleMessage || isReminder) && saleID != "" {
		read, err := s.readSaleRevalidationFingerprint(ctx, saleID)
		if err != nil {
			return "", err
		}
		if !read.Exists {
			return "sale deleted", nil
		}
		if fp.HasSaleState && fp.SaleStatus != "" && read.Status != fp.SaleStatus {
			return "sale status changed (" + fp.SaleStatus + " → " + orMissing(read.Status) + ")", nil
		}
		currentDue := read.Due
		if fp.HasSaleState && currentDue != fp.Due {
			return "balance changed (₹" + jsNumber(fp.Due) + " → ₹" + jsNumber(currentDue) + ")", nil
		}
		if currentDue <= 0 && strings.HasSuffix(composed.LogicalTemplateKey, "_payable") {
			return "invoice fully paid while composing", nil
		}

		if strings.HasSuffix(composed.LogicalTemplateKey, "_payable") {
			// Recipient changes: never send current payable invoice content
			// to a stale phone.
			currentPhone := normalizeIndianPhone(read.PartyPhone)
			if currentPhone != "" && currentPhone != composed.Recipient {
				return "party phone changed (" + composed.Recipient + " → " + currentPhone + ")", nil
			}
			// Pay Now template choice: the payment-details capability
			// disabled while composing must not expose a dead Pay Now button.
			if !read.PaymentReady {
				return "payment details are no longer configured", nil
			}
		}
	}
	return "", nil
}

func orMissing(v string) string {
	if v == "" {
		return "missing"
	}
	return v
}

// jsNumber renders a float the way JavaScript's Number→string would
// (shortest round-trip; used in mismatch messages verbatim).
func jsNumber(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}
