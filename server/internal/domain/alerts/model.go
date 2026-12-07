// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package alerts is FUSION ONE's canonical operational alert system: the
// shared lifecycle/read/delivery infrastructure for attention-worthy
// conditions that business domains maintain transactionally during their
// authoritative operations (migration 0067 — the persistence contract;
// the domain-owned maintain_* SQL helpers are called from the domain
// services inside their own transactions).
//
// This package owns what is SHARED by mandate design:
//   - the read model: summary, grouped overview, cursor-paginated group
//     items, individual detail, and the user-state actions (read /
//     acknowledge / permitted dismissal) — SQL-level filtering, grouping,
//     counts and pagination, with display text composed from the
//     structured context (never stored stale);
//   - authorization: the alerts.read permission gate plus the
//     sensitive-domain (users / integrations) owner-only restriction,
//     enforced BOTH here (role check) and in PostgreSQL RLS;
//   - durable administrator email delivery through the existing Resend
//     transport (the alert_email_deliveries outbox: claim/lease/retry/
//     recovery, incident consolidation, loop suppression).
//
// What it deliberately does NOT own: alert ELIGIBILITY. Each business
// domain decides when its state requires attention and calls its
// maintain helper inside its own transaction (sales, purchases,
// inventory, proformas, financial years, users, messaging — and the
// message_jobs DB trigger covers every messaging state transition).
package alerts

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"fusionone.com/server/internal/platform/clock"
)

// ── The canonical vocabulary ─────────────────────────────────────────────────

// Severity is how urgently a condition deserves attention.
type Severity string

const (
	SeverityCritical Severity = "critical"
	SeverityWarning  Severity = "warning"
	SeverityInfo     Severity = "info"
)

// severityRank orders severities (critical first — the read-side canon).
func severityRank(s Severity) int {
	switch s {
	case SeverityCritical:
		return 0
	case SeverityWarning:
		return 1
	case SeverityInfo:
		return 2
	default:
		return 3
	}
}

// Domain is the business area that owns the condition.
type Domain string

const (
	DomainSales         Domain = "sales"
	DomainPurchases     Domain = "purchases"
	DomainInventory     Domain = "inventory"
	DomainFinancialYear Domain = "financial_year"
	DomainMessaging     Domain = "messaging"
	DomainUsers         Domain = "users"
	DomainIntegrations  Domain = "integrations"
)

// sensitiveDomain reports whether a domain's alerts are owner-only
// (Users/Security and System/Integrations incidents).
func sensitiveDomain(d Domain) bool {
	return d == DomainUsers || d == DomainIntegrations
}

// Group is the server-computed grouping presentation contract.
type Group struct {
	Key             string   `json:"key"`
	Title           string   `json:"title"`
	Count           int      `json:"count"`
	UnreadCount     int      `json:"unreadCount"`
	HighestSeverity Severity `json:"highestSeverity"`
	TotalAmount     *string  `json:"totalAmount,omitempty"` // formatted "x Rs." (the SQL sum is exact numeric)
	Currency        string   `json:"currency,omitempty"`
	OldestOpenedAt  string   `json:"oldestOpenedAt,omitempty"`
	ActionType      string   `json:"actionType,omitempty"`
}

// groupCatalog is the fixed presentation canon: group key → human title
// and the group-level navigation action (the frontend maps action types
// to routes through its own fixed table — the server never sends URLs).
var groupCatalog = map[string]struct {
	title      string
	actionType string
}{
	"overdue-receivables":    {"Overdue receivables", "sales_page"},
	"overdue-payables":       {"Overdue payables", "purchases_page"},
	"old-inventory":          {"Aging purchased stock", "inventory_page"},
	"aging-trade-in-stock":   {"Aging trade-in stock", "inventory_page"},
	"zero-stock":             {"No stock on hand", "purchases_new"},
	"old-proformas":          {"Unconverted quotations", "proformas_page"},
	"fy-ended":               {"Financial year ended", "financial_year_page"},
	"fy-closing-blocked":     {"Closing blockers", "financial_year_page"},
	"failed-message-jobs":    {"Failed customer messages", "messages_page"},
	"ambiguous-message-jobs": {"Unclear delivery outcomes", "messages_page"},
	"user-setup-pending":     {"Pending account setups", "users_page"},
	"security-incidents":     {"Security incidents", "users_page"},
	"integration-incidents":  {"Integration incidents", "messages_page"},
}

// GroupTitle returns the human title for a group key.
func GroupTitle(key string) string {
	if g, ok := groupCatalog[key]; ok {
		return g.title
	}
	return key
}

// groupAction returns the group-level navigation action type.
func groupAction(key string) string {
	if g, ok := groupCatalog[key]; ok {
		return g.actionType
	}
	return ""
}

// groupExists reports whether a group key is part of the canon.
func groupExists(key string) bool {
	_, ok := groupCatalog[key]
	return ok
}

// ── The read model ──────────────────────────────────────────────────────────

// Alert is one persisted alert occurrence (a row of public.alerts) with
// the request-scoped user state and the composed display text.
type Alert struct {
	ID              string   `json:"id"`
	Type            string   `json:"type"`
	Domain          Domain   `json:"domain"`
	GroupKey        string   `json:"groupKey"`
	Severity        Severity `json:"severity"` // effective (post-escalation)
	Amount          *string  `json:"amount,omitempty"`
	Currency        string   `json:"currency,omitempty"`
	Title           string   `json:"title"`
	Message         string   `json:"message"`
	Date            *string  `json:"date,omitempty"` // the business anchor date
	Action          *Action  `json:"action,omitempty"`
	Status          string   `json:"status"`
	Occurrence      int      `json:"occurrence"`
	OpenedAt        string   `json:"openedAt"`
	Read            bool     `json:"read"`
	Acknowledged    bool     `json:"acknowledged"`
	Dismissed       bool     `json:"dismissed"`
	FinancialYearID *string  `json:"financialYearId,omitempty"`
}

// Action is the safe, typed source navigation (the frontend maps
// actionType + actionId to a route through its fixed table; the server
// never sends raw URLs).
type Action struct {
	Type  string  `json:"type"`
	ID    *string `json:"id,omitempty"`
	Label string  `json:"label"`
}

// alertRow is the raw database projection the queries fetch.
type alertRow struct {
	ID              string
	Type            string
	Domain          string
	GroupKey        string
	SourceType      string
	SourceID        *string
	FinancialYearID *string
	Severity        string
	Effective       string
	Amount          *float64
	Context         []byte
	ActionType      *string
	ActionID        *string
	OpenedAt        time.Time
	Occurrence      int
	ReadAt          *string
	AcknowledgedAt  *string
	DismissedAt     *string
}

// ── Display composition (from structured context — never stale) ─────────────

// compose renders the human title and message for one alert row from its
// structured context, its effective severity, and the current IST
// business date. The thresholds live in the context the domain supplied.
func (r *alertRow) compose(today string) (title, message string) {
	ctx := parseContext(r.Context)
	anchor, _ := ctx["anchor_date"].(string)
	days := daysBetween(anchor, today)
	amountText := ""
	if r.Amount != nil {
		amountText = formatMoneyIN(*r.Amount) + " Rs."
	}
	target := ""
	if t, ok := ctx["target"].(string); ok && t != "" {
		target = " for " + t
	}
	label, _ := ctx["label"].(string)

	switch r.Type {
	case "overdue_receivable":
		title = "Overdue Receivable"
		if r.Effective == string(SeverityCritical) {
			title = "Overdue Receivable (90+ days)"
		}
		return title, fmt.Sprintf("%s (%s) — %s outstanding for %d days.",
			str(ctx, "bill_number"), str(ctx, "party_name"), amountText, days)
	case "overdue_payable":
		title = "Overdue Payable"
		if r.Effective == string(SeverityCritical) {
			title = "Overdue Payable (90+ days)"
		}
		return title, fmt.Sprintf("%s (%s) — %s pending for %d days.",
			str(ctx, "bill_number"), str(ctx, "party_name"), amountText, days)
	case "old_inventory":
		return "Old Inventory (90+ days)",
			fmt.Sprintf("%s %s (IMEI %s) — in stock for %d days.",
				str(ctx, "brand"), str(ctx, "model"), str(ctx, "imei"), days)
	case "aging_trade_in_stock":
		return "Aging Trade-In Stock (60+ days)",
			fmt.Sprintf("%s %s (IMEI %s) — received on trade-in, unsold for %d days.",
				str(ctx, "brand"), str(ctx, "model"), str(ctx, "imei"), days)
	case "zero_stock":
		return "Zero Stock", "No items are in stock. Add stock to keep selling."
	case "old_proforma":
		return "Old Proforma",
			fmt.Sprintf("%s (%s) — quoted %s %d days ago and still unconverted.",
				str(ctx, "bill_number"), str(ctx, "party_name"), amountText, days)
	case "fy_ended":
		return "Financial Year Ended",
			fmt.Sprintf("FY %s to %s ended on %s. Review its closing readiness and close it — the next financial year opens through the year-open transition when its start date arrives.",
				shortDate(str(ctx, "start_date")), shortDate(str(ctx, "end_date")), shortDate(str(ctx, "end_date")))
	case "fy_closing_blocked":
		return "Financial Year Closing Blocked",
			fmt.Sprintf("Closing FY %s to %s is blocked by %s blocking finding(s). Resolve them, then close the year.",
				shortDate(str(ctx, "start_date")), shortDate(str(ctx, "end_date")), strAny(ctx, "blocking_count"))
	case "message_job_failed":
		return label + " Delivery Failed",
			fmt.Sprintf("%s%s could not be delivered on WhatsApp.", label, target)
	case "message_job_ambiguous":
		return label + " Delivery Unclear",
			fmt.Sprintf("%s%s has an ambiguous delivery outcome — delivery could not be confirmed. Verify in Message History before resending.", label, target)
	case "user_setup_pending":
		return "Account Setup Incomplete",
			fmt.Sprintf("%s was invited but has not completed account setup within %s days of provisioning.",
				str(ctx, "email"), strAny(ctx, "deadline_days"))
	case "owner_role_granted":
		return "Owner Access Granted",
			fmt.Sprintf("%s was granted owner access to FUSION ONE. Review this change if it was not intended.",
				str(ctx, "email"))
	case "auth_failures":
		return "Repeated Failed Sign-Ins",
			fmt.Sprintf("%s failed sign-in attempt(s) for %s within 30 minutes. Verify this activity is legitimate.",
				strAny(ctx, "failures"), str(ctx, "email"))
	case "integration_outage":
		return "Message Delivery Interrupted",
			fmt.Sprintf("WhatsApp message delivery is paused: %s. Jobs remain pending; no messages are being sent.",
				str(ctx, "reason"))
	default:
		return r.Type, "This condition requires attention."
	}
}

// actionFor maps the stored action type + id to the response action.
func (r *alertRow) actionFor() *Action {
	if r.ActionType == nil {
		return nil
	}
	a := &Action{Type: *r.ActionType, Label: actionLabel(*r.ActionType)}
	if r.ActionID != nil && *r.ActionID != "" {
		id := *r.ActionID
		a.ID = &id
	}
	return a
}

// actionLabel renders the action's human label (the dropdown hint).
func actionLabel(actionType string) string {
	switch actionType {
	case "sale":
		return "View invoice"
	case "purchase":
		return "View bill"
	case "proforma":
		return "View proforma"
	case "inventory", "inventory_page":
		return "View inventory"
	case "purchases_new":
		return "Add stock"
	case "financial_year", "financial_year_page":
		return "Manage financial years"
	case "messages_page":
		return "Open Messages"
	case "users_page":
		return "Open Team & access"
	case "sales_page":
		return "Open Sales"
	case "purchases_page":
		return "Open Purchases"
	case "proformas_page":
		return "Open Proformas"
	default:
		return "Open"
	}
}

// ── Small structured helpers (context JSON, dates, money) ───────────────────

func parseContext(raw []byte) map[string]any {
	if len(raw) == 0 {
		return map[string]any{}
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return map[string]any{}
	}
	if m == nil {
		return map[string]any{}
	}
	return m
}

func str(ctx map[string]any, key string) string {
	v, _ := ctx[key].(string)
	if v == "" && key == "party_name" {
		return "customer"
	}
	return v
}

// strAny renders a context scalar (string or number) as display text —
// JSON numbers (failures, counts, days) must not vanish.
func strAny(ctx map[string]any, key string) string {
	v, ok := ctx[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	switch n := v.(type) {
	case float64:
		if n == float64(int64(n)) {
			return fmt.Sprintf("%d", int64(n))
		}
		return strconv.FormatFloat(n, 'f', -1, 64)
	}
	return fmt.Sprint(v)
}

// daysBetween is the whole days between two YYYY-MM-DD dates (b − a),
// the same civil-days arithmetic as the analytics canon.
func daysBetween(a, b string) int {
	if len(a) < 10 || len(b) < 10 {
		return 0
	}
	return dateUTCDays(b) - dateUTCDays(a)
}

func dateUTCDays(d string) int {
	y, _ := strconv.Atoi(d[0:4])
	m, _ := strconv.Atoi(d[5:7])
	day, _ := strconv.Atoi(d[8:10])
	if m <= 0 || day <= 0 {
		return 0
	}
	yy := y
	if m <= 2 {
		yy--
	}
	era := yy / 400
	yoe := yy - era*400
	mp := (m + 9) % 12
	doy := (153*mp+2)/5 + day - 1
	doe := yoe*365 + yoe/4 - yoe/100 + doy
	return era*146097 + doe - 719468
}

// shortDate renders YYYY-MM-DD as "1 Apr 2026".
func shortDate(iso string) string {
	if len(iso) < 10 {
		return iso
	}
	months := []string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}
	m, _ := strconv.Atoi(iso[5:7])
	d, _ := strconv.Atoi(iso[8:10])
	if m < 1 || m > 12 {
		return iso
	}
	return fmt.Sprintf("%d %s %s", d, months[m-1], iso[0:4])
}

// formatMoneyIN renders an amount the way alert messages do: en-IN
// grouping with exactly two decimals (the display canon carried over
// from the legacy feed messages; SQL aggregates stay numeric/exact).
func formatMoneyIN(v float64) string {
	whole, frac := roundShortest2(v)
	neg := v < 0 && !(whole == 0 && frac == "00")
	prefix := ""
	if neg {
		prefix = "-"
	}
	return prefix + groupIndian(whole) + "." + frac
}

func roundShortest2(v float64) (int64, string) {
	s := strconv.FormatFloat(v, 'f', -1, 64)
	s = strings.TrimPrefix(s, "-")
	dot := strings.IndexByte(s, '.')
	if dot == -1 {
		return parseInt64Safe(s), "00"
	}
	whole := s[:dot]
	frac := s[dot+1:]
	if len(frac) <= 2 {
		for len(frac) < 2 {
			frac += "0"
		}
		return parseInt64Safe(whole), frac
	}
	keep := frac[:2]
	if frac[2] >= '5' {
		f, _ := parseUintSafe(keep)
		f++
		if f == 100 {
			f = 0
			whole = fmt.Sprintf("%d", parseInt64Safe(whole)+1)
		}
		keep = fmt.Sprintf("%02d", f)
	}
	return parseInt64Safe(whole), keep
}

func groupIndian(whole int64) string {
	digits := fmt.Sprintf("%d", whole)
	if digits == "0" {
		return "0"
	}
	var groups []string
	if len(digits) > 3 {
		head := digits[:len(digits)-3]
		digits = digits[len(digits)-3:]
		for len(head) > 0 {
			start := len(head) - 2
			if start < 0 {
				start = 0
			}
			groups = append([]string{head[start:]}, groups...)
			head = head[:start]
		}
	}
	groups = append(groups, digits)
	return strings.Join(groups, ",")
}

func parseInt64Safe(s string) int64 {
	var n int64
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return n
		}
		n = n*10 + int64(s[i]-'0')
	}
	return n
}

func parseUintSafe(s string) (uint64, error) {
	var n uint64
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return n, nil
		}
		n = n*10 + uint64(s[i]-'0')
	}
	return n, nil
}

// todayISO resolves the current IST business date through the injected
// clock (the same discipline as every other date-sensitive domain).
func todayISO(c clock.Clock) string {
	return clock.ISODate(c.BusinessDate())
}
