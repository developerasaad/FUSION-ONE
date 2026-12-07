// Copyright (c) 2026 developerasaad
// All rights reserved.

// The baseline-quiescence wait: under `go test ./...` the writer suites
// (sales, purchases, payments, financial-year) run in parallel and
// transiently add rows beyond the seeded baseline; the read-only
// analytics and reports suites assert EXACT baseline values, so they wait
// for the writers to finish and clean up before their integration
// assertions run.
package analytics

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
)

// baselineTargets is the documented exact seeded baseline (the progress
// file's Last Verified State manifest).
var baselineTargets = map[string]int{
	"purchases": 8, "inventory": 12, "sales": 9, "proformas": 2,
	"trade_ins": 2, "accounts": 2, "modes": 2,
	"payments_in": 12, "payments_out": 5, "message_jobs": 0, "orphanLedger": 0,
}

func baselineCounts(ctx context.Context, pool *database.Pool) (map[string]int, error) {
	out := map[string]int{}
	queries := map[string]string{
		"purchases":    `SELECT count(*)::int FROM public.purchases`,
		"inventory":    `SELECT count(*)::int FROM public.inventory_items`,
		"sales":        `SELECT count(*)::int FROM public.sales`,
		"proformas":    `SELECT count(*)::int FROM public.proforma_invoices`,
		"trade_ins":    `SELECT count(*)::int FROM public.trade_ins`,
		"accounts":     `SELECT count(*)::int FROM public.bank_accounts`,
		"modes":        `SELECT count(*)::int FROM public.payment_modes`,
		"payments_in":  `SELECT count(*)::int FROM public.payments_in`,
		"payments_out": `SELECT count(*)::int FROM public.payments_out`,
		"message_jobs": `SELECT count(*)::int FROM public.message_jobs`,
		"orphanLedger": `SELECT count(*)::int FROM public.account_transactions at
                        WHERE at.reference_type IN ('payment_in','payment_out')
                          AND NOT EXISTS (SELECT 1 FROM public.payments_in pi WHERE pi.id = at.reference_id AND at.reference_type = 'payment_in')
                          AND NOT EXISTS (SELECT 1 FROM public.payments_out po WHERE po.id = at.reference_id AND at.reference_type = 'payment_out')`,
	}
	for key, query := range queries {
		var n int
		if err := pool.QueryRow(ctx, query).Scan(&n); err != nil {
			return nil, err
		}
		out[key] = n
	}
	return out, nil
}

func countsExact(counts map[string]int) bool {
	for key, want := range baselineTargets {
		if counts[key] != want {
			return false
		}
	}
	return true
}

// awaitBaseline waits (up to 30 minutes) for the exact baseline to hold
// STABLY across four consecutive polls — transient clean moments between
// writer fixtures do not satisfy it; only the writers finishing does. A
// failed poll (e.g. the shared session pooler's capacity limit under the
// parallel suite load) is NEVER quiescence — it keeps polling. A STABLE
// but NON-exact baseline (no writer is changing the counts) continues
// after a short confirmation window with a loud notice — the exact-value
// assertions then report their specifics honestly; waiting the full 30
// minutes for data that can never match the canonical manifest (e.g. the
// E2E-journey datasets, with the admin-DSN restore blocked) protects
// nothing. On timeout it returns the mismatched counts (the assertions
// then report specifics); on success it returns nil.
func awaitBaseline(pool *database.Pool) map[string]int {
	deadline := time.Now().Add(30 * time.Minute)
	stable := 0
	stableMismatch := 0
	var last, lastMismatch map[string]int
	for {
		counts, err := baselineCounts(context.Background(), pool)
		if err != nil {
			// Transient unavailability must not read as a stable baseline.
			stable = 0
			stableMismatch = 0
			if time.Now().After(deadline) {
				fmt.Println("ANALYTICS: baseline polls kept failing — continuing without quiescence:", err)
				return nil
			}
			time.Sleep(3 * time.Second)
			continue
		}
		last = counts
		if countsExact(last) {
			stable++
			stableMismatch = 0
			if stable >= 4 {
				return nil
			}
		} else {
			stable = 0
			if lastMismatch != nil && sameCounts(last, lastMismatch) {
				stableMismatch++
			} else {
				stableMismatch = 1
			}
			lastMismatch = last
			if stableMismatch >= 6 { // ~18s of an unchanged non-canonical baseline
				fmt.Println("ANALYTICS: baseline is STABLE but not the canonical manifest — continuing; counts:", last)
				fmt.Println("ANALYTICS: exact-baseline assertions will report their failures until the canonical restore is possible (admin DSN currently broken in this sandbox).")
				return last
			}
		}
		if time.Now().After(deadline) {
			return last
		}
		time.Sleep(3 * time.Second)
	}
}

// sameCounts reports whether two baseline snapshots are identical.
func sameCounts(a, b map[string]int) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if w, ok := b[k]; !ok || w != v {
			return false
		}
	}
	return true
}

func TestMain(m *testing.M) {
	// Wait for the concurrent writer packages to finish before the exact
	// baseline assertions run. A stable non-canonical baseline continues
	// with a loud notice (see awaitBaseline).
	env := config.ReadEnvFile("../../../.env")
	if url := env["SUPABASE_DB_URL"]; url != "" {
		if pool, err := database.Connect(context.Background(), url); err == nil {
			if leftover := awaitBaseline(pool); leftover != nil {
				fmt.Println("ANALYTICS: baseline is not the canonical manifest — the exact-value assertions below will report their failures; counts:", leftover)
			}
			pool.Close()
		}
	}
	os.Exit(m.Run())
}
