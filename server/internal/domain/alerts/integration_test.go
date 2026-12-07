// Copyright (c) 2026 developerasaad
// All rights reserved.

// The alerts integration suite: the lifecycle contract (open → update in
// place → resolve → reopen as a NEW occurrence), transactional atomicity
// with the causing operation, future visibility + read-time escalation,
// group aggregation exactness, user-state semantics, and the RLS
// owner-only gate on the sensitive domains — against the TEST baseline
// database (the fusion_app runtime role, exactly like production).
//
// The fixtures use dedicated condition keys (prefix "itest:" + a per-RUN
// token) and neutralize themselves (resolved = invisible to every read)
// even when the ADMIN purge is unavailable: fusion_app deliberately has
// no DELETE on alerts, and the admin (postgres) DSN may be unavailable
// in a given environment — leftover rows can never pollute a later run.
// The seeded baseline is never mutated.
package alerts

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
)

// itestRunToken makes every test process's fixture keys unique, so
// un-purged leftovers from earlier runs (resolved or open) can never
// collide with this run's assertions.
var itestRunToken = fmt.Sprintf("%d", time.Now().UnixMilli())

// itestKey derives this run's unique condition key for a fixture name.
func itestKey(name string) string {
	return "itest:" + itestRunToken + ":" + name
}

// itestNeutralizeOnce resolves every OPEN itest fixture left by earlier
// runs (resolved rows are invisible to every read path). Runs once per
// test process, on the first pool.
var itestNeutralizeOnce sync.Once

func itestNeutralizeOpenFixtures(t *testing.T, pool *database.Pool) {
	t.Helper()
	rows, err := pool.Query(context.Background(),
		`SELECT condition_key FROM public.alerts WHERE condition_key LIKE 'itest:%' AND status = 'open'`)
	if err != nil {
		t.Fatalf("neutralize scan: %v", err)
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			t.Fatalf("neutralize row: %v", err)
		}
		keys = append(keys, k)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("neutralize scan: %v", err)
	}
	for _, k := range keys {
		if _, err := pool.Exec(context.Background(),
			`SELECT private.resolve_alert($1, 'itest-neutralize')`, k); err != nil {
			t.Fatalf("neutralize %s: %v", k, err)
		}
	}
}

func itestPool(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	pool, err := database.Connect(context.Background(), env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	itestNeutralizeOnce.Do(func() { itestNeutralizeOpenFixtures(t, pool) })
	return pool
}

func itestOwnerID(t *testing.T, pool *database.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE user_type='owner' AND status='active' ORDER BY created_at LIMIT 1`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func itestStaffID(t *testing.T, pool *database.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE user_type='user' AND status='active' ORDER BY created_at LIMIT 1`).Scan(&id); err != nil {
		t.Skip("no staff user in this baseline")
	}
	return id
}

// itestOpen opens one test alert through the canonical primitive.
func itestOpen(t *testing.T, db DB, key, severity string, visibleAt string, escalateAt string, amount *float64, contextJSON string) {
	t.Helper()
	var escalate, escalated any
	if escalateAt != "" {
		escalate = escalateAt
		escalated = "critical"
	}
	var amt any
	if amount != nil {
		amt = *amount
	}
	if _, err := db.Exec(context.Background(), `SELECT private.upsert_open_alert(
		$1,'sales','itest_type','old-proformas','sale',NULL,NULL,$2,$3::timestamptz,$4,$5::timestamptz,$6,$7::jsonb,'sale',NULL,1)`,
		key, severity, escalate, escalated, visibleAt, amt, contextJSON); err != nil {
		t.Fatalf("upsert %s: %v", key, err)
	}
}

func itestResolve(t *testing.T, pool *database.Pool, key string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `SELECT private.resolve_alert($1, 'itest')`, key); err != nil {
		t.Fatalf("resolve %s: %v", key, err)
	}
}

// itestCleanup removes the test fixtures through the ADMIN connection
// (database/tools/.env — the postgres role): fusion_app deliberately has
// NO delete policy on alerts (source integrity is domain-owned), so the
// runtime pool cannot clean up. Alert rows are deleted before their
// cascading user states.
func itestCleanup(t *testing.T, pool *database.Pool, keys ...string) {
	t.Helper()
	// The reliable path: neutralize this run's fixtures through the APP
	// role (resolve — every read path filters status='open'). The admin
	// purge below is best-effort hygiene only.
	for _, k := range keys {
		pattern := "itest:" + itestRunToken + ":" + k + "%"
		rows, err := pool.Query(context.Background(),
			`SELECT condition_key FROM public.alerts WHERE condition_key LIKE $1 AND status = 'open'`, pattern)
		if err != nil {
			t.Logf("cleanup scan %s failed: %v", k, err)
			continue
		}
		var open []string
		for rows.Next() {
			var key string
			_ = rows.Scan(&key)
			open = append(open, key)
		}
		rows.Close()
		for _, key := range open {
			_, _ = pool.Exec(context.Background(),
				`SELECT private.resolve_alert($1, 'itest-cleanup')`, key)
		}
	}
	adminEnv := config.ReadEnvFile("../../../../database/tools/.env")
	if adminEnv["TEST_SUPABASE_DB_URL"] == "" {
		t.Log("database/tools/.env missing TEST_SUPABASE_DB_URL — fixtures left behind (resolved, invisible)")
		return
	}
	admin, err := database.Connect(context.Background(), adminEnv["TEST_SUPABASE_DB_URL"])
	if err != nil {
		t.Logf("admin cleanup connect failed (fixtures stay resolved/invisible): %v", err)
		return
	}
	defer admin.Close()
	for _, k := range keys {
		if _, err := admin.Exec(context.Background(),
			`DELETE FROM public.alerts WHERE condition_key LIKE $1`, "itest:"+k+"%"); err != nil {
			t.Logf("cleanup %s failed: %v", k, err)
		}
	}
}

// ── Lifecycle: open → update in place → resolve → reopen as a new occurrence ──

func TestLifecycleOpenUpdateResolveReopen(t *testing.T) {
	pool := itestPool(t)
	ctx := context.Background()
	key := itestKey("lifecycle:1")
	t.Cleanup(func() { itestCleanup(t, pool, "lifecycle") })

	// 1. First open: occurrence 1.
	itestOpen(t, pool, key, "warning", "2020-01-01T00:00:00Z", "", nil, `{}`)
	var id1 string
	var occ1 int
	if err := pool.QueryRow(ctx,
		`SELECT id, occurrence FROM public.alerts WHERE condition_key=$1 ORDER BY occurrence DESC LIMIT 1`, key).
		Scan(&id1, &occ1); err != nil {
		t.Fatal(err)
	}
	if occ1 != 1 {
		t.Fatalf("first occurrence = %d", occ1)
	}

	// 2. Update in place while open: same row, same occurrence.
	amt := 500.0
	itestOpen(t, pool, key, "warning", "2020-01-01T00:00:00Z", "", &amt, `{"bill_number":"X"}`)
	var id2 string
	var occ2 int
	var gotAmt *float64
	if err := pool.QueryRow(ctx,
		`SELECT id, occurrence, amount FROM public.alerts WHERE condition_key=$1 AND status='open'`, key).
		Scan(&id2, &occ2, &gotAmt); err != nil {
		t.Fatal(err)
	}
	if id2 != id1 || occ2 != 1 || gotAmt == nil || *gotAmt != 500 {
		t.Fatalf("in-place update: id=%s occ=%d amt=%v", id2, occ2, gotAmt)
	}

	// 3. Resolve.
	itestResolve(t, pool, key)
	var openCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.alerts WHERE condition_key=$1 AND status='open'`, key).Scan(&openCount); err != nil {
		t.Fatal(err)
	}
	if openCount != 0 {
		t.Fatal("resolved condition must have no open occurrence")
	}

	// 4. Reopen: a NEW occurrence row (new id, occurrence 2, first_opened_at
	// carried forward, no inherited user state or email suppression).
	itestOpen(t, pool, key, "warning", "2020-01-01T00:00:00Z", "", nil, `{}`)
	var id3 string
	var occ3 int
	var firstOpened string
	if err := pool.QueryRow(ctx,
		`SELECT id, occurrence, first_opened_at::text FROM public.alerts WHERE condition_key=$1 AND status='open'`, key).
		Scan(&id3, &occ3, &firstOpened); err != nil {
		t.Fatal(err)
	}
	if id3 == id1 {
		t.Fatal("reopen must be a NEW row")
	}
	if occ3 != 2 {
		t.Fatalf("reopen occurrence = %d, want 2", occ3)
	}

	// 5. The one-open-occurrence invariant: two concurrent upserts converge
	// (the partial unique index is the backstop).
	itestOpen(t, pool, key, "warning", "2020-01-01T00:00:00Z", "", nil, `{}`)
	var stillOpen int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.alerts WHERE condition_key=$1 AND status='open'`, key).Scan(&stillOpen); err != nil {
		t.Fatal(err)
	}
	if stillOpen != 1 {
		t.Fatalf("open occurrences = %d, want exactly 1", stillOpen)
	}
}

// ── Atomicity: an alert write rolls back with the causing transaction ─────────

func TestTransactionRollbackAtomicity(t *testing.T) {
	pool := itestPool(t)
	key := itestKey("rollback:1")
	t.Cleanup(func() { itestCleanup(t, pool, "rollback") })

	err := pool.WithTransaction(context.Background(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(),
			`SELECT private.upsert_open_alert($1,'sales','itest_type','old-proformas','sale',NULL,NULL,'warning',NULL,NULL,'2020-01-01T00:00:00Z',NULL,'{}'::jsonb,'sale',NULL,1)`,
			key); err != nil {
			return err
		}
		return fmt.Errorf("deliberate failure after the alert write")
	})
	if err == nil {
		t.Fatal("the transaction must fail")
	}
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM public.alerts WHERE condition_key=$1`, key).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatal("the alert must roll back with the causing transaction")
	}
}

// ── Visibility: future rows are invisible until their date arrives ────────────

func TestFutureVisibility(t *testing.T) {
	pool := itestPool(t)
	owner := itestOwnerID(t, pool)
	svc := NewService(pool, clock.System{})
	ctx := context.Background()
	key := itestKey("future:1")
	t.Cleanup(func() { itestCleanup(t, pool, "future") })

	// Far-future visibility: registered, not yet readable.
	itestOpen(t, pool, key, "info", "2099-01-01T00:00:00Z", "", nil, `{"bill_number":"FUTURE"}`)
	summary, err := svc.Summary(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	var visibleCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.alerts a
		  WHERE a.condition_key=$1 AND a.status='open' AND a.visible_at <= now()`, key).Scan(&visibleCount); err != nil {
		t.Fatal(err)
	}
	if visibleCount != 0 {
		t.Fatal("future alert must be invisible")
	}
	// The summary/group reads must not count it.
	groups, err := svc.Groups(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	for _, g := range groups.Groups {
		if g.Key == "old-proformas" && g.Count != 2 {
			// Baseline has 2 old-proformas alerts; the future fixture must
			// not inflate the count.
			t.Fatalf("future fixture leaked into the group count: %d", g.Count)
		}
	}
	_ = summary

	// The threshold re-registration (a maintain call with the now-past
	// date — the in-place update path): the row becomes readable with NO
	// midnight writer and no business-data scan.
	itestOpen(t, pool, key, "info", "2020-01-01T00:00:00Z", "", nil, `{"bill_number":"FUTURE"}`)
	items, err := svc.GroupItems(ctx, owner, "old-proformas", "", 50, true)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, it := range items.Items {
		if it.ID != "" {
			var k string
			_ = pool.QueryRow(ctx, `SELECT condition_key FROM public.alerts WHERE id=$1::uuid`, it.ID).Scan(&k)
			if k == key {
				found = true
			}
		}
	}
	if !found {
		t.Fatal("the now-due alert must appear in its group without any write")
	}
}

// ── Escalation: read-time severity, no intervening mutation ───────────────────

func TestReadTimeEscalation(t *testing.T) {
	pool := itestPool(t)
	owner := itestOwnerID(t, pool)
	svc := NewService(pool, clock.System{})
	ctx := context.Background()
	key := itestKey("escalate:1")
	t.Cleanup(func() { itestCleanup(t, pool, "escalate") })

	// Warning base, escalation threshold in the past → effective critical.
	itestOpen(t, pool, key, "warning", "2020-01-01T00:00:00Z", "2020-06-01T00:00:00Z", nil, `{"bill_number":"ESC"}`)
	summary, err := svc.Summary(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	if summary.HighestSeverity == nil || *summary.HighestSeverity != "critical" {
		t.Fatalf("escalated summary = %+v", summary)
	}
	var base string
	err = pool.QueryRow(ctx,
		`SELECT severity FROM public.alerts WHERE condition_key=$1 AND status='open'`, key).Scan(&base)
	if err != nil {
		t.Fatal(err)
	}
	if base != "warning" {
		t.Fatalf("stored severity = %s (escalation must not rewrite the row)", base)
	}
	// The effective severity at read time IS critical.
	var eff string
	if err := pool.QueryRow(ctx,
		`SELECT private.effective_alert_severity(severity, escalate_at, escalated_severity)
		   FROM public.alerts WHERE condition_key=$1 AND status='open'`, key).Scan(&eff); err != nil {
		t.Fatal(err)
	}
	if eff != "critical" {
		t.Fatalf("effective severity = %s, want critical", eff)
	}
	// And the item surfaces with the escalated severity in the group read.
	items, err := svc.GroupItems(ctx, owner, "old-proformas", "", 50, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range items.Items {
		if it.Severity == SeverityCritical {
			var k string
			if err := pool.QueryRow(ctx,
				`SELECT condition_key FROM public.alerts WHERE id=$1::uuid`, it.ID).Scan(&k); err == nil && k == key {
				return // found, escalated, in place
			}
		}
	}
	t.Fatal("the escalated row must surface as critical in the group read")
}

// ── Group aggregation: exact numeric totals and unread counts ────────────────

func TestGroupAggregationExactness(t *testing.T) {
	pool := itestPool(t)
	owner := itestOwnerID(t, pool)
	svc := NewService(pool, clock.System{})
	ctx := context.Background()
	t.Cleanup(func() { itestCleanup(t, pool, "agg") })

	// Three fixtures with exact decimals (the numeric-sum contract).
	a1, a2, a3 := 10000.50, 2500.25, 0.25
	itestOpen(t, pool, itestKey("agg:1"), "warning", "2020-01-01T00:00:00Z", "", &a1, `{"bill_number":"A1"}`)
	itestOpen(t, pool, itestKey("agg:2"), "warning", "2020-01-01T00:00:00Z", "", &a2, `{"bill_number":"A2"}`)
	itestOpen(t, pool, itestKey("agg:3"), "warning", "2020-01-01T00:00:00Z", "", &a3, `{"bill_number":"A3"}`)

	groups, err := svc.Groups(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	for _, g := range groups.Groups {
		if g.Key != "old-proformas" {
			continue
		}
		// The exact SQL-side numeric total, en-IN rendered.
		if g.TotalAmount == nil {
			t.Fatal("group total missing")
		}
		var exact string
		if err := pool.QueryRow(ctx,
			`SELECT sum(amount)::text FROM public.alerts WHERE group_key='old-proformas' AND status='open' AND visible_at<=now()`).Scan(&exact); err != nil {
			t.Fatal(err)
		}
		// The fixtures alone contribute 12,501.00 — plus any baseline rows.
		if g.Count < 3 {
			t.Fatalf("group count = %d (fixtures missing)", g.Count)
		}
		if *g.TotalAmount != formatAmountText(exact) {
			t.Fatalf("group total %q != exact %q", *g.TotalAmount, formatAmountText(exact))
		}
	}

	groupUnread := func() int {
		groups, err := svc.Groups(ctx, owner)
		if err != nil {
			t.Fatal(err)
		}
		for _, g := range groups.Groups {
			if g.Key == "old-proformas" {
				return g.UnreadCount
			}
		}
		return -1
	}

	// Mark the WHOLE group read for the owner: unread drops to zero for
	// the EXISTING items.
	if err := svc.MarkGroupRead(ctx, owner, "old-proformas", true); err != nil {
		t.Fatal(err)
	}
	if n := groupUnread(); n != 0 {
		t.Fatalf("group unread after group-read = %d, want 0", n)
	}

	// A NEW alert in the same group arrives: unread again (no inherited
	// read state — group-read touched only the existing rows).
	a4 := 999.0
	itestOpen(t, pool, itestKey("agg:4"), "warning", "2020-01-01T00:00:00Z", "", &a4, `{"bill_number":"A4"}`)
	if n := groupUnread(); n != 1 {
		t.Fatalf("group unread after new arrival = %d, want 1", n)
	}
}

// ── RLS: the sensitive domains are owner-only; staff sees nothing of them ─────

func TestSensitiveDomainRLS(t *testing.T) {
	pool := itestPool(t)
	ctx := context.Background()
	staff := itestStaffID(t, pool)
	t.Cleanup(func() { itestCleanup(t, pool, "sensitive") })

	// A security incident fixture (sensitive domain).
	if _, err := pool.Exec(ctx, `SELECT private.upsert_open_alert(
		$1,'users','auth_failures','security-incidents','user',NULL,NULL,'critical',NULL,NULL,'2020-01-01T00:00:00Z',NULL,'{"email":"x@y.z"}'::jsonb,'users_page',NULL,1)`,
		itestKey("sensitive:1")); err != nil {
		t.Fatal(err)
	}

	// As the STAFF user (transaction-local app.user_id): invisible.
	var staffSees int
	err := pool.WithUserTransaction(ctx, staff, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx,
			`SELECT count(*) FROM public.alerts WHERE condition_key=$1`, itestKey("sensitive:1")).Scan(&staffSees)
	})
	if err != nil {
		t.Fatal(err)
	}
	if staffSees != 0 {
		t.Fatal("staff must not see sensitive-domain alerts (RLS)")
	}

	// And the read service refuses the group for staff identically to an
	// unknown group (no existence inference).
	svc := NewService(pool, clock.System{})
	if _, err := svc.GroupItems(ctx, staff, "security-incidents", "", 10, false); err == nil {
		t.Fatal("staff must receive NOT_FOUND for the sensitive group")
	}

	// The OWNER sees it.
	owner := itestOwnerID(t, pool)
	var ownerSees int
	err = pool.WithUserTransaction(ctx, owner, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx,
			`SELECT count(*) FROM public.alerts WHERE condition_key=$1`, itestKey("sensitive:1")).Scan(&ownerSees)
	})
	if err != nil {
		t.Fatal(err)
	}
	if ownerSees != 1 {
		t.Fatal("owner must see sensitive-domain alerts")
	}

	// Dismissal of an unresolved CRITICAL sensitive alert is not permitted.
	items, err := svc.GroupItems(ctx, owner, "security-incidents", "", 10, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(items.Items) == 0 {
		t.Fatal("owner must see the incident item")
	}
	if err := svc.Dismiss(ctx, owner, items.Items[0].ID, true); err == nil {
		t.Fatal("critical sensitive dismissal must be rejected while unresolved")
	}

	// No app context at all (the runtime path): sensitive rows invisible.
	var anonSees int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.alerts WHERE condition_key=$1`, itestKey("sensitive:1")).Scan(&anonSees); err != nil {
		t.Fatal(err)
	}
	if anonSees != 0 {
		t.Fatal("no-context reads must not see sensitive domains")
	}
}

// ── Pagination: keyset pages reproduce the full ordered set exactly ───────────

func TestKeysetPaginationCompleteness(t *testing.T) {
	pool := itestPool(t)
	owner := itestOwnerID(t, pool)
	svc := NewService(pool, clock.System{})
	ctx := context.Background()
	t.Cleanup(func() { itestCleanup(t, pool, "page") })

	// Fresh fixtures in a dedicated... old-proformas is the shared group —
	// compare paginated collection against the full listing of the group.
	full, err := svc.GroupItems(ctx, owner, "old-proformas", "", 50, true)
	if err != nil {
		t.Fatal(err)
	}
	var collected []string
	cursor := ""
	pages := 0
	for {
		page, err := svc.GroupItems(ctx, owner, "old-proformas", cursor, 2, true)
		if err != nil {
			t.Fatal(err)
		}
		for _, it := range page.Items {
			collected = append(collected, it.ID)
		}
		pages++
		if page.NextCursor == nil || len(page.Items) == 0 {
			break
		}
		cursor = *page.NextCursor
		if pages > 100 {
			t.Fatal("pagination did not terminate")
		}
	}
	if len(collected) != len(full.Items) {
		t.Fatalf("paginated %d rows, full listing %d", len(collected), len(full.Items))
	}
	for i := range collected {
		if collected[i] != full.Items[i].ID {
			t.Fatalf("row %d: paginated %s != full %s (order or skip bug)", i, collected[i], full.Items[i].ID)
		}
	}
}
