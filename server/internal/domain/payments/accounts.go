// Copyright (c) 2026 developerasaad
// All rights reserved.

// The accounts surface: bank accounts and payment modes CRUD, fund
// additions and transfers (the add_funds / transfer_funds ports,
// migration 0023), and the account ledger reads. The balances themselves
// are always DERIVED — a fold over account_transactions per financial
// year — exactly like the product's client-side fold (no stored balance).
package payments

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/domain/financialyear"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/keyset"
)

// ─────────────────────────────────────────────────────────────────────────────
// Bank accounts + payment modes
// ─────────────────────────────────────────────────────────────────────────────

// BankAccount is one bank account row (the shared pickers' shape).
type BankAccount struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	IsCash bool   `json:"is_cash"`
}

// PaymentMode is one payment mode row (the shared pickers' shape).
type PaymentMode struct {
	ID            string `json:"id"`
	BankAccountID string `json:"bank_account_id"`
	Name          string `json:"name"`
}

// ListBankAccounts returns every bank account, cash accounts first, then
// by name (the established picker ordering).
func (s *Service) ListBankAccounts(ctx context.Context) ([]BankAccount, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT id, name, is_cash FROM public.bank_accounts
                 ORDER BY is_cash DESC, name`)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	out := make([]BankAccount, 0)
	for rows.Next() {
		var a BankAccount
		if err := rows.Scan(&a.ID, &a.Name, &a.IsCash); err != nil {
			return nil, internal(err)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ListPaymentModes returns every payment mode by name.
func (s *Service) ListPaymentModes(ctx context.Context) ([]PaymentMode, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT id, bank_account_id, name FROM public.payment_modes
                 ORDER BY name`)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	out := make([]PaymentMode, 0)
	for rows.Next() {
		var m PaymentMode
		if err := rows.Scan(&m.ID, &m.BankAccountID, &m.Name); err != nil {
			return nil, internal(err)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// CreateBankAccountInput is a new bank account (the Accounts page's form).
type CreateBankAccountInput struct {
	Name string `json:"name"`
}

// CreateBankAccount adds one non-cash bank account (the product's only
// creation path — cash accounts are provisioned by the store setup).
func (s *Service) CreateBankAccount(ctx context.Context, actorID string, input CreateBankAccountInput) (BankAccount, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return BankAccount{}, requestInvalid("Account name is required.")
	}
	var account BankAccount
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "accounts.write"); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.bank_accounts (name, is_cash)
                        VALUES ($1, false)
                        RETURNING id, name, is_cash`, name).Scan(&account.ID, &account.Name, &account.IsCash)
	})
	if err != nil {
		return BankAccount{}, mapAccountsError(err)
	}
	return account, nil
}

// RenameBankAccount renames one bank account (the product's only update).
func (s *Service) RenameBankAccount(ctx context.Context, actorID, accountID, name string) (BankAccount, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return BankAccount{}, requestInvalid("Account name is required.")
	}
	if !uuidPattern.MatchString(accountID) {
		return BankAccount{}, accountNotFound()
	}
	var account BankAccount
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "accounts.write"); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
                        UPDATE public.bank_accounts SET name = $2 WHERE id = $1
                        RETURNING id, name, is_cash`, accountID, trimmed).Scan(&account.ID, &account.Name, &account.IsCash)
		if errors.Is(err, pgx.ErrNoRows) {
			return accountNotFound()
		}
		return err
	})
	if err != nil {
		return BankAccount{}, mapAccountsError(err)
	}
	return account, nil
}

// CreatePaymentModeInput is a new payment mode on one bank account.
type CreatePaymentModeInput struct {
	BankAccountID string `json:"bank_account_id"`
	Name          string `json:"name"`
}

// CreatePaymentMode adds one payment mode under a bank account.
func (s *Service) CreatePaymentMode(ctx context.Context, actorID string, input CreatePaymentModeInput) (PaymentMode, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return PaymentMode{}, requestInvalid("Payment mode name is required.")
	}
	if !uuidPattern.MatchString(input.BankAccountID) {
		return PaymentMode{}, requestInvalid("A valid bank account is required.")
	}
	var mode PaymentMode
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "accounts.write"); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.payment_modes (bank_account_id, name)
                        VALUES ($1, $2)
                        RETURNING id, bank_account_id, name`, input.BankAccountID, name).
			Scan(&mode.ID, &mode.BankAccountID, &mode.Name)
	})
	if err != nil {
		return PaymentMode{}, mapAccountsError(err)
	}
	return mode, nil
}

// DeletePaymentMode removes one payment mode. A mode referenced by any
// payment or ledger row cannot be deleted (the FK is the referential
// guard — surfaced as a friendly error).
func (s *Service) DeletePaymentMode(ctx context.Context, actorID, modeID string) error {
	if !uuidPattern.MatchString(modeID) {
		return modeNotFound()
	}
	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "accounts.write"); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM public.payment_modes WHERE id = $1`, modeID)
		if err != nil {
			return mapAccountsError(err)
		}
		if tag.RowsAffected() == 0 {
			return modeNotFound()
		}
		return nil
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// add_funds / transfer_funds (the 0023 ports)
// ─────────────────────────────────────────────────────────────────────────────

// AddFundsInput is one fund addition.
type AddFundsInput struct {
	BankAccountID   string   `json:"bank_account_id"`
	Amount          *float64 `json:"amount"`
	Date            string   `json:"date"`
	Notes           *string  `json:"notes"`
	FinancialYearID string   `json:"financial_year_id"`
}

// AddFunds records a fund addition: one account_fund_entries row + one
// credit 'add_funds' ledger row, serialized against a concurrent year
// close by the FY row lock.
func (s *Service) AddFunds(ctx context.Context, actorID string, input AddFundsInput) (string, error) {
	if !uuidPattern.MatchString(input.BankAccountID) {
		return "", requestInvalid("A valid bank account is required.")
	}
	if !uuidPattern.MatchString(input.FinancialYearID) {
		return "", requestInvalid("A valid financial year is required.")
	}
	if input.Amount == nil || math.IsNaN(*input.Amount) || math.IsInf(*input.Amount, 0) || *input.Amount <= 0 {
		return "", paymentRejected("Enter a payment amount greater than zero")
	}
	fundDate, err := parseDate(input.Date)
	if err != nil {
		return "", requestInvalid("A valid date is required.")
	}

	var fundID string
	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "accounts.write"); err != nil {
			return err
		}

		// The serialization point: lock the FY row (close-vs-funds).
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT fy_status, fy_start, fy_end FROM private.lock_financial_year($1)`,
			input.FinancialYearID).Scan(&fyStatus, &fyStart, &fyEnd); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return fyNotFound()
			}
			return mapFyLockError(internal(err))
		}
		if fyStatus == "closed" {
			return paymentRejected("Cannot operate on a closed financial year")
		}
		if fyStatus != "open" {
			return paymentRejected("This financial year has not been opened yet")
		}
		if fundDate.Before(fyStart) || fundDate.After(fyEnd) {
			return paymentRejected(fmt.Sprintf("Date must be within financial year range (%s to %s)",
				fyStart.Format("2006-01-02"), fyEnd.Format("2006-01-02")))
		}

		var exists bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.bank_accounts WHERE id = $1)`,
			input.BankAccountID).Scan(&exists); err != nil {
			return internal(err)
		}
		if !exists {
			return paymentRejected("Bank account not found")
		}

		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.account_fund_entries (bank_account_id, amount, date, notes, financial_year_id)
                        VALUES ($1, $2, $3, $4, $5)
                        RETURNING id`,
			input.BankAccountID, *input.Amount, fundDate, trimNotes(input.Notes),
			input.FinancialYearID).Scan(&fundID); err != nil {
			return mapAccountsError(err)
		}
		_, err := tx.Exec(ctx, `
                        INSERT INTO public.account_transactions
                               (bank_account_id, payment_mode_id, type, amount, date,
                                reference_type, reference_id, financial_year_id, notes)
                        VALUES ($1, NULL, 'credit', $2, $3, 'add_funds', $4, $5, $6)`,
			input.BankAccountID, *input.Amount, fundDate, fundID,
			input.FinancialYearID, trimNotes(input.Notes))
		return err
	})
	if err != nil {
		return "", err
	}
	return fundID, nil
}

// TransferFundsInput is one inter-account transfer.
type TransferFundsInput struct {
	FromBankAccountID string   `json:"from_bank_account_id"`
	ToBankAccountID   string   `json:"to_bank_account_id"`
	Amount            *float64 `json:"amount"`
	Date              string   `json:"date"`
	Notes             *string  `json:"notes"`
	FinancialYearID   string   `json:"financial_year_id"`
}

// TransferFunds moves money between two accounts: one account_transfers
// row + a paired debit/credit ledger group, with the source-balance
// sufficiency check under the FY lock (TOCTOU-safe).
func (s *Service) TransferFunds(ctx context.Context, actorID string, input TransferFundsInput) (string, error) {
	if input.FromBankAccountID == input.ToBankAccountID {
		return "", paymentRejected("Source and destination accounts must be different")
	}
	if !uuidPattern.MatchString(input.FromBankAccountID) || !uuidPattern.MatchString(input.ToBankAccountID) {
		return "", requestInvalid("A valid bank account is required.")
	}
	if !uuidPattern.MatchString(input.FinancialYearID) {
		return "", requestInvalid("A valid financial year is required.")
	}
	if input.Amount == nil || math.IsNaN(*input.Amount) || math.IsInf(*input.Amount, 0) || *input.Amount <= 0 {
		return "", paymentRejected("Enter a payment amount greater than zero")
	}
	transferDate, err := parseDate(input.Date)
	if err != nil {
		return "", requestInvalid("A valid date is required.")
	}

	var transferID string
	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "accounts.write"); err != nil {
			return err
		}

		// The serialization point (concurrent transfers AND close-vs-
		// transfer on the same year — the balance check below is
		// TOCTOU-safe once every writer takes this lock first).
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT fy_status, fy_start, fy_end FROM private.lock_financial_year($1)`,
			input.FinancialYearID).Scan(&fyStatus, &fyStart, &fyEnd); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return fyNotFound()
			}
			return mapFyLockError(internal(err))
		}
		if fyStatus == "closed" {
			return paymentRejected("Cannot operate on a closed financial year")
		}
		if fyStatus != "open" {
			return paymentRejected("This financial year has not been opened yet")
		}
		if transferDate.Before(fyStart) || transferDate.After(fyEnd) {
			return paymentRejected(fmt.Sprintf("Date must be within financial year range (%s to %s)",
				fyStart.Format("2006-01-02"), fyEnd.Format("2006-01-02")))
		}

		var accountCount int
		if err := tx.QueryRow(ctx, `
                        SELECT count(*) FROM public.bank_accounts
                         WHERE id IN ($1, $2)`, input.FromBankAccountID, input.ToBankAccountID).
			Scan(&accountCount); err != nil {
			return internal(err)
		}
		if accountCount != 2 {
			return paymentRejected("One or both bank accounts not found")
		}

		// Source-balance sufficiency (this FY's fold), under the lock.
		var sourceBalance float64
		if err := tx.QueryRow(ctx, `
                        SELECT COALESCE(sum(CASE WHEN type = 'credit' THEN amount ELSE -amount END), 0)
                          FROM public.account_transactions
                         WHERE bank_account_id = $1 AND financial_year_id = $2`,
			input.FromBankAccountID, input.FinancialYearID).Scan(&sourceBalance); err != nil {
			return internal(err)
		}
		if sourceBalance < *input.Amount {
			var available string
			if err := tx.QueryRow(ctx,
				`SELECT public.money_text($1)`, sourceBalance).Scan(&available); err != nil {
				return internal(err)
			}
			return paymentRejected(fmt.Sprintf(
				"Insufficient balance. Source account has %s Rs. available.", available))
		}

		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.account_transfers
                               (from_bank_account_id, to_bank_account_id, amount, date, notes, financial_year_id)
                        VALUES ($1, $2, $3, $4, $5, $6)
                        RETURNING id`,
			input.FromBankAccountID, input.ToBankAccountID, *input.Amount, transferDate,
			trimNotes(input.Notes), input.FinancialYearID).Scan(&transferID); err != nil {
			return mapAccountsError(err)
		}

		var groupID string
		if err := tx.QueryRow(ctx, `SELECT gen_random_uuid()`).Scan(&groupID); err != nil {
			return internal(err)
		}
		if _, err := tx.Exec(ctx, `
                        INSERT INTO public.account_transactions
                               (bank_account_id, payment_mode_id, type, amount, date,
                                reference_type, reference_id, financial_year_id, notes, transfer_group_id)
                        VALUES ($1, NULL, 'debit', $2, $3, 'transfer', $4, $5, $6, $7)`,
			input.FromBankAccountID, *input.Amount, transferDate, transferID,
			input.FinancialYearID, trimNotes(input.Notes), groupID); err != nil {
			return mapAccountsError(err)
		}
		_, err := tx.Exec(ctx, `
                        INSERT INTO public.account_transactions
                               (bank_account_id, payment_mode_id, type, amount, date,
                                reference_type, reference_id, financial_year_id, notes, transfer_group_id)
                        VALUES ($1, NULL, 'credit', $2, $3, 'transfer', $4, $5, $6, $7)`,
			input.ToBankAccountID, *input.Amount, transferDate, transferID,
			input.FinancialYearID, trimNotes(input.Notes), groupID)
		return err
	})
	if err != nil {
		return "", err
	}
	return transferID, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// Ledger reads
// ─────────────────────────────────────────────────────────────────────────────

// AccountBalance is one account's authoritative FY balance — the same
// credits-minus-debits fold the transfer sufficiency check applies, computed
// set-based in PostgreSQL (the client renders it; it never folds).
type AccountBalance struct {
	BankAccountID string  `json:"bank_account_id"`
	Balance       float64 `json:"balance"`
}

// AccountBalances is the FY-scoped balances surface with the resolved FY
// context echoed (the client labels what it is showing without any prior
// FY discovery).
type AccountBalances struct {
	Summary []AccountBalance        `json:"summary"`
	FY      financialyear.FYContext `json:"fy"`
}

// ListAccountBalances returns EVERY bank account with the effective
// financial year's balance (0 for accounts with no activity in the year)
// in ONE set-based query. explicitFY is optional user intent (absent →
// the open year; closed-year id → historical context).
func (s *Service) ListAccountBalances(ctx context.Context, explicitFY string) (*AccountBalances, error) {
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `
                SELECT ba.id,
                       COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0)
                  FROM public.bank_accounts ba
                  LEFT JOIN public.account_transactions t
                         ON t.bank_account_id = ba.id AND t.financial_year_id = $1
                 GROUP BY ba.id
                 ORDER BY ba.id`, eff.FinancialYear.ID)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	out := make([]AccountBalance, 0)
	for rows.Next() {
		var b AccountBalance
		if err := rows.Scan(&b.BankAccountID, &b.Balance); err != nil {
			return nil, internal(err)
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, internal(err)
	}
	return &AccountBalances{Summary: out, FY: eff.Context()}, nil
}

// TransactionRow is one full ledger row (the account history surface).
type TransactionRow struct {
	ID              string  `json:"id"`
	BankAccountID   string  `json:"bank_account_id"`
	PaymentModeID   *string `json:"payment_mode_id"`
	Type            string  `json:"type"`
	Amount          float64 `json:"amount"`
	Date            string  `json:"date"`
	ReferenceType   string  `json:"reference_type"`
	ReferenceID     string  `json:"reference_id"`
	FinancialYearID string  `json:"financial_year_id"`
	Notes           *string `json:"notes"`
	TransferGroupID *string `json:"transfer_group_id"`
	CreatedAt       string  `json:"created_at"`
}

// AccountHistoryPage is one bounded, server-paginated page of an
// account's ledger under the effective financial year.
type AccountHistoryPage struct {
	Items []TransactionRow        `json:"items"`
	Page  keyset.PageInfo         `json:"page"`
	FY    financialyear.FYContext `json:"fy"`
}

// AccountHistoryPage returns one account's ledger for the effective
// financial year, newest first. explicitFY is optional user intent.
func (s *Service) AccountHistoryPage(ctx context.Context, bankAccountID, explicitFY string, limit int, cursor string) (*AccountHistoryPage, error) {
	if !uuidPattern.MatchString(bankAccountID) {
		return nil, requestInvalid("A valid bank account is required.")
	}
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	limit = keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 2)
	if !ok {
		return nil, requestInvalid("The account-history cursor is invalid.")
	}
	args := []any{bankAccountID, eff.FinancialYear.ID}
	keysetPred := ""
	if parts != nil {
		if _, err := time.Parse("2006-01-02", parts[0]); err != nil {
			return nil, requestInvalid("The account-history cursor is invalid.")
		}
		args = append(args, parts[0], parts[1])
		keysetPred = ` AND (date, id) < ($3::date, $4::uuid)`
	}
	args = append(args, limit+1)

	rows, err := s.pool.Query(ctx, `
                SELECT id, bank_account_id, payment_mode_id, type, amount, date::text,
                       reference_type, reference_id, financial_year_id, notes,
                       transfer_group_id, created_at
                  FROM public.account_transactions
                 WHERE bank_account_id = $1 AND financial_year_id = $2`+keysetPred+`
                 ORDER BY date DESC, id DESC
                 LIMIT $`+fmt.Sprint(len(args)), args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	out := make([]TransactionRow, 0, limit)
	fetched := 0
	for rows.Next() {
		var t TransactionRow
		var createdAt time.Time
		if err := rows.Scan(&t.ID, &t.BankAccountID, &t.PaymentModeID, &t.Type, &t.Amount,
			&t.Date, &t.ReferenceType, &t.ReferenceID, &t.FinancialYearID,
			&t.Notes, &t.TransferGroupID, &createdAt); err != nil {
			return nil, internal(err)
		}
		t.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		fetched++
		if len(out) < limit {
			out = append(out, t)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, internal(err)
	}
	page := keyset.PageInfo{}
	if fetched > limit && len(out) > 0 {
		last := out[len(out)-1]
		page = keyset.Finalize(fetched, limit, last.Date, last.ID)
	}
	return &AccountHistoryPage{Items: out, Page: page, FY: eff.Context()}, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// Error helpers (accounts)
// ─────────────────────────────────────────────────────────────────────────────

// mapFyLockError translates the lock helper's not-found raise into the
// friendly error.
func mapFyLockError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "P0001" && pgErr.Message == "Financial year not found" {
		return fyNotFound()
	}
	return err
}

func fyNotFound() error {
	return apperrors.New("FINANCIAL_YEAR_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"Financial year not found")
}

func accountNotFound() error {
	return apperrors.New("BANK_ACCOUNT_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This bank account does not exist.")
}

func modeNotFound() error {
	return apperrors.New("PAYMENT_MODE_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This payment mode does not exist.")
}

// mapAccountsError converts the accounts surface's database guards into
// friendly errors: FK violations on referenced modes/accounts and the
// amount > 0 CHECK constraints.
func mapAccountsError(err error) error {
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
			return apperrors.New("PAYMENT_MODE_IN_USE", 409, apperrors.CategoryConflict,
				"This payment mode is used by existing transactions and cannot be deleted.")
		case "23514":
			return paymentRejected("Enter a payment amount greater than zero")
		}
	}
	return internal(err)
}
