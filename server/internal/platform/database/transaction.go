// Copyright (c) 2026 developerasaad
// All rights reserved.

package database

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// WithTransaction runs fn inside a database transaction. Any error returned
// by fn (or a transaction-level failure) rolls the transaction back.
func (p *Pool) WithTransaction(ctx context.Context, fn func(tx pgx.Tx) error) error {
	tx, err := p.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback(ctx)
		}
	}()
	if err = fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// WithUserTransaction runs fn inside a database transaction with the
// authenticated application user established as transaction-local context
// (app.user_id). PostgreSQL-side authorization guards (for example
// private.require_app_permission) resolve the actor from this context, so
// the identity can never leak across pooled connections.
func (p *Pool) WithUserTransaction(ctx context.Context, userID string, fn func(tx pgx.Tx) error) error {
	if userID == "" {
		return fmt.Errorf("WithUserTransaction requires a user id")
	}
	return p.WithTransaction(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT set_config('app.user_id', $1, true)", userID); err != nil {
			return fmt.Errorf("establish app.user_id: %w", err)
		}
		return fn(tx)
	})
}

// WithUserRead runs the read-only user-scoped pattern in ONE network
// round trip: BEGIN, set_config('app.user_id'), the caller's read query,
// and COMMIT, pipelined as a single pgx batch. Semantically identical to
// WithUserTransaction for reads (the transaction-local app.user_id is
// established before the query executes and reverts at COMMIT, so RLS
// policies and transaction-local guards resolve exactly the same actor)
// — without the 3 extra network round trips the explicit
// begin/execute/commit protocol costs on every alerts badge read.
//
// The batch is all-or-nothing on the wire: pgx pipelines the four
// statements in one round trip. A failed read aborts the implicit
// transaction (the trailing COMMIT then rolls back, as COMMIT in an
// aborted transaction does); the caller sees the read's error.
func (p *Pool) WithUserRead(ctx context.Context, userID string, sql string, args []any, scan func(rows pgx.Rows) error) error {
	if userID == "" {
		return fmt.Errorf("WithUserRead requires a user id")
	}
	batch := &pgx.Batch{}
	batch.Queue("BEGIN")
	batch.Queue("SELECT set_config('app.user_id', $1, true)", userID)
	batch.Queue(sql, args...)
	batch.Queue("COMMIT")

	results := p.SendBatch(ctx, batch)
	defer results.Close()

	if _, err := results.Exec(); err != nil { // BEGIN
		return err
	}
	// set_config returns its new value — the batch result must be read as
	// a row (reading it as an Exec result would misalign the pipeline).
	var applied string
	if err := results.QueryRow().Scan(&applied); err != nil {
		return fmt.Errorf("establish app.user_id: %w", err)
	}
	if applied != userID {
		return fmt.Errorf("establish app.user_id: unexpected set_config result")
	}
	rows, err := results.Query() // the read
	if err != nil {
		return err
	}
	if err := scan(rows); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if _, err := results.Exec(); err != nil { // COMMIT
		return err
	}
	return nil
}
