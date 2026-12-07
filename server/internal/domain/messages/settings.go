// Copyright (c) 2026 developerasaad
// All rights reserved.

// Message settings singleton — the five auto-send booleans plus the UPI
// payment-details configuration (enabled / upi_id / qr_storage_path).
// Reads treat a missing row as defaults; the write path upserts the row on
// first change (the singleton may not exist on a fresh database). Ported
// from core/settings.ts.
package messages

import (
	"context"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// MessageSettings is the message_settings row contract.
type MessageSettings struct {
	AutoSendSale          bool
	AutoSendPurchase      bool
	AutoSendProforma      bool
	AutoSendReceiptIn     bool
	AutoSendReceiptOut    bool
	PaymentDetailsEnabled bool
	PaymentUpiID          *string
	PaymentQrStoragePath  *string
}

// defaultSettings is the missing-row read.
var defaultSettings = MessageSettings{}

// paymentDetailsConfigured reports whether the payment-details capability
// is complete (enabled + UPI ID + QR path). The DB CHECK
// (message_settings_payment_shape) is the second line of defense; this is
// the in-process eligibility read used by composers, requestPaymentDetails
// and the executor.
func paymentDetailsConfigured(s MessageSettings) bool {
	return s.PaymentDetailsEnabled &&
		s.PaymentUpiID != nil && trimOrNull(*s.PaymentUpiID) != "" &&
		s.PaymentQrStoragePath != nil && trimOrNull(*s.PaymentQrStoragePath) != ""
}

func trimOrNull(v string) string {
	return trimString(v)
}

func trimString(v string) string {
	// bounded trim (settings values are short)
	for len(v) > 0 && (v[0] == ' ' || v[0] == '\t') {
		v = v[1:]
	}
	for len(v) > 0 && (v[len(v)-1] == ' ' || v[len(v)-1] == '\t') {
		v = v[:len(v)-1]
	}
	return v
}

const settingsColumns = `auto_send_sale, auto_send_purchase, auto_send_proforma,
       auto_send_receipt_in, auto_send_receipt_out,
       payment_details_enabled, payment_upi_id, payment_qr_storage_path`

// loadMessageSettings reads the singleton (missing row → defaults).
func loadMessageSettings(ctx context.Context, pool *database.Pool) (MessageSettings, error) {
	var s MessageSettings
	err := pool.QueryRow(ctx, `
		SELECT `+settingsColumns+`
		FROM public.message_settings WHERE singleton = 1`).Scan(
		&s.AutoSendSale, &s.AutoSendPurchase, &s.AutoSendProforma,
		&s.AutoSendReceiptIn, &s.AutoSendReceiptOut,
		&s.PaymentDetailsEnabled, &s.PaymentUpiID, &s.PaymentQrStoragePath)
	if err != nil {
		if err == pgx.ErrNoRows {
			return defaultSettings, nil
		}
		return defaultSettings, dbStep("message_settings.select", err, "The message settings could not be read.")
	}
	return s, nil
}

// SettingsPatch is a partial settings update (present fields only).
type SettingsPatch struct {
	AutoSendSale       *bool
	AutoSendPurchase   *bool
	AutoSendProforma   *bool
	AutoSendReceiptIn  *bool
	AutoSendReceiptOut *bool
}

// updateMessageSettings upserts the singleton: the row may not exist yet,
// so the write path must create it; non-patched columns default (false) on
// the INSERT side only.
func updateMessageSettings(ctx context.Context, pool *database.Pool, patch SettingsPatch) (MessageSettings, error) {
	columns := []string{}
	var insertParams []any
	add := func(name string, value any, present bool) {
		if !present {
			return
		}
		columns = append(columns, name)
		insertParams = append(insertParams, value)
	}
	add("auto_send_sale", derefBool(patch.AutoSendSale), patch.AutoSendSale != nil)
	add("auto_send_purchase", derefBool(patch.AutoSendPurchase), patch.AutoSendPurchase != nil)
	add("auto_send_proforma", derefBool(patch.AutoSendProforma), patch.AutoSendProforma != nil)
	add("auto_send_receipt_in", derefBool(patch.AutoSendReceiptIn), patch.AutoSendReceiptIn != nil)
	add("auto_send_receipt_out", derefBool(patch.AutoSendReceiptOut), patch.AutoSendReceiptOut != nil)
	if len(columns) == 0 {
		return MessageSettings{}, apperrors.RequestInvalid().WithMessage("At least one settings field is required.")
	}

	// Param layout: $1..$5 = the INSERT-side values (patched columns take
	// their value; non-patched default false), $6.. = the patch values for
	// the ON CONFLICT UPDATE side.
	insertValues := []string{}
	allSettingsCols := []string{"auto_send_sale", "auto_send_purchase", "auto_send_proforma", "auto_send_receipt_in", "auto_send_receipt_out"}
	for _, col := range allSettingsCols {
		if idx := slices.Index(columns, col); idx >= 0 {
			insertValues = append(insertValues, placeholder(idx+1))
		} else {
			insertValues = append(insertValues, "false")
		}
	}
	setClause := ""
	for i, c := range columns {
		if i > 0 {
			setClause += ", "
		}
		// Contiguous numbering: $1..$n = the INSERT-side params (only the
		// patched columns carry params); $n+1.. = the UPDATE side.
		setClause += `"` + c + `" = ` + placeholder(len(insertParams)+1+i)
	}
	allArgs := append([]any{}, insertParams...)
	allArgs = append(allArgs, insertParams...) // the UPDATE side repeats the same values

	var out MessageSettings
	err := pool.QueryRow(ctx, `
		INSERT INTO public.message_settings (`+settingsColumns+`)
		VALUES (`+insertValues[0]+`, `+insertValues[1]+`, `+insertValues[2]+`, `+insertValues[3]+`, `+insertValues[4]+`, false, NULL, NULL)
		ON CONFLICT (singleton) DO UPDATE
		SET `+setClause+`, updated_at = now()
		RETURNING `+settingsColumns, allArgs...).
		Scan(&out.AutoSendSale, &out.AutoSendPurchase, &out.AutoSendProforma,
			&out.AutoSendReceiptIn, &out.AutoSendReceiptOut,
			&out.PaymentDetailsEnabled, &out.PaymentUpiID, &out.PaymentQrStoragePath)
	if err != nil {
		return MessageSettings{}, dbStep("message_settings.update", err, "The message settings could not be saved.")
	}
	return out, nil
}

func derefBool(b *bool) bool { return b != nil && *b }

func placeholder(n int) string {
	return "$" + strconv.Itoa(n)
}

// dbStep wraps a failed SQL step into the canonical error with safe
// diagnostics (operation name, pg code, message — never payloads).
func dbStep(step string, err error, publicMessage string) error {
	appErr := apperrors.InternalError().WithMessage(publicMessage).WithCause(err)
	if pgErr, ok := err.(*pgconn.PgError); ok {
		appErr = appErr.WithDetail("step", step).
			WithDetail("pgCode", pgErr.Code).
			WithDetail("pgMessage", boundedText(pgErr.Message, 400))
		return appErr
	}
	return appErr.WithDetail("step", step)
}

func boundedText(v string, max int) string {
	if len(v) <= max {
		return v
	}
	return v[:max] + "…"
}

// UpdateMessageSettings upserts the auto-send switches (the settings
// route's write path).
func (s *Service) UpdateMessageSettings(ctx context.Context, patch SettingsPatch) (MessageSettings, error) {
	return updateMessageSettings(ctx, s.pool, patch)
}
