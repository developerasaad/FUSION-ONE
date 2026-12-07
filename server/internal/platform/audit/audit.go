// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package audit records the compact append-only trail of genuinely
// sensitive operations (role changes, user disable, administrative
// password resets, financial-year closes, …). It is deliberately small:
// one table, one helper, no querying API of its own.
package audit

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Execer is the database surface audit needs (satisfied by pgx.Tx and
// *pgxpool.Pool). Recording inside the caller's transaction keeps the
// audit entry atomic with the mutation it describes.
type Execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// Record appends one audit event. details may be nil. The actor is the
// transaction-local authenticated user when called inside a
// WithUserTransaction; passing it explicitly keeps standalone use honest.
func Record(db Execer, ctx context.Context, actorUserID, action, targetType, targetID string, details map[string]string) error {
	detailsJSON := []byte("{}")
	if details != nil {
		encoded, err := json.Marshal(details)
		if err != nil {
			return err
		}
		detailsJSON = encoded
	}
	_, err := db.Exec(ctx, `
		INSERT INTO public.audit_events (actor_user_id, action, target_type, target_id, details)
		VALUES (nullif($1, '')::uuid, $2, $3, $4, $5)`,
		actorUserID, action, targetType, targetID, detailsJSON)
	return err
}

// compile-time check that pgx.Tx satisfies Execer.
var _ Execer = pgx.Tx(nil)
