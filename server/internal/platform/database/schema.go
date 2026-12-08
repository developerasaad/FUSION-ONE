// Copyright (c) 2026 developerasaad
// All rights reserved.

package database

import (
	"context"
	"sort"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// RequiredSchemaVersion is the minimum schema_migrations version this
// server build is compatible with. 0067 created the canonical Alerts
// persistence (public.alerts + the private.* lifecycle helpers the
// domain services call inside their transactions) and 0068 established
// the baseline alert occurrences through those same helpers — the server
// build requires both. 0069 retired the obsolete Notices runtime objects.
// 0072 evolved the durable alert email outbox to the canonical
// Resend template intent (claim fencing, exhaustion-aware retry,
// idempotency window discipline) and added the authentication delivery
// reservation states. 0073 enacted the email-only authentication model
// (phone numbers become ordinary profile text; transaction-scoped
// email-ownership proofs; session binding; one live transaction per
// purpose). 0074 finalized the link-free template contracts with the
// immutable first-attempt idempotency anchor and the truthful
// accepted/failed/pending/quarantined outcome semantics — this build's
// email architecture requires that schema exactly.
const RequiredSchemaVersion = "0074_link_free_alert_outbox.sql"

// VerifySchema performs the READ-ONLY startup schema compatibility check
// against public.schema_migrations. It never creates, repairs, or migrates
// anything. When the applied schema is older than required, it returns a
// DATABASE_SCHEMA_OUTDATED error carrying safe diagnostic details.
func (p *Pool) VerifySchema(ctx context.Context) error {
	rows, err := p.Query(ctx, "SELECT version FROM public.schema_migrations")
	if err != nil {
		return apperrors.DatabaseSchemaOutdated().
			WithCause(err).
			WithDetail("reason", "schema_migrations could not be read")
	}
	defer rows.Close()

	applied := make([]string, 0, 64)
	for rows.Next() {
		var version string
		if err := rows.Scan(&version); err != nil {
			return apperrors.DatabaseSchemaOutdated().
				WithCause(err).
				WithDetail("reason", "schema_migrations could not be read")
		}
		applied = append(applied, version)
	}
	if err := rows.Err(); err != nil {
		return apperrors.DatabaseSchemaOutdated().
			WithCause(err).
			WithDetail("reason", "schema_migrations could not be read")
	}

	if len(applied) == 0 {
		return apperrors.DatabaseSchemaOutdated().
			WithDetail("reason", "no migrations are applied to this database").
			WithDetail("required", RequiredSchemaVersion).
			WithOperatorAction("Apply the database migrations with database/tools/apply.ts, then restart the server.")
	}

	sort.Strings(applied)
	latest := applied[len(applied)-1]
	if latest < RequiredSchemaVersion {
		return apperrors.DatabaseSchemaOutdated().
			WithDetail("reason", "the database schema is older than this server requires").
			WithDetail("applied", latest).
			WithDetail("required", RequiredSchemaVersion).
			WithOperatorAction("Apply the pending database migrations with database/tools/apply.ts, then restart the server.")
	}
	return nil
}
