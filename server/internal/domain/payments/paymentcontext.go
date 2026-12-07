// Copyright (c) 2026 developerasaad
// All rights reserved.

// The payment action context (Phase 2b): the authoritative business
// contract the payment dialog consumes — eligibility, the amount bound,
// the admissible date window (the SAME semantics the Receive / Pay
// mutations enforce: the payment's own date must resolve to the single
// OPEN year, never precede the bill's date, and never exceed the
// business date), and the banking pickers. One HTTP request replaces the
// client-side reconstruction of these rules; the mutations remain the
// authoritative revalidation point at submit time.
package payments

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// OpenYearScope is the single open financial year's date bounds.
type OpenYearScope struct {
	ID        string `json:"id"`
	StartDate string `json:"start_date"`
	EndDate   string `json:"end_date"`
}

// PaymentContext is everything the record-payment action needs, computed
// by the server. `minimum_date`/`maximum_date` are the admissible payment
// dates (null when no window exists — no open year). The zero values are
// never authoritative: `allowed=false` always carries a `reason`.
type PaymentContext struct {
	Allowed       bool           `json:"allowed"`
	Reason        string         `json:"reason,omitempty"`
	BillNumber    string         `json:"bill_number"`
	Date          string         `json:"date"`
	Total         float64        `json:"total"`
	Paid          float64        `json:"paid"`
	Due           float64        `json:"due"`
	Status        string         `json:"status"`
	OpenYear      *OpenYearScope `json:"open_year"`
	MaximumAmount float64        `json:"maximum_amount"`
	MinimumDate   *string        `json:"minimum_date"`
	MaximumDate   *string        `json:"maximum_date"`
	BusinessDate  string         `json:"business_date"`
	Accounts      []BankAccount  `json:"accounts"`
	PaymentModes  []PaymentMode  `json:"payment_modes"`
}

// The not-allowed reasons (stable contract values the dialog maps to
// user-facing wording).
const (
	reasonCancelled   = "cancelled"
	reasonPaidInFull  = "paid_in_full"
	reasonNoOpenYear  = "no_open_year"
	reasonEmptyWindow = "empty_date_window"
)

// PaymentContext loads the record-payment context for one sale or
// purchase invoice ('sale' | 'purchase'). The invoice row, the open year,
// and the business date are read in ONE query so the window can never be
// assembled from different snapshots; the banking pickers ride the two
// existing list queries. The mutation's own guards (row lock, FY lock,
// business-date check) remain the final authority at submit time.
func (s *Service) PaymentContext(ctx context.Context, invoiceType, invoiceID string) (PaymentContext, error) {
	if invoiceType != "sale" && invoiceType != "purchase" {
		return PaymentContext{}, requestInvalid("invoiceType must be 'sale' or 'purchase'.")
	}
	if !uuidPattern.MatchString(invoiceID) {
		return PaymentContext{}, requestInvalid("id must be a valid invoice id.")
	}

	table, totalColumn := "sales", "final_total"
	if invoiceType == "purchase" {
		table, totalColumn = "purchases", "total"
	}

	var (
		out          PaymentContext
		saleDate     time.Time
		openYearID   *string
		openStart    *time.Time
		openEnd      *time.Time
		businessDate time.Time
	)
	err := s.pool.QueryRow(ctx, `
                SELECT inv.bill_number, inv.date, inv.`+totalColumn+`, inv.paid, inv.due, inv.status,
                       fy.id, fy.start_date, fy.end_date, private.business_date()
                  FROM public.`+table+` inv
                  LEFT JOIN LATERAL (
                        SELECT id, start_date, end_date FROM public.financial_years
                         WHERE status = 'open' ORDER BY start_date LIMIT 1) fy ON true
                 WHERE inv.id = $1`, invoiceID).
		Scan(&out.BillNumber, &saleDate, &out.Total, &out.Paid, &out.Due, &out.Status,
			&openYearID, &openStart, &openEnd, &businessDate)
	if errors.Is(err, pgx.ErrNoRows) {
		return PaymentContext{}, invoiceNotFoundForType(invoiceType)
	}
	if err != nil {
		return PaymentContext{}, internal(err)
	}

	out.Date = saleDate.Format("2006-01-02")
	out.BusinessDate = businessDate.Format("2006-01-02")
	out.MaximumAmount = out.Due

	if openYearID != nil {
		out.OpenYear = &OpenYearScope{
			ID:        *openYearID,
			StartDate: openStart.Format("2006-01-02"),
			EndDate:   openEnd.Format("2006-01-02"),
		}
	}

	// The admissible window — the same rules the mutations enforce:
	// inside the OPEN year, never before the bill's own date, never after
	// the business date.
	switch {
	case out.Status != "active":
		out.Reason = reasonCancelled
	case out.Due <= 0:
		out.Reason = reasonPaidInFull
	case out.OpenYear == nil:
		out.Reason = reasonNoOpenYear
	default:
		minDate := saleDate
		if openStart.After(minDate) {
			minDate = *openStart
		}
		maxDate := businessDate
		if openEnd.Before(maxDate) {
			maxDate = *openEnd
		}
		if minDate.After(maxDate) {
			out.Reason = reasonEmptyWindow
		} else {
			minText := minDate.Format("2006-01-02")
			maxText := maxDate.Format("2006-01-02")
			out.MinimumDate = &minText
			out.MaximumDate = &maxText
			out.Allowed = true
		}
	}

	if out.Accounts, err = s.ListBankAccounts(ctx); err != nil {
		return PaymentContext{}, err
	}
	if out.PaymentModes, err = s.ListPaymentModes(ctx); err != nil {
		return PaymentContext{}, err
	}
	return out, nil
}

// invoiceNotFoundForType renders the family-correct 404.
func invoiceNotFoundForType(invoiceType string) error {
	if invoiceType == "purchase" {
		return apperrors.New("PURCHASE_NOT_FOUND", 404, apperrors.CategoryNotFound,
			"This purchase bill does not exist.")
	}
	return apperrors.New("SALE_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This sale invoice does not exist.")
}
