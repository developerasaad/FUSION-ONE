// Copyright (c) 2026 developerasaad
// All rights reserved.

package analytics

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
)

// TestAnalyticsParityRender computes the metric-layer outputs the reference
// side derives from the same live fold (the reference's own metric
// functions), so the harness can diff them. Covers: the fold shapes and
// the Overview/Sales/Money/Inventory/Purchase metric assemblies. Skipped
// unless FUSIONONE_ANALYTICS_PARITY is set.
func TestAnalyticsParityRender(t *testing.T) {
	if os.Getenv("FUSIONONE_ANALYTICS_PARITY") == "" {
		t.Skip("set FUSIONONE_ANALYTICS_PARITY=1 to render the analytics parity JSON")
	}
	outDir := os.Getenv("FUSIONONE_PARITY_DIR")
	if outDir == "" {
		outDir = "/home/z/my-project/.ztmp/reports-parity"
	}
	goDir := filepath.Join(outDir, "go")
	if err := os.MkdirAll(goDir, 0o755); err != nil {
		t.Fatal(err)
	}
	today := os.Getenv("FUSIONONE_TODAY")
	if today == "" {
		t.Fatal("FUSIONONE_TODAY must be fixed for deterministic parity")
	}

	pool := connectAnalyticsPool(t)
	// Fixed clock at the harness today (midday IST) for deterministic
	// period resolution and ageing.
	fixed, _ := time.Parse("2006-01-02", today)
	svc := NewService(pool, clock.Fixed(fixed.Add(12*time.Hour)), financialyear.NewResolver(pool))
	ctx := context.Background()

	fy2627 := mustAnalyticsFY(t, pool, "2026-04-01")
	fy2526 := mustAnalyticsFY(t, pool, "2025-04-01")

	out := map[string]any{}

	// Surfaces across both years and the preset spectrum.
	surfaces := map[string]struct {
		fyID, preset, from, to string
	}{
		"overview-2627-fy":      {fy2627, "fy", "", ""},
		"overview-2627-month":   {fy2627, "month", "", ""},
		"overview-2627-quarter": {fy2627, "quarter", "", ""},
		"overview-2627-custom":  {fy2627, "custom", "2026-06-28", "2026-08-14"},
		"overview-2526-fy":      {fy2526, "fy", "", ""},
		"sales-2627-fy":         {fy2627, "fy", "", ""},
		"sales-2526-fy":         {fy2526, "fy", "", ""},
		"sales-2627-custom":     {fy2627, "custom", "2026-06-28", "2026-08-14"},
		"money-2627-fy":         {fy2627, "fy", "", ""},
		"money-2526-fy":         {fy2526, "fy", "", ""},
		"inventory-2627":        {fy2627, "", "", ""},
		"purchase-2627-fy":      {fy2627, "fy", "", ""},
		"purchase-2627-month":   {fy2627, "month", "", ""},
		"purchase-2526-fy":      {fy2526, "fy", "", ""},
	}
	for key, c := range surfaces {
		switch key[0:4] {
		case "over":
			resp, err := svc.Overview(ctx, c.fyID, c.preset, c.from, c.to)
			if err != nil {
				t.Fatalf("%s: %v", key, err)
			}
			out[key] = resp
		case "sale":
			resp, err := svc.Sales(ctx, c.fyID, c.preset, c.from, c.to)
			if err != nil {
				t.Fatalf("%s: %v", key, err)
			}
			out[key] = resp
		case "mone":
			resp, err := svc.Money(ctx, c.fyID, c.preset, c.from, c.to)
			if err != nil {
				t.Fatalf("%s: %v", key, err)
			}
			out[key] = resp
		case "inve":
			resp, err := svc.Inventory(ctx, c.fyID, c.preset, c.from, c.to)
			if err != nil {
				t.Fatalf("%s: %v", key, err)
			}
			out[key] = resp
		case "purc":
			resp, err := svc.Purchase(ctx, c.fyID, c.preset, c.from, c.to)
			if err != nil {
				t.Fatalf("%s: %v", key, err)
			}
			out[key] = resp
		}
	}

	// The dashboard section reads (parity artifact for the progressive
	// architecture): one entry per section, current and historical year.
	type sectionCall struct {
		key      string
		response any
	}
	var calls []sectionCall
	appendSection := func(key string, fn func() (any, error)) {
		resp, err := fn()
		if err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		calls = append(calls, sectionCall{key, resp})
	}
	appendSection("dashboard-summary-2627", func() (any, error) { return svc.DashboardSummary(ctx, fy2627, "fy") })
	appendSection("dashboard-summary-2526", func() (any, error) { return svc.DashboardSummary(ctx, fy2526, "") })
	appendSection("dashboard-business-2627", func() (any, error) { return svc.DashboardBusinessActivity(ctx, fy2627, "fy", "business") })
	appendSection("dashboard-payments-2627", func() (any, error) { return svc.DashboardBusinessActivity(ctx, fy2627, "fy", "payments") })
	appendSection("dashboard-payment-overview-sales-2627", func() (any, error) { return svc.DashboardPaymentOverview(ctx, fy2627, "fy", "sales") })
	appendSection("dashboard-payment-overview-purchases-2627", func() (any, error) { return svc.DashboardPaymentOverview(ctx, fy2627, "fy", "purchases") })
	appendSection("dashboard-payment-overview-sales-2526", func() (any, error) { return svc.DashboardPaymentOverview(ctx, fy2526, "", "sales") })
	appendSection("dashboard-stock-2627", func() (any, error) { return svc.DashboardStock(ctx, fy2627) })
	appendSection("dashboard-stock-2526", func() (any, error) { return svc.DashboardStock(ctx, fy2526) })
	appendSection("dashboard-recent-2627", func() (any, error) { return svc.DashboardRecentActivity(ctx, fy2627) })
	appendSection("dashboard-recent-2526", func() (any, error) { return svc.DashboardRecentActivity(ctx, fy2526) })
	for _, s := range calls {
		out[s.key] = s.response
	}

	out["_today"] = today

	data, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(goDir, "analytics.json"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Log("go-side analytics parity JSON complete")
}

func mustAnalyticsFY(t *testing.T, pool *database.Pool, start string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.financial_years WHERE start_date::text = $1`, start).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func connectAnalyticsPool(t *testing.T) *database.Pool {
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
	return pool
}
