// Copyright (c) 2026 developerasaad
// All rights reserved.

// The alerts read service — the ONE read model behind /api/alerts: the
// shell badge summary, the grouped dropdown overview, cursor-paginated
// group items, individual detail, and the user-state actions. All
// filtering, grouping, counting, severity computation and pagination
// happen in SQL over the persisted alerts; every query runs inside a
// user transaction so PostgreSQL RLS sees app.user_id (the sensitive
// Users/Security + System/Integrations domains are owner-only there,
// and the Go layer enforces the same gate — an unauthorized user gets
// the same NOT_FOUND as for a nonexistent alert, leaking nothing).
package alerts

import (
	"context"
	"encoding/base64"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// Service implements the alerts read model.
type Service struct {
	pool  *database.Pool
	clock clock.Clock
}

// NewService creates the alerts read service.
func NewService(pool *database.Pool, c clock.Clock) *Service {
	return &Service{pool: pool, clock: c}
}

// ── Response shapes ──────────────────────────────────────────────────────────

// SummaryResponse is the shell badge payload: active actionable
// attention. Counting does NOT decrease when a critical incident is
// merely marked read (read state is separate); dismissed alerts (a
// user-specific presentation preference) drop out of that user's count.
type SummaryResponse struct {
	Count           int     `json:"count"`
	UnreadCount     int     `json:"unreadCount"`
	HighestSeverity *string `json:"highestSeverity"`
}

// GroupsResponse is the grouped dropdown overview.
type GroupsResponse struct {
	Groups []Group `json:"groups"`
}

// ItemsResponse is one cursor-paginated page of a group's items.
type ItemsResponse struct {
	Items      []Alert `json:"items"`
	NextCursor *string `json:"nextCursor"`
}

// The page-size bounds for group items (the established feed canon).
const (
	itemsDefaultLimit = 20
	itemsMinLimit     = 1
	itemsMaxLimit     = 50
)

// The eligible-alert predicate shared by every read: open, visible,
// not dismissed by the requesting user (RLS additionally hides
// sensitive domains from non-owners — evaluated in PostgreSQL).
const eligibleAlerts = `a.status = 'open'
     AND a.visible_at <= now()
     AND us.dismissed_at IS NULL`

// The effective-severity rank expression (the read-time escalation).
const effRank = `private.alert_severity_rank(
     private.effective_alert_severity(a.severity, a.escalate_at, a.escalated_severity))`

// ── Summary (the shell badge) ────────────────────────────────────────────────

// Summary derives the badge payload with ONE aggregate over the
// persisted alerts (never the business-source tables).
func (s *Service) Summary(ctx context.Context, userID string) (*SummaryResponse, error) {
	var out SummaryResponse
	var highestRank *int
	// One batched round trip (BEGIN + set_config + read + COMMIT): the
	// same user-scoped semantics as the write path's WithUserTransaction,
	// without its three extra network round trips.
	err := s.pool.WithUserRead(ctx, userID, `
                        SELECT count(*)::int,
                               count(*) FILTER (WHERE us.read_at IS NULL)::int,
                               min(`+effRank+`)::int
                          FROM public.alerts a
                          LEFT JOIN public.alert_user_states us
                                 ON us.alert_id = a.id AND us.user_id = $1
                         WHERE `+eligibleAlerts,
		[]any{userID}, func(rows pgx.Rows) error {
			if !rows.Next() {
				return pgx.ErrNoRows
			}
			return rows.Scan(&out.Count, &out.UnreadCount, &highestRank)
		})
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	if highestRank != nil {
		h := rankSeverity(*highestRank)
		out.HighestSeverity = &h
	}
	return &out, nil
}

// ── Groups (the dropdown overview) ───────────────────────────────────────────

// Groups renders the grouped overview: count, unread count, highest
// effective severity, exact numeric amount total, oldest opening and
// the group-level action — all computed in SQL.
func (s *Service) Groups(ctx context.Context, userID string) (*GroupsResponse, error) {
	type groupRow struct {
		Key          string
		Count        int
		Unread       int
		HighestRank  int
		TotalAmount  *string
		OldestOpened *time.Time
		ActionType   *string
	}
	var rows []groupRow
	err := s.pool.WithUserRead(ctx, userID, `
                        SELECT a.group_key,
                               count(*)::int,
                               count(*) FILTER (WHERE us.read_at IS NULL)::int,
                               min(`+effRank+`)::int,
                               sum(a.amount)::text,
                               min(a.opened_at),
                               max(a.action_type)
                          FROM public.alerts a
                          LEFT JOIN public.alert_user_states us
                                 ON us.alert_id = a.id AND us.user_id = $1
                         WHERE `+eligibleAlerts+`
                         GROUP BY a.group_key
                         ORDER BY min(`+effRank+`) ASC, count(*) DESC, a.group_key ASC`,
		[]any{userID}, func(rs pgx.Rows) error {
			for rs.Next() {
				var r groupRow
				if err := rs.Scan(&r.Key, &r.Count, &r.Unread, &r.HighestRank,
					&r.TotalAmount, &r.OldestOpened, &r.ActionType); err != nil {
					return err
				}
				rows = append(rows, r)
			}
			return rs.Err()
		})
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}

	out := &GroupsResponse{Groups: []Group{}}
	for _, r := range rows {
		g := Group{
			Key:             r.Key,
			Title:           GroupTitle(r.Key),
			Count:           r.Count,
			UnreadCount:     r.Unread,
			HighestSeverity: Severity(rankSeverity(r.HighestRank)),
			ActionType:      groupAction(r.Key),
		}
		if r.TotalAmount != nil {
			formatted := formatAmountText(*r.TotalAmount)
			g.TotalAmount = &formatted
			g.Currency = "INR"
		}
		if r.OldestOpened != nil {
			t := r.OldestOpened.UTC().Format(time.RFC3339)
			g.OldestOpenedAt = t
		}
		if g.ActionType == "" && r.ActionType != nil {
			g.ActionType = *r.ActionType
		}
		out.Groups = append(out.Groups, g)
	}
	return out, nil
}

// ── Group items (cursor-paginated) ───────────────────────────────────────────

// GroupItems returns one keyset-paginated page of a group's individual
// alerts, ordered by effective severity (critical first), then newest
// first. Sensitive groups are owner-only: a non-owner receives the
// same NOT_FOUND as for an unknown group (no existence inference).
func (s *Service) GroupItems(ctx context.Context, userID, groupKey, cursor string, limit int, isOwner bool) (*ItemsResponse, error) {
	if !groupExists(groupKey) {
		return nil, alertNotFound()
	}
	if groupSensitive(groupKey) && !isOwner {
		return nil, alertNotFound()
	}
	if limit < itemsMinLimit {
		limit = itemsDefaultLimit
	}
	if limit > itemsMaxLimit {
		limit = itemsMaxLimit
	}

	cRank, cOpened, cID, ok := decodeItemsCursor(cursor)
	if !ok {
		return nil, apperrors.RequestInvalid().WithMessage("The alerts cursor is invalid.")
	}

	// The keyset predicate (mixed-direction order: rank ASC, then
	// opened/id DESC) — strictly after the cursor row.
	keyset := ""
	args := []any{userID, groupKey, limit + 1}
	if cRank >= 0 {
		args = append(args, cRank, cOpened, cID)
		keyset = fmt.Sprintf(` AND ( %[1]s > $4
                             OR (%[1]s = $4 AND (a.opened_at < $5::timestamptz
                                  OR (a.opened_at = $5::timestamptz AND a.id < $6::uuid))) )`, effRank)
	}

	today := todayISO(s.clock)
	var page []alertRow
	err := s.pool.WithUserRead(ctx, userID, `
                        SELECT a.id, a.alert_type, a.domain, a.group_key, a.source_type, a.source_id,
                               a.financial_year_id, a.severity,
                               private.effective_alert_severity(a.severity, a.escalate_at, a.escalated_severity),
                               a.amount::float8, a.context, a.action_type, a.action_id,
                               a.opened_at, a.occurrence,
                               us.read_at::text, us.acknowledged_at::text, us.dismissed_at::text
                          FROM public.alerts a
                          LEFT JOIN public.alert_user_states us
                                 ON us.alert_id = a.id AND us.user_id = $1
                         WHERE a.group_key = $2 AND `+eligibleAlerts+keyset+`
                         ORDER BY `+effRank+` ASC, a.opened_at DESC, a.id DESC
                         LIMIT $3`, args, func(rs pgx.Rows) error {
		for rs.Next() {
			var r alertRow
			if err := rs.Scan(&r.ID, &r.Type, &r.Domain, &r.GroupKey, &r.SourceType, &r.SourceID,
				&r.FinancialYearID, &r.Severity, &r.Effective, &r.Amount, &r.Context,
				&r.ActionType, &r.ActionID, &r.OpenedAt, &r.Occurrence,
				&r.ReadAt, &r.AcknowledgedAt, &r.DismissedAt); err != nil {
				return err
			}
			page = append(page, r)
		}
		return rs.Err()
	})
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}

	out := &ItemsResponse{Items: []Alert{}}
	if len(page) > limit {
		page = page[:limit]
		last := page[len(page)-1]
		next := encodeItemsCursor(last.Effective, last.OpenedAt.UTC().Format(time.RFC3339Nano), last.ID)
		out.NextCursor = &next
	}
	for i := range page {
		out.Items = append(out.Items, page[i].toAlert(today))
	}
	return out, nil
}

// ── Individual detail ────────────────────────────────────────────────────────

// Get returns one alert by id (RLS-gated; not-yet-visible and
// unauthorized both surface as the same NOT_FOUND).
func (s *Service) Get(ctx context.Context, userID, alertID string, isOwner bool) (*Alert, error) {
	var row alertRow
	err := s.pool.WithUserRead(ctx, userID, `
                        SELECT a.id, a.alert_type, a.domain, a.group_key, a.source_type, a.source_id,
                               a.financial_year_id, a.severity,
                               private.effective_alert_severity(a.severity, a.escalate_at, a.escalated_severity),
                               a.amount::float8, a.context, a.action_type, a.action_id,
                               a.opened_at, a.occurrence,
                               us.read_at::text, us.acknowledged_at::text, us.dismissed_at::text
                          FROM public.alerts a
                          LEFT JOIN public.alert_user_states us
                                 ON us.alert_id = a.id AND us.user_id = $1
                         WHERE a.id = $2::uuid AND a.visible_at <= now()`,
		[]any{userID, alertID}, func(rows pgx.Rows) error {
			if !rows.Next() {
				return pgx.ErrNoRows
			}
			return rows.Scan(
				&row.ID, &row.Type, &row.Domain, &row.GroupKey, &row.SourceType, &row.SourceID,
				&row.FinancialYearID, &row.Severity, &row.Effective, &row.Amount, &row.Context,
				&row.ActionType, &row.ActionID, &row.OpenedAt, &row.Occurrence,
				&row.ReadAt, &row.AcknowledgedAt, &row.DismissedAt)
		})
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, alertNotFound()
		}
		return nil, apperrors.InternalError().WithCause(err)
	}
	a := row.toAlert(todayISO(s.clock))
	return &a, nil
}

// ── User-state actions ───────────────────────────────────────────────────────

// MarkRead records that the user viewed one alert.
func (s *Service) MarkRead(ctx context.Context, userID, alertID string) error {
	return s.userStateWrite(ctx, userID, `
                INSERT INTO public.alert_user_states (alert_id, user_id, read_at)
                SELECT a.id, $1, now()
                  FROM public.alerts a
                 WHERE a.id = $2::uuid AND a.visible_at <= now()
                ON CONFLICT (alert_id, user_id)
                DO UPDATE SET read_at = COALESCE(public.alert_user_states.read_at, EXCLUDED.read_at),
                              updated_at = now()`, []any{userID, alertID}, "alert_not_found")
}

// MarkGroupRead marks every currently-eligible alert of a group read
// for the user — server-side, without sending ids from the client.
// Alerts that arrive afterwards remain unread (new rows have no state).
func (s *Service) MarkGroupRead(ctx context.Context, userID, groupKey string, isOwner bool) error {
	if !groupExists(groupKey) || (groupSensitive(groupKey) && !isOwner) {
		return alertNotFound()
	}
	return s.userStateWrite(ctx, userID, `
                INSERT INTO public.alert_user_states (alert_id, user_id, read_at)
                SELECT a.id, $1, now()
                  FROM public.alerts a
                 WHERE a.group_key = $2 AND a.status = 'open' AND a.visible_at <= now()
                ON CONFLICT (alert_id, user_id)
                DO UPDATE SET read_at = COALESCE(public.alert_user_states.read_at, EXCLUDED.read_at),
                              updated_at = now()`, []any{userID, groupKey}, "group_not_found")
}

// Acknowledge records the user's explicit recognition of an incident.
func (s *Service) Acknowledge(ctx context.Context, userID, alertID string) error {
	return s.userStateWrite(ctx, userID, `
                INSERT INTO public.alert_user_states (alert_id, user_id, acknowledged_at)
                SELECT a.id, $1, now()
                  FROM public.alerts a
                 WHERE a.id = $2::uuid AND a.visible_at <= now()
                ON CONFLICT (alert_id, user_id)
                DO UPDATE SET acknowledged_at = COALESCE(public.alert_user_states.acknowledged_at, EXCLUDED.acknowledged_at),
                              updated_at = now()`, []any{userID, alertID}, "alert_not_found")
}

// Dismiss hides an alert for the requesting user only (never business
// resolution). Dismissal is NOT PERMITTED for unresolved critical
// security/integration incidents — they must remain discoverable.
func (s *Service) Dismiss(ctx context.Context, userID, alertID string, isOwner bool) error {
	var domain, effSeverity, status string
	err := s.pool.WithUserTransaction(ctx, userID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
                        SELECT a.domain, a.status,
                               private.effective_alert_severity(a.severity, a.escalate_at, a.escalated_severity)
                          FROM public.alerts a
                         WHERE a.id = $1::uuid AND a.visible_at <= now()`,
			alertID).Scan(&domain, &status, &effSeverity)
	})
	if err != nil {
		if err == pgx.ErrNoRows {
			return alertNotFound()
		}
		return apperrors.InternalError().WithCause(err)
	}
	if sensitiveDomain(Domain(domain)) && !isOwner {
		return alertNotFound()
	}
	if status == "open" && effSeverity == string(SeverityCritical) && sensitiveDomain(Domain(domain)) {
		return apperrors.New("ALERT_DISMISSAL_NOT_ALLOWED", 403, apperrors.CategoryAuthorization,
			"Critical security and integration incidents cannot be dismissed while unresolved.")
	}
	return s.userStateWrite(ctx, userID, `
                INSERT INTO public.alert_user_states (alert_id, user_id, dismissed_at)
                SELECT a.id, $1, now()
                  FROM public.alerts a
                 WHERE a.id = $2::uuid AND a.visible_at <= now()
                ON CONFLICT (alert_id, user_id)
                DO UPDATE SET dismissed_at = now(), updated_at = now()`, []any{userID, alertID}, "alert_not_found")
}

// userStateWrite runs one user-state statement transactionally; when no
// eligible row matched (nonexistent/unauthorized/invisible), the caller
// receives NOT_FOUND through the notFoundCode hook.
func (s *Service) userStateWrite(ctx context.Context, userID, stmt string, args []any, notFoundCode string) error {
	var affected int
	err := s.pool.WithUserTransaction(ctx, userID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, stmt, args...)
		if err != nil {
			return err
		}
		affected = int(tag.RowsAffected())
		return nil
	})
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	if affected == 0 {
		return alertNotFound()
	}
	return nil
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// groupSensitive reports whether a group belongs to the owner-only
// domains (users/security + integrations).
func groupSensitive(key string) bool {
	switch key {
	case "user-setup-pending", "security-incidents", "integration-incidents":
		return true
	}
	return false
}

// rankSeverity maps a severity rank back to its name.
func rankSeverity(rank int) string {
	switch rank {
	case 0:
		return string(SeverityCritical)
	case 1:
		return string(SeverityWarning)
	case 2:
		return string(SeverityInfo)
	default:
		return string(SeverityInfo)
	}
}

// alertNotFound is the uniform NOT_FOUND (nonexistent, unauthorized and
// not-yet-visible are indistinguishable — no inference).
func alertNotFound() *apperrors.Error {
	return apperrors.New("ALERT_NOT_FOUND", 404, apperrors.CategoryNotFound, "The alert does not exist.")
}

// formatAmountText renders an exact numeric SQL sum (text form) as the
// en-IN display string without float round-tripping.
func formatAmountText(numericText string) string {
	negative := strings.HasPrefix(numericText, "-")
	t := strings.TrimPrefix(numericText, "-")
	dot := strings.IndexByte(t, '.')
	frac := "00"
	if dot >= 0 {
		frac = t[dot+1:]
		t = t[:dot]
		for len(frac) < 2 {
			frac += "0"
		}
		if len(frac) > 2 {
			frac = frac[:2]
		}
	}
	var sb strings.Builder
	if negative {
		sb.WriteByte('-')
	}
	sb.WriteString(groupIndian(parseInt64Safe(t)))
	sb.WriteByte('.')
	sb.WriteString(frac)
	return sb.String() + " Rs."
}

// toAlert projects a fetched row into the API shape (composed text).
func (r *alertRow) toAlert(today string) Alert {
	title, message := r.compose(today)
	a := Alert{
		ID:           r.ID,
		Type:         r.Type,
		Domain:       Domain(r.Domain),
		GroupKey:     r.GroupKey,
		Severity:     Severity(r.Effective),
		Title:        title,
		Message:      message,
		Status:       "open",
		Occurrence:   r.Occurrence,
		OpenedAt:     r.OpenedAt.UTC().Format(time.RFC3339),
		Read:         r.ReadAt != nil,
		Acknowledged: r.AcknowledgedAt != nil,
		Dismissed:    r.DismissedAt != nil,
		Action:       r.actionFor(),
	}
	if r.Amount != nil {
		formatted := formatMoneyIN(*r.Amount)
		a.Amount = &formatted
		a.Currency = "INR"
	}
	if ctx := parseContext(r.Context); ctx != nil {
		if anchor, ok := ctx["anchor_date"].(string); ok && anchor != "" {
			a.Date = &anchor
		}
	}
	if r.FinancialYearID != nil {
		a.FinancialYearID = r.FinancialYearID
	}
	return a
}

// ── The items cursor codec (opaque, validated) ───────────────────────────────

// encodeItemsCursor renders the keyset position (effective severity
// name, opened_at, id) as an opaque base64url token.
func encodeItemsCursor(severity, openedAt, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(severity + "\x00" + openedAt + "\x00" + id))
}

// decodeItemsCursor parses the keyset position; ok=false for the empty
// cursor (first page) — an invalid cursor returns (…, false) with rank
// -1 so the caller can reject it distinctly.
func decodeItemsCursor(cursor string) (rank int, openedAt, id string, ok bool) {
	if cursor == "" {
		return -1, "", "", true
	}
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return -1, "", "", false
	}
	parts := strings.Split(string(raw), "\x00")
	if len(parts) != 3 {
		return -1, "", "", false
	}
	rank = severityRank(Severity(parts[0]))
	if rank > 2 || parts[1] == "" || parts[2] == "" {
		return -1, "", "", false
	}
	return rank, parts[1], parts[2], true
}
