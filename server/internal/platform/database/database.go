// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package database owns the PostgreSQL connection pool and the startup
// schema compatibility check.
//
// The server uses one appropriately bounded primary pool for normal
// operations. Dedicated connections (for example PostgreSQL LISTEN) are
// created separately where protocol behavior requires them. The server
// never creates or migrates schema: it consumes an already-migrated
// database and fails startup clearly when the schema is outdated.
package database

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// Pool wraps the primary pgx connection pool with conservative sizing for
// the small-VM production target.
type Pool struct {
	*pgxpool.Pool
}

// PoolLimits describes the bounded pool configuration.
type PoolLimits struct {
	MaxConns        int32
	MinConns        int32
	MaxConnLifetime time.Duration
	MaxConnIdle     time.Duration
	HealthCheck     time.Duration
}

// DefaultLimits is the conservative default pool sizing for the production
// target (small Google Cloud VM).
func DefaultLimits() PoolLimits {
	return PoolLimits{
		MaxConns:        8,
		MinConns:        1,
		MaxConnLifetime: 30 * time.Minute,
		MaxConnIdle:     5 * time.Minute,
		HealthCheck:     30 * time.Second,
	}
}

// Connect establishes the primary pool and verifies connectivity. The
// connection string must identify the least-privileged runtime role.
func Connect(ctx context.Context, databaseURL string) (*Pool, error) {
	limits := DefaultLimits()
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, apperrors.DatabaseUnavailable().
			WithMessage("The database connection string could not be parsed.").
			WithCause(fmt.Errorf("parse pool config: %w", err))
	}
	cfg.MaxConns = limits.MaxConns
	cfg.MinConns = limits.MinConns
	cfg.MaxConnLifetime = limits.MaxConnLifetime
	cfg.MaxConnIdleTime = limits.MaxConnIdle
	cfg.HealthCheckPeriod = limits.HealthCheck

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, apperrors.DatabaseUnavailable().
			WithMessage("The database connection pool could not be created.").
			WithCause(err)
	}

	pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, apperrors.DatabaseUnavailable().
			WithMessage("The database is not reachable.").
			WithCause(err)
	}
	return &Pool{Pool: pool}, nil
}

// Close releases the pool.
func (p *Pool) Close() {
	if p != nil && p.Pool != nil {
		p.Pool.Close()
	}
}
