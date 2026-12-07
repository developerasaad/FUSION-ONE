// Copyright (c) 2026 developerasaad
// All rights reserved.

package database

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/config"
)

// TestProbeBatch pins the pgx batch semantics for the WithUserRead
// pattern (BEGIN + set_config + read + COMMIT in ONE round trip).
func TestProbeBatch(t *testing.T) {
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("no DSN")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	pool, err := Connect(ctx, env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	var a, b, c int
	err = pool.WithUserRead(ctx, "00000000-0000-0000-0000-000000000000", `
		SELECT 1::int, 2::int, 3::int`,
		nil, func(rows pgx.Rows) error {
			if !rows.Next() {
				return pgx.ErrNoRows
			}
			return rows.Scan(&a, &b, &c)
		})
	if err != nil {
		t.Fatalf("WithUserRead: %v", err)
	}
	if a != 1 || b != 2 || c != 3 {
		t.Fatalf("values = %d %d %d", a, b, c)
	}
}
