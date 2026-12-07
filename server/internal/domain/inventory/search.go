// Copyright (c) 2026 developerasaad
// All rights reserved.

// Search: the canonical ranked inventory search (the search_inventory
// port, migrations 0012/0022) — deterministic tiered relevance (IMEI
// exact/prefix above brand/model exact/prefix, search prefix,
// every-token prefix, substring, every-token substring, two fuzzy bands),
// space normalization and domain awareness, with optional status scope
// and optional acquisition-FY scope (NULL = the whole current stock).
package inventory

import (
	"context"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// SearchRow is one ranked result row (the RPC's return shape).
type SearchRow struct {
	ID               string    `json:"id"`
	Brand            string    `json:"brand"`
	Model            string    `json:"model"`
	Imei             string    `json:"imei"`
	RamRom           *string   `json:"ram_rom"`
	Color            *string   `json:"color"`
	PurchasePrice    float64   `json:"purchase_price"`
	BaseSellingPrice float64   `json:"base_selling_price"`
	Status           string    `json:"status"`
	CreatedAt        time.Time `json:"created_at"`
	Rank             int       `json:"rank"`
}

// SearchScope carries the search filters. Query is the raw user input;
// FinancialYearID "" = global (the whole current stock); Status follows
// the RPC contract — 'in_stock' by default, ” / 'all' / 'sold' as given;
// ExcludeIDs hides rows (the picker contract).
type SearchScope struct {
	Query           string
	FinancialYearID string
	Status          string
	ExcludeIDs      []string
}

// normalizeStatus applies the RPC's p_status semantics: NULL, ” and
// 'all' mean every status; any other value filters by equality (an
// unrecognized value matches nothing, exactly like the RPC).
func normalizeStatus(status string) any {
	switch status {
	case "", "all":
		return nil
	default:
		return status
	}
}

// Search runs the ranked search. limit must be 1–200 and offset ≥ 0 (the
// RPC's bounds, as friendly request errors).
func (s *Service) Search(ctx context.Context, scope SearchScope, limit, offset int) ([]SearchRow, error) {
	if limit < 1 || limit > 200 {
		return nil, requestInvalid("limit must be between 1 and 200.")
	}
	if offset < 0 {
		return nil, requestInvalid("offset must be 0 or greater.")
	}

	q := searchNorm(scope.Query)
	qdigits := digitsOnly(scope.Query)
	qtokens := searchTokens(scope.Query)
	hasTokens := len(qtokens) > 0

	exclude := make([]string, 0, len(scope.ExcludeIDs))
	for _, id := range scope.ExcludeIDs {
		if id != "" {
			exclude = append(exclude, id)
		}
	}
	if len(exclude) == 0 {
		exclude = []string{}
	}

	// Browse mode (empty query): recent-first, scoped, no ranking —
	// exactly the RPC's early-return branch.
	if q == "" {
		rows, err := s.pool.Query(ctx, `
                        SELECT id, brand, model, imei, ram_rom, color, purchase_price,
                               base_selling_price, status, created_at, 0
                          FROM public.inventory_items i
                         WHERE ($1::uuid IS NULL OR i.financial_year_id = $1::uuid)
                           AND ($2::text IS NULL OR i.status = $2::text)
                           AND NOT (i.id = ANY($3::uuid[]))
                         ORDER BY i.created_at DESC, i.id
                         LIMIT $4 OFFSET $5`,
			uuidOrNull(scope.FinancialYearID), normalizeStatus(scope.Status), exclude, limit, offset)
		if err != nil {
			return nil, internal(err)
		}
		defer rows.Close()
		return collectSearchRows(rows)
	}

	rows, err := s.pool.Query(ctx, `
                WITH cand AS (
                  SELECT i.*,
                         CASE
                           WHEN length($2) = 15 AND i.imei = $2 THEN 1000
                           WHEN length($2) >= 4 AND i.imei LIKE $2 || '%' THEN 950
                           WHEN i.brand_n = $1 OR i.model_n = $1 THEN 900
                           WHEN i.brand_n LIKE $1 || '%' OR i.model_n LIKE $1 || '%' THEN 800
                           WHEN i.search_n LIKE $1 || '%' THEN 700
                           WHEN $6 AND (
                                  SELECT bool_and(i.tokens_n ~ ('(^| )' || t))
                                    FROM unnest($3::text[]) AS t
                                ) THEN 600
                           WHEN i.search_n LIKE '%' || $1 || '%' THEN 500
                           WHEN $6 AND (
                                  SELECT bool_and(i.search_n LIKE '%' || t || '%')
                                    FROM unnest($3::text[]) AS t
                                ) THEN 400
                           WHEN greatest(similarity(i.brand_n, $1), similarity(i.model_n, $1),
                                          similarity(i.search_n, $1)) >= 0.45 THEN 300
                           WHEN greatest(similarity(i.brand_n, $1), similarity(i.model_n, $1),
                                          similarity(i.search_n, $1)) >= 0.22 THEN 200
                           ELSE 0
                         END AS match_rank
                    FROM public.inventory_items i
                   WHERE ($4::uuid IS NULL OR i.financial_year_id = $4::uuid)
                     AND ($5::text IS NULL OR i.status = $5::text)
                     AND NOT (i.id = ANY($7::uuid[]))
                )
                SELECT c.id, c.brand, c.model, c.imei, c.ram_rom, c.color,
                       c.purchase_price, c.base_selling_price, c.status, c.created_at, c.match_rank
                  FROM cand c
                 WHERE c.match_rank > 0
                 ORDER BY c.match_rank DESC,
                          greatest(similarity(c.brand_n, $1), similarity(c.model_n, $1),
                                   similarity(c.search_n, $1)) DESC,
                          c.brand, c.model, c.imei
                 LIMIT $8 OFFSET $9`,
		q, qdigits, qtokens, uuidOrNull(scope.FinancialYearID), normalizeStatus(scope.Status),
		hasTokens, exclude, limit, offset)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	return collectSearchRows(rows)
}

func collectSearchRows(rows pgx.Rows) ([]SearchRow, error) {
	result := make([]SearchRow, 0)
	for rows.Next() {
		var r SearchRow
		if err := rows.Scan(&r.ID, &r.Brand, &r.Model, &r.Imei, &r.RamRom, &r.Color,
			&r.PurchasePrice, &r.BaseSellingPrice, &r.Status, &r.CreatedAt, &r.Rank); err != nil {
			return nil, internal(err)
		}
		result = append(result, r)
	}
	return result, rows.Err()
}

// ── Query normalization (the retrieval-only ports, shared with parties) ─────

// searchNorm mirrors private.search_norm: lowercase + strip every
// non-alphanumeric character (retrieval only; stored values untouched).
func searchNorm(v string) string {
	return strings.ToLower(nonAlphanumeric.ReplaceAllString(v, ""))
}

// searchTokens mirrors private.search_tokens: lowercase + collapse every
// non-alphanumeric run to a single space; empty tokens dropped.
func searchTokens(v string) []string {
	tokenized := strings.TrimSpace(strings.ToLower(nonAlphanumericRun.ReplaceAllString(v, " ")))
	if tokenized == "" {
		return nil
	}
	raw := strings.Split(tokenized, " ")
	tokens := make([]string, 0, len(raw))
	for _, token := range raw {
		if token != "" {
			tokens = append(tokens, token)
		}
	}
	return tokens
}

// digitsOnly strips everything but digits (the IMEI query form).
func digitsOnly(v string) string {
	return nonDigits.ReplaceAllString(v, "")
}
