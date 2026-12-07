// Copyright (c) 2026 developerasaad
// All rights reserved.

// The baseline reconciliation test: the persisted Alerts state must track
// the authoritative business state — every active unpaid bill aged past
// its threshold has exactly one open visible alert (with the exact due
// amount), the failed/ambiguous message-job groups match message_jobs,
// and the grouped read model's counts agree with the persisted set for
// the requesting owner (net of that user's dismissals). This migrates the
// business-equivalence assertions of the retired analytics notice-suite
// to the canonical system: read-only against the seeded TEST baseline,
// no fixtures created, nothing to clean up.
package alerts

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/clock"
)

// TestAlertsTrackBusinessBaseline reconciles the alerts table against the
// business tables (the maintenance contract: no eligible business
// condition without its alert, no alert without its business condition).

// deref renders a nullable float for failure messages.
func deref(v *float64) any {
	if v == nil {
		return "NULL"
	}
	return *v
}
func TestAlertsTrackBusinessBaseline(t *testing.T) {
	pool := itestPool(t)
	ctx := context.Background()
	owner := itestOwnerID(t, pool)
	svc := NewService(pool, clock.System{})

	// ── Overdue receivables ──────────────────────────────────────────────
	// Eligibility rule (maintain_sale_alert): active, due > 0, aged ≥ 30
	// days (visible_at = date + 30d IST); 90 days escalates to critical.
	var receivableRows []struct {
		Bill string
		Due  float64
	}
	rows, err := pool.Query(ctx, `
                SELECT s.bill_number, s.due::float8
                  FROM public.sales s
                 WHERE s.status = 'active' AND s.due > 0
                   AND (s.date + 30) <= (now() AT TIME ZONE 'Asia/Kolkata')::date`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var r struct {
			Bill string
			Due  float64
		}
		if err := rows.Scan(&r.Bill, &r.Due); err != nil {
			t.Fatal(err)
		}
		receivableRows = append(receivableRows, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}

	var alertReceivables []struct {
		Bill   string
		Amount *float64
	}
	rows, err = pool.Query(ctx, `
                SELECT a.context->>'bill_number', a.amount::float8
                  FROM public.alerts a
                 WHERE a.group_key = 'overdue-receivables' AND a.status = 'open' AND a.visible_at <= now()`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var r struct {
			Bill   string
			Amount *float64
		}
		if err := rows.Scan(&r.Bill, &r.Amount); err != nil {
			t.Fatal(err)
		}
		alertReceivables = append(alertReceivables, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}

	if len(alertReceivables) != len(receivableRows) {
		t.Fatalf("visible overdue-receivable alerts = %d, business-eligible bills = %d (maintenance gap)",
			len(alertReceivables), len(receivableRows))
	}
	alertBills := map[string]*float64{}
	for i := range alertReceivables {
		alertBills[alertReceivables[i].Bill] = alertReceivables[i].Amount
	}
	for _, b := range receivableRows {
		amount, ok := alertBills[b.Bill]
		if !ok {
			t.Fatalf("business-eligible bill %s has no visible alert", b.Bill)
		}
		if amount == nil || *amount != b.Due {
			t.Fatalf("bill %s alert amount = %v, want the exact due %v", b.Bill, deref(amount), b.Due)
		}
	}

	// ── Overdue payables (the same rule through the purchases table) ────
	countEligible := func(table string) int {
		var n int
		if err := pool.QueryRow(ctx, `
                        SELECT count(*) FROM public.`+table+` x
                         WHERE x.status = 'active' AND x.due > 0
                           AND (x.date + 30) <= (now() AT TIME ZONE 'Asia/Kolkata')::date`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	countAlerts := func(group string) int {
		var n int
		if err := pool.QueryRow(ctx, `
                        SELECT count(*) FROM public.alerts
                         WHERE group_key = $1 AND status = 'open' AND visible_at <= now()`, group).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := countAlerts("overdue-payables"); n != countEligible("purchases") {
		t.Fatalf("visible overdue-payable alerts = %d, business-eligible purchases = %d", n, countEligible("purchases"))
	}

	// ── Message-job incidents (every failed/ambiguous job individually) ──
	var failedJobs, ambiguousJobs int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FILTER (WHERE status='failed'), count(*) FILTER (WHERE status='ambiguous')
                   FROM public.message_jobs`).Scan(&failedJobs, &ambiguousJobs); err != nil {
		t.Fatal(err)
	}
	if n := countAlerts("failed-message-jobs"); n != failedJobs {
		t.Fatalf("failed-message-job alerts = %d, failed jobs = %d", n, failedJobs)
	}
	if n := countAlerts("ambiguous-message-jobs"); n != ambiguousJobs {
		t.Fatalf("ambiguous-message-job alerts = %d, ambiguous jobs = %d", n, ambiguousJobs)
	}

	// ── The grouped read model agrees with the persisted set ────────────
	// For the owner: group count == persisted visible open alerts minus
	// the owner's dismissed ones (the eligibility predicate).
	groups, err := svc.Groups(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	for _, g := range groups.Groups {
		var visible, dismissed int
		if err := pool.WithUserTransaction(ctx, owner, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `
                                SELECT (SELECT count(*) FROM public.alerts a
                                         WHERE a.group_key = $1 AND a.status='open' AND a.visible_at <= now()),
                                       (SELECT count(*) FROM public.alerts a
                                         LEFT JOIN public.alert_user_states us
                                                ON us.alert_id = a.id AND us.user_id = $2
                                        WHERE a.group_key = $1 AND a.status='open' AND a.visible_at <= now()
                                          AND us.dismissed_at IS NOT NULL)`,
				g.Key, owner).Scan(&visible, &dismissed)
		}); err != nil {
			t.Fatal(err)
		}
		if g.Count != visible-dismissed {
			t.Fatalf("group %s read count = %d, persisted visible %d minus owner-dismissed %d = %d",
				g.Key, g.Count, visible, dismissed, visible-dismissed)
		}
	}
}
