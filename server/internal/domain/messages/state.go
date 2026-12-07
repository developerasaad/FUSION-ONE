// Copyright (c) 2026 developerasaad
// All rights reserved.

// Composition state loading — the messaging runtime's CURRENT-state reads
// that are NOT part of the document pipeline: the focused validation reads
// (revalidation + Pay Now eligibility) and the reminder configuration.
// Ported from core/state.ts (the document compositions live in the
// documents package — the same queries, ported there in M11).
package messages

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// saleValidationState is the focused read for reminder eligibility and
// payment interaction guards.
type saleValidationState struct {
	Exists     bool
	Status     string
	Due        float64
	BillNumber string
	PartyName  string
	PartyPhone string
}

// loadSaleValidationState reads exactly the facts that can invalidate a
// prepared send or a payment interaction: sale status/due/bill number +
// the CURRENT party name/phone.
func (s *Service) loadSaleValidationState(ctx context.Context, saleID string) (saleValidationState, error) {
	var st saleValidationState
	err := s.pool.QueryRow(ctx, `
		SELECT s.status, s.due, s.bill_number, p.name, p.number
		FROM public.sales s
		LEFT JOIN public.parties p ON p.id = s.party_id
		WHERE s.id = $1`, saleID).
		Scan(&st.Status, &st.Due, &st.BillNumber, &st.PartyName, &st.PartyPhone)
	if err != nil {
		if err == pgx.ErrNoRows {
			return st, nil
		}
		return st, dbStep("sales.validation_select", err, "The sale state could not be read.")
	}
	st.Exists = true
	return st, nil
}

// revalidationRead is the ONE fingerprint query's result.
type revalidationRead struct {
	Exists       bool
	Status       string
	Due          float64
	PartyPhone   string
	PaymentReady bool
}

// readSaleRevalidationFingerprint reloads the CURRENT critical mutable
// state in ONE query — sale existence/status/due, the CURRENT party phone,
// and the payment-details readiness.
func (s *Service) readSaleRevalidationFingerprint(ctx context.Context, saleID string) (revalidationRead, error) {
	var r revalidationRead
	err := s.pool.QueryRow(ctx, `
		SELECT (s.id IS NOT NULL) AS exists,
		       s.status, s.due, p.number AS party_phone,
		       COALESCE((
		         SELECT ms.payment_details_enabled
		           AND NULLIF(ms.payment_upi_id, '') IS NOT NULL
		           AND NULLIF(ms.payment_qr_storage_path, '') IS NOT NULL
		         FROM public.message_settings ms WHERE ms.singleton = 1
		       ), false) AS payment_details_ready
		FROM public.sales s
		LEFT JOIN public.parties p ON p.id = s.party_id
		WHERE s.id = $1`, saleID).
		Scan(&r.Exists, &r.Status, &r.Due, &r.PartyPhone, &r.PaymentReady)
	if err != nil {
		if err == pgx.ErrNoRows {
			// No row: the sale does not exist at all.
			return revalidationRead{}, nil
		}
		return r, dbStep("sales.revalidation_select", err, "The sale state could not be read.")
	}
	return r, nil
}

// reminderConfigRow is the reminder eligibility input.
type reminderConfigRow struct {
	Enabled       bool
	FrequencyDays int
	MaxReminders  int
	RemindersSent int
}

// loadReminderConfig reads the reminder config for a sale (nil when the
// chain was never configured).
func (s *Service) loadReminderConfig(ctx context.Context, saleID string) (*reminderConfigRow, error) {
	var cfg reminderConfigRow
	err := s.pool.QueryRow(ctx, `
		SELECT enabled, frequency_days, max_reminders, reminders_sent
		FROM public.reminder_settings WHERE sale_id = $1`, saleID).
		Scan(&cfg.Enabled, &cfg.FrequencyDays, &cfg.MaxReminders, &cfg.RemindersSent)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, dbStep("reminder_settings.select_state", err, "The reminder configuration could not be read.")
	}
	return &cfg, nil
}
