// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package payments owns the money-movement surfaces: subsequent payments
// received against sales invoices (the receive_payment port, migration
// 0023 — pay_purchase was ported with the purchases domain in M8), the
// payment registers (the Money Register lists + per-invoice history), and
// the account management surface (bank accounts, payment modes, fund
// additions, transfers, and the account ledger reads).
package payments

import (
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/keyset"
)

// Service implements the payments + accounts domain.
type Service struct {
	pool *database.Pool
	fy   *financialyear.Resolver
}

// NewService creates the payments service.
func NewService(pool *database.Pool, fy *financialyear.Resolver) *Service {
	return &Service{pool: pool, fy: fy}
}

// ─────────────────────────────────────────────────────────────────────────────
// receive_payment (the 0023 port)
// ─────────────────────────────────────────────────────────────────────────────

// ReceiveInput is one payment received against a sale invoice.
type ReceiveInput struct {
	SaleID        string   `json:"sale_id"`
	Amount        *float64 `json:"amount"`
	Date          string   `json:"date"`
	BankAccountID string   `json:"bank_account_id"`
	PaymentModeID string   `json:"payment_mode_id"`
}

// Receive records a subsequent customer payment. The sale row is locked,
// the payment's own date must resolve to an OPEN year (cross-year
// collection: a closed-year invoice is collectible from the open year),
// and the payment + ledger rows land in the payment date's year. The
// auto-receipt intent is armed in the same transaction.
func (s *Service) Receive(ctx context.Context, actorID string, input ReceiveInput) error {
	if input.Amount == nil || math.IsNaN(*input.Amount) || math.IsInf(*input.Amount, 0) || *input.Amount <= 0 {
		return paymentRejected("Enter a payment amount greater than zero")
	}
	if input.Date == "" {
		return paymentRejected("Payment date is required")
	}
	payDate, err := parseDate(input.Date)
	if err != nil {
		return requestInvalid("A valid payment date is required.")
	}
	if !uuidPattern.MatchString(input.BankAccountID) {
		return requestInvalid("A valid bank account is required.")
	}
	if input.PaymentModeID != "" && !uuidPattern.MatchString(input.PaymentModeID) {
		return requestInvalid("A valid payment mode is required.")
	}

	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "payments.create"); err != nil {
			return err
		}

		// 1. Lock the invoice; validate status and amount-under-due.
		var paid, due float64
		var partyID, status string
		var saleDate time.Time
		err := tx.QueryRow(ctx, `
			SELECT paid, due, party_id, date, status
			  FROM public.sales WHERE id = $1 FOR UPDATE`, input.SaleID).
			Scan(&paid, &due, &partyID, &saleDate, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return paymentRejected("Sale not found")
		}
		if err != nil {
			return internal(err)
		}
		if status != "active" {
			return paymentRejected("This sale is cancelled — payments can no longer be received against it")
		}
		if *input.Amount > due {
			return paymentRejected("Cannot exceed due amount")
		}

		// 2. Lock the FY covering the payment date (the close-vs-payment
		// serialization point) and validate its state.
		var payFYID, payFYStatus string
		err = tx.QueryRow(ctx,
			`SELECT fy_id, fy_status FROM private.lock_fy_covering_date($1)`, payDate).
			Scan(&payFYID, &payFYStatus)
		if errors.Is(err, pgx.ErrNoRows) {
			return paymentRejected(fmt.Sprintf("No financial year covers the payment date %s",
				payDate.Format("2006-01-02")))
		}
		if err != nil {
			return internal(err)
		}
		if payFYStatus == "closed" {
			return paymentRejected(fmt.Sprintf(
				"The payment date %s falls in a closed financial year — payments can only be recorded in the open year",
				payDate.Format("2006-01-02")))
		}
		if payFYStatus != "open" {
			return paymentRejected(fmt.Sprintf(
				"The payment date %s falls in a financial year that has not been opened yet",
				payDate.Format("2006-01-02")))
		}
		if payDate.Before(saleDate) {
			return paymentRejected(fmt.Sprintf("Payment date cannot be before the invoice date (%s)",
				saleDate.Format("2006-01-02")))
		}
		var businessDate time.Time
		if err := tx.QueryRow(ctx, `SELECT private.business_date()`).Scan(&businessDate); err != nil {
			return internal(err)
		}
		if payDate.After(businessDate) {
			return paymentRejected("Payment date cannot be in the future")
		}

		// 3. Current-outstanding maintenance + the payment row + its 1:1
		// ledger pairing (all in the payment's FY).
		if _, err := tx.Exec(ctx, `
			UPDATE public.sales SET paid = paid + $2, due = due - $2
			 WHERE id = $1`, input.SaleID, *input.Amount); err != nil {
			return mapPaymentsError(err)
		}
		var paymentID string
		if err := tx.QueryRow(ctx, `
			INSERT INTO public.payments_in
			       (sale_id, party_id, amount, bank_account_id, payment_mode_id,
			        date, financial_year_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			RETURNING id`,
			input.SaleID, partyID, *input.Amount, input.BankAccountID,
			uuidOrNull(input.PaymentModeID), payDate, payFYID).Scan(&paymentID); err != nil {
			return mapPaymentsError(err)
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO public.account_transactions
			       (bank_account_id, payment_mode_id, type, amount, date,
			        reference_type, reference_id, financial_year_id)
			VALUES ($1, $2, 'credit', $3, $4, 'payment_in', $5, $6)`,
			input.BankAccountID, uuidOrNull(input.PaymentModeID), *input.Amount,
			payDate, paymentID, payFYID); err != nil {
			return mapPaymentsError(err)
		}

		// 4. The automatic receipt intent (Payment In switch).
		if _, err := tx.Exec(ctx,
			`SELECT private.create_auto_receipt_job('in', $1)`, paymentID); err != nil {
			return mapPaymentsError(err)
		}

		// Alert maintenance (0067): the collected receivable (amount
		// updates; resolves at due 0) -- same transaction. Works for
		// closed-year bills too (paid/due are the deliberately live
		// columns; the alert write itself is year-independent).
		if _, err := tx.Exec(ctx, `SELECT private.maintain_sale_alert($1)`, input.SaleID); err != nil {
			return mapPaymentsError(err)
		}
		return nil
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// Registers and history (reads)
// ─────────────────────────────────────────────────────────────────────────────

// PartyEmbed is the joined party summary.
type PartyEmbed struct {
	ID   string  `json:"id"`
	Name *string `json:"name"`
}

// AccountEmbed is the joined bank-account name.
type AccountEmbed struct {
	Name *string `json:"name"`
}

// ModeEmbed is the joined payment-mode name.
type ModeEmbed struct {
	Name *string `json:"name"`
}

// BillEmbed is the joined bill number of the paid document.
type BillEmbed struct {
	BillNumber string `json:"bill_number"`
}

// PaymentInRow is one money-in register row (the Money Register shape).
type PaymentInRow struct {
	ID          string        `json:"id"`
	Amount      float64       `json:"amount"`
	Date        string        `json:"date"`
	SaleID      string        `json:"sale_id"`
	Party       *PartyEmbed   `json:"parties"`
	BankAccount *AccountEmbed `json:"bank_accounts"`
	PaymentMode *ModeEmbed    `json:"payment_modes"`
	Sale        *BillEmbed    `json:"sales"`
}

// PaymentOutRow is one money-out register row.
type PaymentOutRow struct {
	ID          string        `json:"id"`
	Amount      float64       `json:"amount"`
	Date        string        `json:"date"`
	PurchaseID  string        `json:"purchase_id"`
	Party       *PartyEmbed   `json:"parties"`
	BankAccount *AccountEmbed `json:"bank_accounts"`
	PaymentMode *ModeEmbed    `json:"payment_modes"`
	Purchase    *BillEmbed    `json:"purchases"`
}

// RegisterPage is one bounded, server-paginated page of the Money
// Register for one direction (payments in or out) under the effective
// financial year.
type RegisterPage struct {
	Items []any                   `json:"items"`
	Page  keyset.PageInfo         `json:"page"`
	FY    financialyear.FYContext `json:"fy"`
}

// RegisterPage returns one direction's bounded page (direction "in" or
// "out"), newest first, newest date first. explicitFY is optional user
// intent (absent → the open year). Search matches the party name or the
// referenced bill number.
func (s *Service) RegisterPage(ctx context.Context, direction, explicitFY, search string, limit int, cursor string) (*RegisterPage, error) {
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	if direction != "in" && direction != "out" {
		return nil, requestInvalid("direction must be 'in' or 'out'.")
	}
	limit = keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 3)
	if !ok {
		return nil, requestInvalid("The payments cursor is invalid.")
	}

	table, refJoin, refBill := "public.payments_in", "LEFT JOIN public.sales s ON s.id = p.sale_id", "s.bill_number"
	if direction == "out" {
		table, refJoin, refBill = "public.payments_out", "LEFT JOIN public.purchases s ON s.id = p.purchase_id", "s.bill_number"
	}

	args := []any{eff.FinancialYear.ID}
	sanitized := keyset.SanitizeSearch(search)
	if sanitized != "" {
		args = append(args, "%"+keyset.EscapeLike(sanitized)+"%")
	} else {
		args = append(args, nil)
	}
	keysetPred := ""
	if parts != nil {
		if _, err := time.Parse("2006-01-02", parts[0]); err != nil {
			return nil, requestInvalid("The payments cursor is invalid.")
		}
		args = append(args, parts[0], parts[1], parts[2])
		keysetPred = ` AND (p.date, p.created_at, p.id) < ($3::date, $4::timestamptz, $5::uuid)`
	}
	args = append(args, limit+1)

	query := `
                SELECT p.id, p.amount, p.date::text,
                       pt.id, pt.name, ba.name, pm.name, ` + refBill + `, p.created_at
                  FROM ` + table + ` p
                  LEFT JOIN public.parties pt ON pt.id = p.party_id
                  LEFT JOIN public.bank_accounts ba ON ba.id = p.bank_account_id
                  LEFT JOIN public.payment_modes pm ON pm.id = p.payment_mode_id
                  ` + refJoin + `
                 WHERE p.financial_year_id = $1
                   AND ($2::text IS NULL OR pt.name ILIKE $2::text OR ` + refBill + ` ILIKE $2::text)` + keysetPred + `
                 ORDER BY p.date DESC, p.created_at DESC, p.id
                 LIMIT $` + fmt.Sprint(len(args))

	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	type rowMeta struct {
		date      string
		createdAt time.Time
		id        string
	}
	metas := make([]rowMeta, 0, limit)
	items := make([][]any, 0, limit)
	fetched := 0
	for rows.Next() {
		var (
			r          any
			partyID    *string
			partyName  *string
			bankName   *string
			modeName   *string
			billNumber *string
		)
		if direction == "in" {
			r = PaymentInRow{}
		} else {
			r = PaymentOutRow{}
		}
		var id string
		var amount float64
		var date string
		var createdAt time.Time
		if err := rows.Scan(&id, &amount, &date, &partyID, &partyName, &bankName, &modeName, &billNumber, &createdAt); err != nil {
			return nil, internal(err)
		}
		fetched++
		if len(items) >= limit {
			continue
		}
		if direction == "in" {
			row := PaymentInRow{ID: id, Amount: amount, Date: date}
			row.Party = &PartyEmbed{ID: derefString(partyID), Name: partyName}
			row.BankAccount = &AccountEmbed{Name: bankName}
			row.PaymentMode = &ModeEmbed{Name: modeName}
			if billNumber != nil {
				row.Sale = &BillEmbed{BillNumber: *billNumber}
			}
			r = row
		} else {
			row := PaymentOutRow{ID: id, Amount: amount, Date: date}
			row.Party = &PartyEmbed{ID: derefString(partyID), Name: partyName}
			row.BankAccount = &AccountEmbed{Name: bankName}
			row.PaymentMode = &ModeEmbed{Name: modeName}
			if billNumber != nil {
				row.Purchase = &BillEmbed{BillNumber: *billNumber}
			}
			r = row
		}
		items = append(items, []any{r})
		metas = append(metas, rowMeta{date: date, createdAt: createdAt, id: id})
	}
	if err := rows.Err(); err != nil {
		return nil, internal(err)
	}
	page := keyset.PageInfo{}
	if fetched > limit && len(metas) > 0 {
		last := metas[len(metas)-1]
		page = keyset.Finalize(fetched, limit, last.date, last.createdAt.UTC().Format(time.RFC3339Nano), last.id)
	}
	out := make([]any, 0, len(items))
	for _, it := range items {
		out = append(out, it[0])
	}
	return &RegisterPage{Items: out, Page: page, FY: eff.Context()}, nil
}

// HistoryRow is one row of a single invoice's payment history (the
// Payments dialog shape: oldest first, including the creation payment).
type HistoryRow struct {
	ID          string        `json:"id"`
	Amount      float64       `json:"amount"`
	Date        string        `json:"date"`
	BankAccount *AccountEmbed `json:"bank_accounts"`
	PaymentMode *ModeEmbed    `json:"payment_modes"`
}

// SaleHistory returns every payment recorded against one sale invoice,
// oldest first.
func (s *Service) SaleHistory(ctx context.Context, saleID string) ([]HistoryRow, error) {
	return s.history(ctx, `payments_in`, `sale_id`, saleID)
}

// PurchaseHistory returns every payment recorded against one purchase
// bill, oldest first.
func (s *Service) PurchaseHistory(ctx context.Context, purchaseID string) ([]HistoryRow, error) {
	return s.history(ctx, `payments_out`, `purchase_id`, purchaseID)
}

func (s *Service) history(ctx context.Context, table, refColumn, id string) ([]HistoryRow, error) {
	if !uuidPattern.MatchString(id) {
		return nil, requestInvalid("A valid bill id is required.")
	}
	// The two table/column pairs are compile-time constants.
	var query string
	if table == `payments_in` {
		query = `
			SELECT pi.id, pi.amount, pi.date::text, ba.name, pm.name
			  FROM public.payments_in pi
			  LEFT JOIN public.bank_accounts ba ON ba.id = pi.bank_account_id
			  LEFT JOIN public.payment_modes pm ON pm.id = pi.payment_mode_id
			 WHERE pi.sale_id = $1
			 ORDER BY pi.date, pi.created_at, pi.id`
	} else {
		query = `
			SELECT po.id, po.amount, po.date::text, ba.name, pm.name
			  FROM public.payments_out po
			  LEFT JOIN public.bank_accounts ba ON ba.id = po.bank_account_id
			  LEFT JOIN public.payment_modes pm ON pm.id = po.payment_mode_id
			 WHERE po.purchase_id = $1
			 ORDER BY po.date, po.created_at, po.id`
	}
	rows, err := s.pool.Query(ctx, query, id)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	out := make([]HistoryRow, 0)
	for rows.Next() {
		var r HistoryRow
		var bankName, modeName *string
		if err := rows.Scan(&r.ID, &r.Amount, &r.Date, &bankName, &modeName); err != nil {
			return nil, internal(err)
		}
		r.BankAccount = &AccountEmbed{Name: bankName}
		r.PaymentMode = &ModeEmbed{Name: modeName}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ─────────────────────────────────────────────────────────────────────────────
// Validation + error mapping (the shared domain pattern)
// ─────────────────────────────────────────────────────────────────────────────

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func parseDate(value string) (time.Time, error) {
	return time.Parse("2006-01-02", value)
}

func uuidOrNull(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func derefString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// requirePermission runs the PostgreSQL-side permission guard (second
// challenge) inside the transaction.
func requirePermission(tx pgx.Tx, ctx context.Context, permission string) error {
	_, err := tx.Exec(ctx, "SELECT private.require_app_permission($1)", permission)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "42501" {
			return apperrors.New("API_PERMISSION_DENIED", 403, apperrors.CategoryAuthorization,
				"You do not have permission to perform this action.")
		}
		return internal(err)
	}
	return nil
}

// paymentRejected is a business-rule rejection (the reference's P0001
// texts pass through verbatim).
func paymentRejected(message string) error {
	return apperrors.New("PAYMENT_RULE_VIOLATION", 422, apperrors.CategoryBusinessRule, message)
}

func requestInvalid(message string) error {
	return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation, message)
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// mapPaymentsError converts database guards into friendly errors.
func mapPaymentsError(err error) error {
	if err == nil {
		return nil
	}
	if apperrors.As(err) != nil {
		return err
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23503":
			return requestInvalid("The selected bank account or payment mode does not exist.")
		case "23514":
			return paymentRejected("Enter a payment amount greater than zero")
		}
	}
	return internal(err)
}

// trimNotes mirrors the reference's NULLIF(btrim(coalesce(notes,”)),”).
func trimNotes(v *string) any {
	if v == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*v)
	if trimmed == "" {
		return nil
	}
	return trimmed
}
