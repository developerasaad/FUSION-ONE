// Copyright (c) 2026 developerasaad
// All rights reserved.

// The Go-side maintenance helpers for EVENT-type alerts — the conditions
// that are opened or resolved by explicit operations rather than derived
// from a business row's current state (those use the private.maintain_*
// SQL helpers called by the owning domain services inside their own
// transactions).
//
// Every helper accepts the caller's transaction (pgx.Tx) or the pool, so
// the alert write commits atomically with the operation that caused it —
// except where the causing operation itself FAILED (the FY close blocker
// path: the business transaction rolled back, so the alert is written in
// its own transaction immediately after, recording the actual failed
// attempt).
package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"fusionone.com/server/internal/integrations/email"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// DB is the database surface the maintenance helpers need (satisfied by
// pgx.Tx and *pgxpool.Pool — like the audit package's Execer).
type DB interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// nowRFC3339 is the current instant in the canonical transport form.
func nowRFC3339() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

// openAlertParams is one alert occurrence to open or update in place.
type openAlertParams struct {
	ConditionKey      string
	Domain            Domain
	AlertType         string
	GroupKey          string
	SourceType        string
	SourceID          string
	FinancialYearID   string
	Severity          Severity
	EscalateAt        string // RFC3339 or ""
	EscalatedSeverity string
	VisibleAt         string // RFC3339
	Amount            *float64
	Context           map[string]any
	ActionType        string
	ActionID          string
}

// upsertOpen opens (or updates in place) one alert occurrence through
// the canonical private.upsert_open_alert helper.
func upsertOpen(ctx context.Context, db DB, p openAlertParams) error {
	var escalateAt, escalatedSev, fyID, sourceID, actionID, amount any
	if p.EscalateAt != "" {
		escalateAt = p.EscalateAt
	}
	if p.EscalatedSeverity != "" {
		escalatedSev = p.EscalatedSeverity
	}
	if p.FinancialYearID != "" {
		fyID = p.FinancialYearID
	}
	if p.SourceID != "" {
		sourceID = p.SourceID
	}
	if p.ActionID != "" {
		actionID = p.ActionID
	}
	if p.Amount != nil {
		amount = *p.Amount
	}
	ctxJSON, err := json.Marshal(p.Context)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `SELECT private.upsert_open_alert(
                $1,$2,$3,$4,$5,$6,$7::uuid,$8,$9::timestamptz,$10,$11::timestamptz,$12,$13::jsonb,$14,$15,1)`,
		p.ConditionKey, string(p.Domain), p.AlertType, p.GroupKey,
		p.SourceType, sourceID, fyID, string(p.Severity),
		escalateAt, escalatedSev, p.VisibleAt, amount, ctxJSON,
		p.ActionType, actionID)
	return err
}

// resolve resolves the open occurrence of a condition.
func resolve(ctx context.Context, db DB, conditionKey, reason string) error {
	_, err := db.Exec(ctx, `SELECT private.resolve_alert($1, $2)`, conditionKey, reason)
	return err
}

// ── Integration incidents (System/Integrations domain) ──────────────────────

// OpenIntegrationIncident records a worker-wide provider failure (the
// executor's 'release' path: provider authentication / account
// configuration / runtime invariant — the strongest non-fabricated
// outage signal) and enqueues the administrator email for the new
// occurrence. Idempotent while open (the same incident updates in
// place), and the email dedupe key is per-occurrence.
func OpenIntegrationIncident(ctx context.Context, db DB, integration, category, code, message string) error {
	if err := upsertOpen(ctx, db, openAlertParams{
		ConditionKey: "integration_outage:" + integration,
		Domain:       DomainIntegrations,
		AlertType:    "integration_outage",
		GroupKey:     "integration-incidents",
		SourceType:   "integration",
		SourceID:     integration,
		Severity:     SeverityCritical,
		VisibleAt:    nowRFC3339(),
		Context: map[string]any{
			"integration": integration,
			"reason":      fmt.Sprintf("%s:%s — %s", category, code, message),
			"category":    category,
			"code":        code,
		},
		ActionType: "messages_page",
	}); err != nil {
		return err
	}
	var alertID string
	if err := db.QueryRow(ctx,
		`SELECT id FROM public.alerts WHERE condition_key = $1 AND status = 'open'`,
		"integration_outage:"+integration).Scan(&alertID); err != nil {
		return err
	}
	return enqueueEmail(ctx, db, "alert:"+alertID, alertID, email.TemplateSystemAlert,
		map[string]any{
			"TITLE": "FUSION ONE alert: " + integration + " message delivery interrupted",
			"MESSAGE": fmt.Sprintf("Outbound %s message delivery is paused after a provider-wide failure: "+
				"%s:%s — %s. Customer message jobs remain pending (none are lost); "+
				"no messages are being sent until the integration recovers. "+
				"Open FUSION ONE and go to Messages to review.",
				integration, category, code, message),
		})
}

// ResolveIntegrationIncident ends the outage (a successful integration
// health sync) and enqueues the recovery email.
func ResolveIntegrationIncident(ctx context.Context, db DB, integration, reason string) error {
	var alertID string
	var occurrence int
	err := db.QueryRow(ctx,
		`SELECT id, occurrence FROM public.alerts WHERE condition_key = $1 AND status = 'open'`,
		"integration_outage:"+integration).Scan(&alertID, &occurrence)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil // nothing open — nothing to do
		}
		return err
	}
	if err := resolve(ctx, db, "integration_outage:"+integration, reason); err != nil {
		return err
	}
	return enqueueEmail(ctx, db,
		fmt.Sprintf("recovery:integration_outage:%s:%d", integration, occurrence), alertID,
		email.TemplateSystemAlert,
		map[string]any{
			"TITLE": "FUSION ONE: " + integration + " message delivery recovered",
			"MESSAGE": fmt.Sprintf("Outbound %s message delivery has recovered (reason: %s). "+
				"Pending customer messages resume automatically; review Messages for anything that still needs attention.",
				integration, reason),
		})
}

// ── Users/Security: repeated failed sign-ins ─────────────────────────────────

// authFailuresThreshold is the failed-verify count (within the 30-minute
// window) past which the activity becomes a security incident alert.
const authFailuresThreshold = 10

// RecordAuthFailure is called after every failed MFA verification: it
// counts the identity's recent failures (auth.mfa_failed + auth.login_blocked
// audit events) and opens/updates the incident alert once the threshold
// is crossed. Never resolves here — only a successful sign-in does. The
// email is resolved from the user row (the caller only knows the id).
func RecordAuthFailure(ctx context.Context, db DB, userID string) error {
	var failures int
	var email string
	if err := db.QueryRow(ctx, `
                SELECT (SELECT count(*)::int
                          FROM public.audit_events
                         WHERE actor_user_id = $1::uuid
                           AND action IN ('auth.mfa_failed','auth.login_blocked')
                           AND created_at > now() - interval '30 minutes'),
                       coalesce((SELECT u.email FROM public.users u WHERE u.id = $1::uuid), '(unknown)')`,
		userID).Scan(&failures, &email); err != nil {
		return err
	}
	if failures < authFailuresThreshold {
		return nil
	}
	return upsertOpen(ctx, db, openAlertParams{
		ConditionKey: "auth_failures:" + userID,
		Domain:       DomainUsers,
		AlertType:    "auth_failures",
		GroupKey:     "security-incidents",
		SourceType:   "user",
		SourceID:     userID,
		Severity:     SeverityCritical,
		VisibleAt:    nowRFC3339(),
		Context: map[string]any{
			"identity":  email,
			"email":     email,
			"failures":  failures,
			"window":    "30 minutes",
			"threshold": authFailuresThreshold,
		},
		ActionType: "users_page",
	})
}

// ResolveAuthFailures ends the suspicious-activity condition (a
// successful sign-in for the identity).
func ResolveAuthFailures(ctx context.Context, db DB, userID string) error {
	return resolve(ctx, db, "auth_failures:"+userID, "sign_in_succeeded")
}

// ── Users/Security: owner-grant oversight email ──────────────────────────────

// EnqueueOwnerGrantEmail records the administrator email for the OPEN
// owner_role_granted occurrence (the maintain_user_alerts helper has just
// opened or updated it in the same transaction). Per-occurrence dedupe:
// a reopen is a new alert row with a new id, so a fresh email is honest.
func EnqueueOwnerGrantEmail(ctx context.Context, db DB, userID string) error {
	var alertID, ownerEmail string
	err := db.QueryRow(ctx, `
                SELECT a.id, coalesce(a.context->>'email', '(unknown)')
                  FROM public.alerts a
                 WHERE a.condition_key = $1 AND a.status = 'open'`,
		"owner_role_granted:"+userID).Scan(&alertID, &ownerEmail)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil // nothing open (role not owner) — nothing to send
		}
		return err
	}
	return enqueueEmail(ctx, db, "alert:"+alertID, alertID, email.TemplateSecurityAlert,
		map[string]any{
			"TITLE": "FUSION ONE security alert: owner access granted",
			"MESSAGE": fmt.Sprintf("The account %s was granted OWNER access to FUSION ONE. "+
				"Owners have full control of the store, finances and user accounts. "+
				"Review this change if it was not intended (Profile, then Team & access).",
				ownerEmail),
		})
}

// ── Financial years: closing blockers (Payments/Accounts + FY coverage) ──────

// FYClosingBlocked records that a close attempt was blocked by validation
// findings — the authoritative payment/ledger/reconciliation exceptions
// (SALE_PAID_MISMATCH, PURCHASE_PAID_MISMATCH, PAYMENT_LEDGER_* etc.).
// Called AFTER the failed close transaction (which rolled back), so it
// runs in its own transaction — recording the actual failed attempt.
// No email: financial-year alerts are in-app attention only.
func FYClosingBlocked(ctx context.Context, db DB, fyID, startDate, endDate string, blocking int, codes []string) error {
	return upsertOpen(ctx, db, openAlertParams{
		ConditionKey:    "fy_closing_blocked:" + fyID,
		Domain:          DomainFinancialYear,
		AlertType:       "fy_closing_blocked",
		GroupKey:        "fy-closing-blocked",
		SourceType:      "financial_year",
		SourceID:        fyID,
		FinancialYearID: fyID,
		Severity:        SeverityCritical,
		VisibleAt:       nowRFC3339(),
		Context: map[string]any{
			"start_date":     startDate,
			"end_date":       endDate,
			"blocking_count": blocking,
			"codes":          codes,
		},
		ActionType: "financial_year_page",
	})
}

// ── Email enqueue (the Go-side wrapper over the SQL outbox insert) ──────────

// enqueueEmail records one deduplicated administrator email through
// private.enqueue_alert_email (the recipient policy, the dedupe, the
// stable delivery identity and the unattempted-row refresh live there).
// The payload is the canonical template intent (alias + typed variables —
// dynamic incident facts only; Resend owns the presentation).
func enqueueEmail(ctx context.Context, db DB, dedupeKey, alertID, templateAlias string, variables map[string]any) error {
	var alertArg any
	if alertID != "" {
		alertArg = alertID
	}
	vars, err := json.Marshal(variables)
	if err != nil {
		// A non-serializable variable set is an application defect —
		// logged loudly, never fatal to the causing transaction.
		slog.Error("alert email enqueue failed (variable serialization)",
			"dedupeKey", dedupeKey, "template", templateAlias, "cause", err.Error())
		return nil
	}
	_, err = db.Exec(ctx, `SELECT private.enqueue_alert_email($1, $2::uuid, $3, $4::jsonb, now())`,
		dedupeKey, alertArg, templateAlias, string(vars))
	if err != nil {
		// Email enqueue failure must not fail the causing operation's
		// transaction after the alert itself succeeded: record and move
		// on (the due-work sweep re-enqueues user-setup emails; the
		// operator reconciliation covers the rest).
		slog.Error("alert email enqueue failed",
			"dedupeKey", dedupeKey, "template", templateAlias, "cause", err.Error())
	}
	return nil
}
