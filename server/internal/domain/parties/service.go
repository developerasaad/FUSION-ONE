// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package parties owns the party directory: the shared customer/supplier
// registry (one table, no type column — the sale/purchase context
// distinguishes the role), the ranked search the party combobox uses, and
// the party documents stored as AES-256-GCM-encrypted objects in the
// private R2 bucket.
package parties

import (
	"context"
	"errors"
	"fmt"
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

// Service implements the party directory.
type Service struct {
	pool *database.Pool
	fy   *financialyear.Resolver
}

// NewService creates the party service.
func NewService(pool *database.Pool, fy *financialyear.Resolver) *Service {
	return &Service{pool: pool, fy: fy}
}

// Record is one party row (field names match the database columns — the
// product's party contract).
type Record struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Number    *string   `json:"number"`
	Address   *string   `json:"address"`
	CreatedAt time.Time `json:"created_at"`
}

// PartiesPage is the bounded, server-paginated party directory.
type PartiesPage struct {
	Items []Record        `json:"items"`
	Page  keyset.PageInfo `json:"page"`
}

// ListPage returns one bounded page of the party directory ordered by
// name (search matches the name or the canonical phone number).
func (s *Service) ListPage(ctx context.Context, search string, limit int, cursor string) (*PartiesPage, error) {
	limit = keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 2)
	if !ok {
		return nil, requestInvalid("The parties cursor is invalid.")
	}
	args := []any{}
	sanitized := keyset.SanitizeSearch(search)
	if sanitized != "" {
		args = append(args, "%"+keyset.EscapeLike(sanitized)+"%")
	} else {
		args = append(args, nil)
	}
	keysetPred := ""
	if parts != nil {
		args = append(args, parts[0], parts[1])
		keysetPred = ` AND (name, id) > ($2::text, $3::uuid)`
	}
	args = append(args, limit+1)

	rows, err := s.pool.Query(ctx, `
                SELECT id, name, number, address, created_at
                  FROM public.parties
                 WHERE ($1::text IS NULL OR name ILIKE $1::text OR number ILIKE $1::text)`+
		keysetPred+`
                 ORDER BY name, id
                 LIMIT $`+fmt.Sprint(len(args)), args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	parties := make([]Record, 0, limit)
	fetched := 0
	for rows.Next() {
		var p Record
		if err := rows.Scan(&p.ID, &p.Name, &p.Number, &p.Address, &p.CreatedAt); err != nil {
			return nil, internal(err)
		}
		fetched++
		if len(parties) < limit {
			parties = append(parties, p)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, internal(err)
	}
	page := keyset.PageInfo{}
	if fetched > limit && len(parties) > 0 {
		last := parties[len(parties)-1]
		page = keyset.Finalize(fetched, limit, last.Name, last.ID)
	}
	return &PartiesPage{Items: parties, Page: page}, nil
}

// Get returns ONE party by id (the narrow id→label resolution read —
// replaces client-side whole-directory scans for a single party; §43).
func (s *Service) Get(ctx context.Context, partyID string) (Record, error) {
	if !uuidPattern.MatchString(partyID) {
		return Record{}, notFound()
	}
	var p Record
	err := s.pool.QueryRow(ctx, `
                SELECT id, name, number, address, created_at
                  FROM public.parties
                 WHERE id = $1`, partyID).
		Scan(&p.ID, &p.Name, &p.Number, &p.Address, &p.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Record{}, notFound()
	}
	if err != nil {
		return Record{}, internal(err)
	}
	return p, nil
}

// LedgerRow is one party's projected ledger: the period totals of the
// selected financial year plus the cross-FY outstanding dues.
type LedgerRow struct {
	PartyID        string  `json:"party_id"`
	SalesTotal     float64 `json:"sales_total"`
	SalesDue       float64 `json:"sales_due"`
	PurchasesTotal float64 `json:"purchases_total"`
	PurchasesDue   float64 `json:"purchases_due"`
}

// LedgerPage is the bounded, server-paginated per-party dues ledger with
// the resolved FY context echoed.
type LedgerPage struct {
	Items []LedgerRow             `json:"items"`
	Page  keyset.PageInfo         `json:"page"`
	FY    financialyear.FYContext `json:"fy"`
}

// LedgerPage projects the per-party dues ledger for the effective
// financial year (one aggregate + keyset pagination over parties).
// explicitFY is optional user intent: absent → the open year (the
// product's default ledger meaning); a closed-year id → the explicit
// historical context. Parity semantics with the fold it centralizes:
// sales_total/purchases_total are PERIOD ACTIVITY (active rows of the
// SELECTED year only — SUM FILTER), while sales_due/purchases_due are the
// CURRENT OUTSTANDING position across ALL years (an old unpaid invoice
// stays due — and collectible — in every year view until settled).
func (s *Service) LedgerPage(ctx context.Context, explicitFY string, limit int, cursor string) (*LedgerPage, error) {
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	limit = keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 2)
	if !ok {
		return nil, requestInvalid("The ledger cursor is invalid.")
	}
	args := []any{eff.FinancialYear.ID}
	keysetPred := ""
	if parts != nil {
		args = append(args, parts[0], parts[1])
		keysetPred = ` AND (p.name, p.id) > ($2::text, $3::uuid)`
	}
	args = append(args, limit+1)

	rows, err := s.pool.Query(ctx, `
                SELECT p.id,
                       COALESCE(s.sales_total, 0), COALESCE(s.sales_due, 0),
                       COALESCE(b.purchases_total, 0), COALESCE(b.purchases_due, 0)
                  FROM public.parties p
                  LEFT JOIN (
                    SELECT party_id,
                           SUM(final_total) FILTER (WHERE financial_year_id = $1) AS sales_total,
                           SUM(due) AS sales_due
                      FROM public.sales
                     WHERE status = 'active'
                     GROUP BY party_id
                  ) s ON s.party_id = p.id
                  LEFT JOIN (
                    SELECT party_id,
                           SUM(total) FILTER (WHERE financial_year_id = $1) AS purchases_total,
                           SUM(due) AS purchases_due
                      FROM public.purchases
                     WHERE status = 'active'
                     GROUP BY party_id
                  ) b ON b.party_id = p.id
                 WHERE true`+keysetPred+`
                 ORDER BY p.name, p.id
                 LIMIT $`+fmt.Sprint(len(args)), args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	out := make([]LedgerRow, 0, limit)
	fetched := 0
	for rows.Next() {
		var row LedgerRow
		if err := rows.Scan(&row.PartyID, &row.SalesTotal, &row.SalesDue,
			&row.PurchasesTotal, &row.PurchasesDue); err != nil {
			return nil, internal(err)
		}
		fetched++
		if len(out) < limit {
			out = append(out, row)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, internal(err)
	}
	page := keyset.PageInfo{}
	if fetched > limit && len(out) > 0 {
		// The keyset position is the party's (name, id): resolve the last
		// row's name for the cursor.
		lastID := out[len(out)-1].PartyID
		var lastName string
		if err := s.pool.QueryRow(ctx,
			`SELECT name FROM public.parties WHERE id = $1`, lastID).Scan(&lastName); err != nil {
			return nil, internal(err)
		}
		page = keyset.Finalize(fetched, limit, lastName, lastID)
	}
	return &LedgerPage{Items: out, Page: page, FY: eff.Context()}, nil
}

// SearchRow is one ranked search result (the search_parties RPC contract).
type SearchRow struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
	Rank    int     `json:"rank"`
}

// SearchResult is one page of the ranked directory plus the total match
// count (reported on every row by the RPC; surfaced once here).
type SearchResult struct {
	Rows       []SearchRow `json:"rows"`
	TotalCount int         `json:"total_count"`
}

// Search runs the canonical ranked party search (the search_parties port):
// phone-canonical, space-normalized, tiered relevance — exact phone > name
// exact/prefix > phone-digits substring > search prefix > every-token
// prefix > substring > every-token substring > fuzzy. Empty query = browse
// mode (the plain name-ordered directory).
func (s *Service) Search(ctx context.Context, query string, limit, offset int) (SearchResult, error) {
	if limit < 1 || limit > 200 {
		return SearchResult{}, requestInvalid("limit must be between 1 and 200.")
	}
	if offset < 0 {
		return SearchResult{}, requestInvalid("offset must be 0 or greater.")
	}

	q := searchNorm(query)
	qdigits := digitsOnly(query)
	qcanon := NormalizePhoneIN(query)
	qtokens := searchTokens(query)
	hasTokens := len(qtokens) > 0
	rawTrimmed := strings.TrimSpace(query)

	// Browse mode: the plain name-ordered directory with the exact total.
	if q == "" && qdigits == "" {
		rows, err := s.pool.Query(ctx, `
                        SELECT p.id, p.name, p.number, p.address,
                               (SELECT count(*)::int FROM public.parties)
                          FROM public.parties p
                         ORDER BY p.name, p.id
                         LIMIT $1 OFFSET $2`, limit, offset)
		if err != nil {
			return SearchResult{}, internal(err)
		}
		defer rows.Close()
		result := SearchResult{Rows: make([]SearchRow, 0)}
		for rows.Next() {
			var r SearchRow
			var total int
			if err := rows.Scan(&r.ID, &r.Name, &r.Number, &r.Address, &total); err != nil {
				return SearchResult{}, internal(err)
			}
			result.Rows = append(result.Rows, r)
			result.TotalCount = total
		}
		return result, rows.Err()
	}

	rows, err := s.pool.Query(ctx, `
                WITH cand AS (
                  SELECT p.id, p.name, p.number, p.address, p.name_n, p.search_n,
                         CASE
                           WHEN $3::text IS NOT NULL AND p.number = $3 THEN 1000
                           WHEN p.number = $4 THEN 1000
                           WHEN p.name_n = $1 THEN 900
                           WHEN p.name_n LIKE $1 || '%' THEN 800
                           WHEN length($2) >= 4 AND p.number LIKE '%' || $2 || '%' THEN 750
                           WHEN p.search_n LIKE $1 || '%' THEN 700
                           WHEN $5 AND (
                                  SELECT bool_and(p.tokens_n ~ ('(^| )' || t))
                                    FROM unnest($6::text[]) AS t
                                ) THEN 600
                           WHEN p.search_n LIKE '%' || $1 || '%' THEN 500
                           WHEN $5 AND (
                                  SELECT bool_and(p.search_n LIKE '%' || t || '%')
                                    FROM unnest($6::text[]) AS t
                                ) THEN 400
                           WHEN greatest(similarity(p.name_n, $1), similarity(p.search_n, $1)) >= 0.45 THEN 300
                           WHEN greatest(similarity(p.name_n, $1), similarity(p.search_n, $1)) >= 0.22 THEN 200
                           ELSE 0
                         END AS match_rank
                    FROM public.parties p
                ), ranked AS (
                  SELECT * FROM cand WHERE match_rank > 0
                )
                SELECT r.id, r.name, r.number, r.address, r.match_rank,
                       count(*) OVER ()::int
                  FROM ranked r
                 ORDER BY r.match_rank DESC,
                          greatest(similarity(r.name_n, $1), similarity(r.search_n, $1)) DESC,
                          r.name, r.id
                 LIMIT $7 OFFSET $8`,
		q, qdigits, qcanon, rawTrimmed, hasTokens, qtokens, limit, offset)
	if err != nil {
		return SearchResult{}, internal(err)
	}
	defer rows.Close()

	result := SearchResult{Rows: make([]SearchRow, 0)}
	for rows.Next() {
		var r SearchRow
		if err := rows.Scan(&r.ID, &r.Name, &r.Number, &r.Address, &r.Rank, &result.TotalCount); err != nil {
			return SearchResult{}, internal(err)
		}
		result.Rows = append(result.Rows, r)
	}
	return result, rows.Err()
}

// CreateInput is a new party.
type CreateInput struct {
	Name    string  `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
}

// normalizePartyPhone canonicalizes a party phone strictly: recognized
// Indian-mobile forms become +91XXXXXXXXXX; anything else is a friendly
// validation error (the DB trigger enforces the same rule as the
// race-proof backstop — friendly Go errors mirror it).
func normalizePartyPhone(number *string) (*string, error) {
	if number == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*number)
	if trimmed == "" {
		return nil, nil
	}
	canonical := NormalizePhoneIN(trimmed)
	if canonical == nil {
		return nil, requestInvalid("Invalid phone number \"" + trimmed + "\": expected an Indian mobile number (10 digits, 91-prefixed, or +91-prefixed).")
	}
	return canonical, nil
}

// Create adds one party. Phone is canonicalized strictly; duplicates are
// rejected with the friendly PARTY_PHONE_ALREADY_IN_USE error (the
// partial unique index is the race-proof authority).
func (s *Service) Create(ctx context.Context, actorID string, input CreateInput) (Record, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return Record{}, requestInvalid("Party name is required.")
	}
	number, err := normalizePartyPhone(input.Number)
	if err != nil {
		return Record{}, err
	}
	address := trimToNil(input.Address)

	var record Record
	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "parties.create"); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.parties (name, number, address)
                        VALUES ($1, $2, $3)
                        RETURNING id, name, number, address, created_at`,
			name, number, address).
			Scan(&record.ID, &record.Name, &record.Number, &record.Address, &record.CreatedAt)
	})
	if err != nil {
		return Record{}, mapPartyError(err)
	}
	return record, nil
}

// UpdateInput patches a party. nil fields are unchanged; an empty number
// clears the phone (nullable); an empty address clears the address
// (nullable) — the SAME explicit-clear semantics as the phone, so the
// edit form's blank field can actually remove a stored value (the
// previous behavior silently kept it). name must be non-empty when
// provided.
type UpdateInput struct {
	Name    *string `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
}

// Update applies the patch to one party.
func (s *Service) Update(ctx context.Context, actorID, partyID string, input UpdateInput) (Record, error) {
	if input.Name != nil && strings.TrimSpace(*input.Name) == "" {
		return Record{}, requestInvalid("Party name cannot be empty.")
	}
	var name *string
	if input.Name != nil {
		trimmed := strings.TrimSpace(*input.Name)
		name = &trimmed
	}
	var number *string
	var clearNumber bool
	switch {
	case input.Number == nil:
		// unchanged
	case strings.TrimSpace(*input.Number) == "":
		clearNumber = true // explicit clear → NULL
	default:
		canonical, err := normalizePartyPhone(input.Number)
		if err != nil {
			return Record{}, err
		}
		number = canonical
	}
	var address *string
	var clearAddress bool
	switch {
	case input.Address == nil:
		// unchanged
	case strings.TrimSpace(*input.Address) == "":
		clearAddress = true // explicit clear → NULL (the phone's semantics)
	default:
		trimmed := strings.TrimSpace(*input.Address)
		address = &trimmed
	}

	var record Record
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "parties.update"); err != nil {
			return err
		}
		// Explicit per-field SET branches: "clear to NULL" and "unchanged"
		// must stay distinguishable (a COALESCE patch cannot express a
		// clear).
		sets := make([]string, 0, 3)
		args := []any{partyID}
		if name != nil {
			args = append(args, *name)
			sets = append(sets, fmt.Sprintf("name = $%d", len(args)))
		}
		if clearNumber {
			sets = append(sets, "number = NULL")
		} else if number != nil {
			args = append(args, *number)
			sets = append(sets, fmt.Sprintf("number = $%d", len(args)))
		}
		if clearAddress {
			sets = append(sets, "address = NULL")
		} else if address != nil {
			args = append(args, *address)
			sets = append(sets, fmt.Sprintf("address = $%d", len(args)))
		}
		if len(sets) == 0 {
			// Nothing to change — return the current row (404 when absent).
			err := tx.QueryRow(ctx, `
                                SELECT id, name, number, address, created_at
                                  FROM public.parties WHERE id = $1`, partyID).
				Scan(&record.ID, &record.Name, &record.Number, &record.Address, &record.CreatedAt)
			if err == pgx.ErrNoRows {
				return notFound()
			}
			return err
		}
		tag, err := tx.Exec(ctx,
			"UPDATE public.parties SET "+strings.Join(sets, ", ")+" WHERE id = $1", args...)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return notFound()
		}
		return tx.QueryRow(ctx, `
                        SELECT id, name, number, address, created_at
                          FROM public.parties WHERE id = $1`, partyID).
			Scan(&record.ID, &record.Name, &record.Number, &record.Address, &record.CreatedAt)
	})
	if err != nil {
		return Record{}, mapPartyError(err)
	}
	return record, nil
}

// Exists reports whether the party exists (used by the documents flow).
func (s *Service) Exists(ctx context.Context, partyID string) (bool, error) {
	var exists bool
	if err := s.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM public.parties WHERE id = $1)`, partyID).
		Scan(&exists); err != nil {
		return false, internal(err)
	}
	return exists, nil
}

// ── Normalization helpers (exact ports of the SQL retrieval functions) ─────

var nonAlphanumeric = regexp.MustCompile(`[^a-zA-Z0-9]`)
var nonAlphanumericRun = regexp.MustCompile(`[^a-zA-Z0-9]+`)
var nonDigits = regexp.MustCompile(`[^0-9]`)

// searchNorm mirrors private.search_norm: lowercase + strip every
// non-alphanumeric character (retrieval only; stored values untouched).
func searchNorm(v string) string {
	return strings.ToLower(nonAlphanumeric.ReplaceAllString(v, ""))
}

// searchTokens mirrors private.search_tokens: lowercase + collapse every
// non-alphanumeric run to a single space.
func searchTokens(v string) []string {
	tokenized := strings.TrimSpace(strings.ToLower(nonAlphanumericRun.ReplaceAllString(v, " ")))
	if tokenized == "" {
		return nil
	}
	tokens := strings.Split(tokenized, " ")
	normalized := make([]string, 0, len(tokens))
	for _, token := range tokens {
		if token != "" {
			normalized = append(normalized, token)
		}
	}
	return normalized
}

// digitsOnly strips everything but digits.
func digitsOnly(v string) string {
	return nonDigits.ReplaceAllString(v, "")
}

var phoneDigits = regexp.MustCompile(`^[6-9][0-9]{9}$`)
var phoneDigits91 = regexp.MustCompile(`^91[6-9][0-9]{9}$`)

// NormalizePhoneIN is the parties-side Indian mobile canonicalization —
// the exact port of private.try_normalize_phone_in: digits only; a
// 10-digit mobile number → +91…; a 12-digit 91-prefixed number → +91…;
// anything else → nil (the caller decides reject vs pass-through). The
// store does NOT share this: its soft canonicalization lives in the
// store_phone_canonical DB trigger instead.
func NormalizePhoneIN(v string) *string {
	if v == "" {
		return nil
	}
	digits := digitsOnly(v)
	var canonical string
	switch {
	case phoneDigits.MatchString(digits):
		canonical = "+91" + digits
	case phoneDigits91.MatchString(digits):
		canonical = "+" + digits
	default:
		return nil
	}
	return &canonical
}

// ── Error helpers (the shared domain pattern) ───────────────────────────────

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

func notFound() error {
	return apperrors.New("PARTY_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This party does not exist.")
}

func fyNotFound() error {
	return apperrors.New("FY_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"No financial year exists with that id.")
}

func requestInvalid(message string) error {
	return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation, message)
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// mapPartyError converts the phone triggers' semantic outcomes into
// friendly errors.
func mapPartyError(err error) error {
	if err == nil {
		return nil
	}
	if apperrors.As(err) != nil {
		return err
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23505":
			if strings.Contains(pgErr.Detail, "PARTY_PHONE_ALREADY_IN_USE") ||
				pgErr.ConstraintName == "uq_parties_number" {
				return apperrors.New("PARTY_PHONE_ALREADY_IN_USE", 409, apperrors.CategoryConflict,
					"This phone number is already assigned to another party.")
			}
		case "23514":
			if strings.Contains(pgErr.Message, "Invalid phone number") {
				return requestInvalid(pgErr.Message)
			}
		}
	}
	return internal(err)
}

func trimToNil(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}
