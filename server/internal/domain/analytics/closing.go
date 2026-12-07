// Copyright (c) 2026 developerasaad
// All rights reserved.

// Closing-record readers — the HISTORICAL position of a closed financial
// year (the immutable closing snapshot). Ported from
// features/analytics/closing.ts — now served by the
// financial_year_closing_snapshot() SQL function (R6): the five reads
// ride ONE round trip as a jsonb payload under the ClosingSnapshot JSON
// keys.
package analytics

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
)

// db is the query surface the loaders use (pool or transaction).
type db interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// LoadClosingSnapshot loads the closing snapshot of one financial year
// (nil when the year has no closing record — i.e. it is not closed; the
// RPC returns SQL NULL there, which scans to a nil payload).
func LoadClosingSnapshot(ctx context.Context, q db, fyID string) (*ClosingSnapshot, error) {
	var raw json.RawMessage
	if err := q.QueryRow(ctx, `SELECT public.financial_year_closing_snapshot($1)`, fyID).Scan(&raw); err != nil {
		return nil, err
	}
	if raw == nil {
		return nil, nil
	}
	return decodeClosingSnapshot(raw)
}

// decodeClosingSnapshot decodes one closing-snapshot payload (separated
// so batched surface reads can decode the same RPC result inline).
func decodeClosingSnapshot(raw json.RawMessage) (*ClosingSnapshot, error) {
	var snap ClosingSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return nil, err
	}
	return &snap, nil
}
