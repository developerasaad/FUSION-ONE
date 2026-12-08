// Copyright (c) 2026 developerasaad
// All rights reserved.

// Pre-authentication transactions and OTP challenges: the server-side
// security-operation state machine behind the short-lived HttpOnly
// preauth cookie. The raw preauth token exists ONLY in the browser
// cookie; the database stores its SHA-256 digest (the same proven design
// as app_sessions). A preauth token grants ZERO application permissions —
// it never authenticates a business endpoint and is never upgraded into
// a session; a completed MFA verification consumes the transaction and
// mints a completely independent app_session.
//
// EMAIL-ONLY MODEL (0073): every destination is the exact email the
// server resolved from authoritative state — the browser never selects
// a transport or a destination. auth_challenges.destination binds the
// code to that exact address (the masked column is display-only), and
// verification revalidates the binding.
//
// TRANSACTION-SCOPED OWNERSHIP PROOF: auth_transactions carry
// verified_destination + verified_at — the exact email proven INSIDE
// this transaction. First-password creation is authorized by that proof
// alone; a fresh transaction never inherits another transaction's proof.
//
// ONE LIVE TRANSACTION PER (user, purpose): the partial unique index
// auth_transactions_one_live is the database authority; concurrent
// creates serialize through it (the loser cancels the rival and retries
// once — createPreauthTxn).
//
// Challenge lifecycle: at most ONE active challenge per transaction (a
// partial unique index enforces it) and the challenge owns ONE code —
// derived deterministically from the challenge id (HMAC-SHA256 with the
// backend-only key), recomputable for re-delivery but never stored in
// any form. A NEW code is minted only when the current challenge is
// unusable (expired, exhausted, superseded) or none exists; its expiry
// is CAPPED by the transaction's remaining lifetime. Every delivery
// attempt is recorded in auth_challenge_deliveries (transport, exact +
// masked destination, provider message id, status — never the OTP);
// challenge verification never depends on delivery rows. The
// transaction-wide attempt budget (sum of burned attempts across every
// challenge of the transaction) bounds the total guess surface however
// many challenges are issued.
//
// COOLDOWN: the 45-second resend cooldown is measured from the
// transaction's latest delivery attempt AND across the user's recent
// transactions (max delivery attempt within the window) — repeatedly
// opening a new transaction never resets the sending cadence.
//
// Lock order (single consistent sequence — deadlocks are impossible):
// auth_transactions row → auth_challenges row → users row →
// app_sessions row.
package authentication

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// preauthTxn is a resolved auth_transactions row.
type preauthTxn struct {
	ID                  string
	UserID              string
	Purpose             string
	PasswordVerifiedAt  *time.Time // when the password was proven inside this transaction
	SendsUsed           int
	ExpiresAt           time.Time
	CompletedAt         sql.NullTime
	CancelledAt         sql.NullTime
	PendingDestination  *string // email-change transactions: the NEW address awaiting proof
	VerifiedDestination *string // the exact email proven inside THIS transaction
	VerifiedAt          *time.Time
	InitiatingSessionID *string // the application session that initiated this transaction
}

// authChallenge is an auth_challenges row.
type authChallenge struct {
	ID              string
	TransactionID   string
	Destination     *string // the exact email the code is bound to (NULL only pre-0073)
	DestinationMask string
	OTPMac          string
	ExpiresAt       time.Time
	Attempts        int
	MaxAttempts     int
	ConsumedAt      sql.NullTime
	SupersededAt    sql.NullTime
	DeliveryStatus  string
	CreatedAt       time.Time
}

// generatePreauthToken returns (rawToken, digest). The raw token exists
// only in the cookie.
func generatePreauthToken() (string, string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	raw := hex.EncodeToString(buf)
	return raw, preauthDigest(raw), nil
}

func preauthDigest(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// canonicalUUID formats 32 hex characters into PostgreSQL's canonical
// dashed UUID form (8-4-4-4-12, lowercase) so a client-generated id and
// the same id read back from a uuid column are byte-identical.
func canonicalUUID(hex32 string) string {
	if len(hex32) != 32 {
		return hex32
	}
	return hex32[0:8] + "-" + hex32[8:12] + "-" + hex32[12:16] + "-" + hex32[16:20] + "-" + hex32[20:32]
}

// errPreauthInvalid is the uniform fail-closed preauth error (expired,
// unknown, completed, cancelled — indistinguishable by design).
var errPreauthInvalid = apperrors.New("PREAUTH_INVALID", 401, apperrors.CategoryAuthentication,
	"This security operation has expired or is no longer valid. Start again.")

// errChallengeInvalid is the uniform wrong/expired/exhausted-code error.
var errChallengeInvalid = apperrors.New("OTP_INVALID", 400, apperrors.CategoryAuthentication,
	"That code is incorrect or has expired. Request a new code and try again.")

// errAttemptLimit is the aggregate transaction-wide guess-budget error.
var errAttemptLimit = apperrors.New("OTP_ATTEMPT_LIMIT", 429, apperrors.CategoryAuthentication,
	"Too many incorrect codes. Start again.").WithRetryable(true)

// errTxnConflict is the bounded concurrent-creation outcome: a rival
// transaction for the same (user, purpose) won the one-live invariant.
// The caller restarts (the rival was cancelled on the retry).
var errTxnConflict = apperrors.New("OTP_TXN_CONFLICT", 409, apperrors.CategoryAuthentication,
	"Another security operation was started. Start again.")

// createPreauthTxn opens a new pre-auth transaction and returns the raw
// cookie token. The database's auth_transactions_one_live partial unique
// index enforces the one-live-per-(user, purpose) invariant; the
// cancel-then-insert pair below keeps the invariant pleasant (a fresh
// attempt supersedes the old browser state) while the index arbitrates
// the race: a concurrent create that loses the insert cancels the rival
// and retries ONCE (the loser of the second round surfaces a conflict).
// initiatingSessionID binds step_up / email_change transactions to the
// application session that started them ("" for browser-cookie flows).
func (s *Service) createPreauthTxn(ctx context.Context, userID, purpose, ip, userAgent, initiatingSessionID string) (string, *preauthTxn, error) {
	raw, digest, err := generatePreauthToken()
	if err != nil {
		return "", nil, apperrors.InternalError().WithCause(err)
	}
	txn, err := s.insertPreauthTxn(ctx, userID, purpose, digest, ip, userAgent, initiatingSessionID)
	if isUniqueViolation(err) {
		// A rival live transaction won the one-live index. Cancel it and
		// retry once; a second conflict means sustained concurrency — the
		// caller restarts.
		if _, cancelErr := s.cancelLiveTxns(ctx, userID, purpose, "superseded"); cancelErr != nil {
			return "", nil, cancelErr
		}
		txn, err = s.insertPreauthTxn(ctx, userID, purpose, digest, ip, userAgent, initiatingSessionID)
		if isUniqueViolation(err) {
			return "", nil, errTxnConflict
		}
	}
	if err != nil {
		return "", nil, apperrors.InternalError().WithCause(err)
	}
	return raw, txn, nil
}

func (s *Service) insertPreauthTxn(ctx context.Context, userID, purpose, digest, ip, userAgent, initiatingSessionID string) (*preauthTxn, error) {
	expires := time.Now().Add(s.otp.TransactionTTL)
	var txn preauthTxn
	err := s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET cancelled_at = now(), completion_reason = 'superseded', updated_at = now()
                         WHERE user_id = $1 AND purpose = $2
                           AND completed_at IS NULL AND cancelled_at IS NULL`,
			userID, purpose); err != nil {
			return err
		}
		var sessionID any
		if initiatingSessionID != "" {
			sessionID = initiatingSessionID
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.auth_transactions (user_id, purpose, token_digest, expires_at,
                                                              requester_ip, user_agent, initiating_session_id)
                        VALUES ($1, $2, $3, $4, $5, $6, $7)
                        RETURNING id, user_id, purpose, expires_at`,
			userID, purpose, digest, expires, ip, userAgent, sessionID).
			Scan(&txn.ID, &txn.UserID, &txn.Purpose, &txn.ExpiresAt)
	})
	if err != nil {
		return nil, err
	}
	return &txn, nil
}

// cancelLiveTxns cancels the user's live transactions of one purpose
// (outside any caller transaction) and reports how many were cancelled.
func (s *Service) cancelLiveTxns(ctx context.Context, userID, purpose, reason string) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
                UPDATE public.auth_transactions
                   SET cancelled_at = now(), completion_reason = $3, updated_at = now()
                 WHERE user_id = $1 AND purpose = $2
                   AND completed_at IS NULL AND cancelled_at IS NULL`,
		userID, purpose, reason)
	if err != nil {
		return 0, apperrors.InternalError().WithCause(err)
	}
	return tag.RowsAffected(), nil
}

// resolvePreauthTxn resolves the raw cookie token to a LIVE (unexpired,
// uncompleted, uncanceled) transaction of the expected purpose.
func (s *Service) resolvePreauthTxn(ctx context.Context, rawToken, expectedPurpose string) (*preauthTxn, error) {
	txn, err := s.resolvePreauthTxnAny(ctx, rawToken)
	if err != nil {
		return nil, err
	}
	if txn.Purpose != expectedPurpose {
		return nil, errPreauthInvalid
	}
	return txn, nil
}

func scanPreauthTxn(row pgx.Row) (*preauthTxn, error) {
	var txn preauthTxn
	err := row.Scan(&txn.ID, &txn.UserID, &txn.Purpose, &txn.PasswordVerifiedAt, &txn.SendsUsed,
		&txn.ExpiresAt, &txn.CompletedAt, &txn.CancelledAt, &txn.PendingDestination,
		&txn.VerifiedDestination, &txn.VerifiedAt, &txn.InitiatingSessionID)
	if err != nil {
		return nil, err
	}
	return &txn, nil
}

// resolvePreauthTxnAny resolves a live transaction of any purpose.
func (s *Service) resolvePreauthTxnAny(ctx context.Context, rawToken string) (*preauthTxn, error) {
	txn, err := scanPreauthTxn(s.pool.QueryRow(ctx, `
                SELECT id, user_id, purpose, password_verified_at, sends_used, expires_at,
                       completed_at, cancelled_at, pending_destination,
                       verified_destination, verified_at, initiating_session_id
                  FROM public.auth_transactions
                 WHERE token_digest = $1`, preauthDigest(rawToken)))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errPreauthInvalid
	}
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	if txn.CompletedAt.Valid || txn.CancelledAt.Valid || !time.Now().Before(txn.ExpiresAt) {
		return nil, errPreauthInvalid
	}
	return txn, nil
}

// markPasswordVerified records the password proof (with its time) inside
// the transaction — the login flow verifies the password BEFORE the OTP
// step. Password recovery transactions never set it: proving email
// ownership is a DIFFERENT proof from knowing the password.
func (s *Service) markPasswordVerified(ctx context.Context, txnID string) error {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.auth_transactions
                   SET password_verified_at = now(), updated_at = now()
                 WHERE id = $1 AND completed_at IS NULL AND cancelled_at IS NULL`, txnID)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	return nil
}

// activeChallenge loads the transaction's single active challenge.
func (s *Service) activeChallenge(ctx context.Context, txnID string) (*authChallenge, error) {
	var ch authChallenge
	err := s.pool.QueryRow(ctx, `
                SELECT id, transaction_id, destination, destination_masked, otp_mac,
                       expires_at, attempts, max_attempts, consumed_at, superseded_at,
                       delivery_status, created_at
                  FROM public.auth_challenges
                 WHERE transaction_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL`,
		txnID).Scan(
		&ch.ID, &ch.TransactionID, &ch.Destination, &ch.DestinationMask, &ch.OTPMac,
		&ch.ExpiresAt, &ch.Attempts, &ch.MaxAttempts, &ch.ConsumedAt, &ch.SupersededAt,
		&ch.DeliveryStatus, &ch.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	return &ch, nil
}

// deliverCode delivers the transaction's CURRENT code to the exact
// destination the server resolved: if a USABLE active challenge exists
// (unexpired, unexhausted), the SAME code is re-delivered — only the
// delivery counter advances. If the active challenge is UNUSABLE
// (expired or exhausted) or none exists, a NEW challenge is minted (a
// fresh derived code, fresh expiry CAPPED by the transaction's
// remaining lifetime, fresh attempt allowance — bounded by the
// transaction-wide attempt budget) after superseding the unusable row.
//
// COORDINATION — the durable three-phase reservation (multi-instance
// safe; no process-local mutex is load-bearing):
//
//	Phase A — RESERVE (one short transaction): revalidate the
//	transaction under its authoritative lock, re-check budget and
//	cooldown (the transaction's own AND the user's cross-transaction
//	cadence) under the lock, supersede the outgoing challenge when
//	minting fresh, insert the challenge (delivery_status='sending'),
//	insert the delivery-attempt row (status='sending', attempted_at=now()
//	— the durable cooldown marker a concurrent Phase A reads), and
//	increment sends_used. COMMIT. No external call ever runs inside.
//
//	Phase B — DELIVER (no locks held): the synchronous provider send of
//	the derived code, with the delivery-intent identity as the provider
//	idempotency key.
//
//	Phase C — FINALIZE (one short transaction): record the outcome —
//	challenge delivery_status + provider acceptance id, delivery row
//	status + accepted_at, or the safe failure classification on a failed
//	send.
//
// Crash between phases leaves a 'sending' row whose attempted_at still
// enforces the cooldown; the stale-row sweep in Phase A classifies rows
// that can no longer be resolving (older than twice the send timeout).
// The transaction never becomes unusable: a failed or unresolved
// delivery leaves the challenge ACTIVE and re-deliverable after the
// cooldown, exactly as before.
func (s *Service) deliverCode(ctx context.Context, txn *preauthTxn, destination string) (*authChallenge, error) {
	destinationMasked := maskedEmail(destination)

	// ── Phase A: the durable reservation ───────────────────────────────
	var (
		code          string
		challengeID   string
		deliveryID    string
		expiryMinutes int
	)
	err := s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		// Sweep delivery rows stuck 'sending' past any possible send
		// resolution (a crashed worker's unresolved outcome) so telemetry
		// converges; the cooldown already held via attempted_at.
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_challenge_deliveries
                           SET status = 'failed', failure = 'send_unresolved'
                         WHERE status = 'sending'
                           AND attempted_at < now() - ($1::int * interval '1 second')`, int(2*otpDeliveryTimeout/time.Second)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_challenges c
                           SET delivery_status = 'failed'
                         WHERE c.delivery_status = 'sending'
                           AND NOT EXISTS (
                               SELECT 1 FROM public.auth_challenge_deliveries d
                                WHERE d.challenge_id = c.id AND d.status = 'sending')`); err != nil {
			return err
		}

		// Revalidate the transaction under the authoritative lock: a
		// transaction resolved before the lock may have become cancelled,
		// completed or expired before this protected operation.
		var (
			sends     int
			expiresAt time.Time
			completed sql.NullTime
			cancelled sql.NullTime
		)
		if err := tx.QueryRow(ctx, `
                        SELECT sends_used, expires_at, completed_at, cancelled_at
                          FROM public.auth_transactions
                         WHERE id = $1 FOR UPDATE`, txn.ID).Scan(&sends, &expiresAt, &completed, &cancelled); err != nil {
			return err
		}
		if completed.Valid || cancelled.Valid || !time.Now().Before(expiresAt) {
			return errPreauthInvalid
		}
		txn.ExpiresAt = expiresAt
		if sends >= s.otp.MaxSendsPerTxn {
			return apperrors.New("OTP_SEND_LIMIT", 429, apperrors.CategoryAuthentication,
				"Too many codes requested. Start again.").WithRetryable(true)
		}

		// Serialize the user's reservation decisions across EVERY transaction
		// (transaction-local row locks do not serialize two different live
		// transactions of the same user): the cross-transaction cooldown below
		// then reads authoritative state, not an advisory race window. The
		// lock is taken AFTER the transaction row (the canonical order) and
		// released with this transaction.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, txn.UserID); err != nil {
			return err
		}

		// Cooldown under the lock — BOTH scopes:
		//   1. the transaction's latest delivery attempt (ANY challenge,
		//      INCLUDING just-reserved 'sending' rows);
		//   2. the USER's cross-transaction cadence: opening a new
		//      transaction never resets the sending pace.
		// A concurrent send loses HERE, before any email leaves the machine.
		var lastDelivery sql.NullTime
		if err := tx.QueryRow(ctx, `
                        SELECT max(d.attempted_at)
                          FROM public.auth_challenge_deliveries d
                          JOIN public.auth_challenges c ON c.id = d.challenge_id
                         WHERE c.transaction_id = $1`, txn.ID).Scan(&lastDelivery); err != nil {
			return err
		}
		if lastDelivery.Valid && time.Since(lastDelivery.Time) < s.otp.ResendCooldown {
			return apperrors.New("OTP_RESEND_COOLDOWN", 429, apperrors.CategoryAuthentication,
				"Please wait before requesting another code.").WithRetryable(true)
		}
		var userLastDelivery sql.NullTime
		if err := tx.QueryRow(ctx, `
                        SELECT max(d.attempted_at)
                          FROM public.auth_challenge_deliveries d
                          JOIN public.auth_challenges c ON c.id = d.challenge_id
                          JOIN public.auth_transactions t ON t.id = c.transaction_id
                         WHERE t.user_id = $1
                           AND d.attempted_at > now() - ($2::int * interval '1 second')`,
			txn.UserID, int(s.otp.ResendCooldown/time.Second)).Scan(&userLastDelivery); err != nil {
			return err
		}
		if userLastDelivery.Valid {
			return apperrors.New("OTP_RESEND_COOLDOWN", 429, apperrors.CategoryAuthentication,
				"Please wait before requesting another code.").WithRetryable(true)
		}

		// Transaction-wide attempt budget: the total guesses available
		// across every challenge of this transaction are bounded here —
		// however many challenges are issued, the sum of burned attempts
		// never exceeds MaxAttemptsPerTxn plus the current challenge's
		// remaining allowance.
		var totalAttempts sql.NullInt64
		if err := tx.QueryRow(ctx, `
                        SELECT coalesce(sum(attempts), 0) FROM public.auth_challenges
                         WHERE transaction_id = $1`, txn.ID).Scan(&totalAttempts); err != nil {
			return err
		}
		if totalAttempts.Valid && int(totalAttempts.Int64) >= s.otp.MaxAttemptsPerTxn {
			return errAttemptLimit
		}

		// Resolve the live challenge under the lock (a concurrent
		// consumer/superseder changed nothing underneath us — we hold the
		// transaction lock).
		var liveID string
		var liveExpiresAt time.Time
		var liveAttempts, liveMaxAttempts int
		err := tx.QueryRow(ctx, `
                        SELECT id, expires_at, attempts, max_attempts
                          FROM public.auth_challenges
                         WHERE transaction_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL
                         FOR UPDATE`, txn.ID).Scan(&liveID, &liveExpiresAt, &liveAttempts, &liveMaxAttempts)
		if errors.Is(err, pgx.ErrNoRows) {
			liveID = ""
		} else if err != nil {
			return err
		}

		// The delivery-intent identity: one fresh UUID per individual send
		// intent (the provider idempotency key rides "otp:<id>"; the OTP
		// value and personal data never enter the key).
		idBuf := make([]byte, 16)
		if _, randErr := rand.Read(idBuf); randErr != nil {
			return apperrors.InternalError().WithCause(randErr)
		}
		deliveryID = canonicalUUID(hex.EncodeToString(idBuf))

		if liveID != "" && time.Now().Before(liveExpiresAt) && liveAttempts < liveMaxAttempts {
			// SAME code to the same exact destination: only the delivery
			// bookkeeping advances. Expiry, attempts, and the OTP itself are
			// untouched. The advertised expiry reflects the ACTUAL remaining
			// validity — never a fresh lifetime for an aging code.
			challengeID = liveID
			code = s.mac.DeriveCode(liveID)
			remaining := time.Until(liveExpiresAt)
			// Round-to-nearest-minute: a sub-minute remainder advertises
			// 1 minute (never 0 — the code is still usable); the
			// overstatement is bounded by one minute.
			expiryMinutes = int(remaining.Round(time.Minute) / time.Minute)
			if remaining > 0 && expiryMinutes < 1 {
				expiryMinutes = 1
			}
			if _, err := tx.Exec(ctx, `
                                UPDATE public.auth_challenges
                                   SET destination = $2, destination_masked = $3, delivery_status = 'sending'
                                 WHERE id = $1`, liveID, destination, destinationMasked); err != nil {
				return err
			}
		} else {
			// A NEW challenge is minted: supersede the unusable active row
			// first, then insert. The id is formatted in PostgreSQL's
			// canonical dashed UUID form: the value read back from the uuid
			// column must be BYTE-IDENTICAL to the value the MAC was
			// computed over (the challenge id is the MAC context — an
			// undashed hex string would come back dashed and every
			// verification would fail). The expiry is CAPPED by the
			// transaction's remaining lifetime (never advertises validity
			// the transaction cannot deliver).
			if liveID != "" {
				if _, err := tx.Exec(ctx, `
                                        UPDATE public.auth_challenges SET superseded_at = now()
                                         WHERE transaction_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL`,
					txn.ID); err != nil {
					return err
				}
			}
			buf := make([]byte, 16)
			if _, randErr := rand.Read(buf); randErr != nil {
				return apperrors.InternalError().WithCause(randErr)
			}
			challengeID = canonicalUUID(hex.EncodeToString(buf))
			code = s.mac.DeriveCode(challengeID)
			challengeExpiry := time.Now().Add(s.otp.CodeLifetime)
			if txn.ExpiresAt.Before(challengeExpiry) {
				challengeExpiry = txn.ExpiresAt
			}
			expiryMinutes = int(time.Until(challengeExpiry).Round(time.Minute) / time.Minute)
			if expiryMinutes < 1 {
				expiryMinutes = 1
			}
			otpMac := s.mac.MAC(challengeID, code)
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.auth_challenges
                                        (id, transaction_id, channel, destination, destination_masked, otp_mac,
                                         expires_at, max_attempts, delivery_status)
                                VALUES ($1, $2, 'email', $3, $4, $5, $6, $7, 'sending')`,
				challengeID, txn.ID, destination, destinationMasked, otpMac,
				challengeExpiry, s.otp.MaxAttempts); err != nil {
				return err
			}
		}

		// The durable delivery reservation (cooldown marker + telemetry).
		if _, err := tx.Exec(ctx, `
                        INSERT INTO public.auth_challenge_deliveries
                                (id, challenge_id, transport, destination_masked, attempted_at, status)
                        VALUES ($1, $2, 'email', $3, now(), 'sending')`,
			deliveryID, challengeID, destinationMasked); err != nil {
			return err
		}
		// The send budget is consumed by the RESERVATION — a concurrent
		// request can never bypass the limit.
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET sends_used = sends_used + 1, updated_at = now()
                         WHERE id = $1`, txn.ID); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		if apperrors.As(err) != nil {
			return nil, err
		}
		return nil, apperrors.InternalError().WithCause(err)
	}

	// ── Phase B: the external delivery (no locks, no open transaction) ──
	purpose := purposeLabel(txn.Purpose)
	providerMessageID, deliveryErr := s.deliverOTP(ctx, txn, destination, code, purpose, expiryMinutes, deliveryID)

	// ── Phase C: the durable outcome ───────────────────────────────────
	if deliveryErr != nil {
		s.finalizeOTPDelivery(ctx, deliveryID, challengeID, "", deliveryErr)
		return nil, deliveryErr
	}
	s.finalizeOTPDelivery(ctx, deliveryID, challengeID, providerMessageID, nil)

	var ch authChallenge
	if err := s.pool.QueryRow(ctx, `
                SELECT id, transaction_id, destination, destination_masked, otp_mac,
                       expires_at, attempts, max_attempts, consumed_at, superseded_at,
                       delivery_status, created_at
                  FROM public.auth_challenges WHERE id = $1`, challengeID).
		Scan(&ch.ID, &ch.TransactionID, &ch.Destination, &ch.DestinationMask, &ch.OTPMac,
			&ch.ExpiresAt, &ch.Attempts, &ch.MaxAttempts, &ch.ConsumedAt, &ch.SupersededAt,
			&ch.DeliveryStatus, &ch.CreatedAt); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	return &ch, nil
}

// finalizeOTPDelivery records the durable outcome of one reserved send
// (Phase C): the delivery row's status/acceptance id and the challenge's
// delivery telemetry — never the OTP, never provider text. Best-effort:
// the outcome error is already being returned to the caller; a failed
// telemetry write logs and never fails the already-decided send.
func (s *Service) finalizeOTPDelivery(ctx context.Context, deliveryID, challengeID, providerMessageID string, deliveryErr error) {
	status := "sent"
	classification := ""
	if deliveryErr != nil {
		status = "failed"
		classification = deliveryFailureClass(deliveryErr)
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	if _, err := s.pool.Exec(writeCtx, `
                UPDATE public.auth_challenge_deliveries
                   SET status = $2,
                       accepted_at = CASE WHEN $2 = 'sent' THEN now() ELSE accepted_at END,
                       provider_message_id = $3,
                       failure = NULLIF($4, '')
                 WHERE id = $1`,
		deliveryID, status, nullIfEmpty(providerMessageID), classification); err != nil {
		s.log.Warn("delivery finalization write failed", "cause", err.Error())
	}
	// The challenge telemetry update is guarded to the still-'sending'
	// generation: a slow finalizer for an older send can never overwrite a
	// newer delivery's fresher status.
	if _, err := s.pool.Exec(writeCtx, `
                UPDATE public.auth_challenges
                   SET delivery_status = $2,
                       delivered_at = CASE WHEN $2 = 'sent' THEN now() ELSE delivered_at END,
                       provider_message_id = $3
                 WHERE id = $1 AND consumed_at IS NULL AND superseded_at IS NULL
                   AND delivery_status = 'sending'`,
		challengeID, status, nullIfEmpty(providerMessageID)); err != nil {
		s.log.Warn("challenge delivery telemetry write failed", "cause", err.Error())
	}
}

// deliveryFailureClass maps a delivery error to the safe failure
// classification stored in telemetry (never provider text).
func deliveryFailureClass(cause error) string {
	if appErr := apperrors.As(cause); appErr != nil {
		switch appErr.Code {
		case "OTP_DELIVERY_UNAVAILABLE":
			return "unavailable"
		case "EMAIL_SENDER_UNAVAILABLE", "EMAIL_SENDER_RATE_LIMITED", "EMAIL_SENDER_QUOTA":
			return "unavailable"
		case "EMAIL_SENDER_REJECTED":
			return "rejected"
		}
	}
	return "provider_error"
}

// lastDeliveryAt reads the timestamp of the transaction's most recent
// delivery attempt (any challenge).
func (s *Service) lastDeliveryAt(ctx context.Context, txnID string) (time.Time, bool, error) {
	var last sql.NullTime
	err := s.pool.QueryRow(ctx, `
                SELECT max(d.attempted_at)
                  FROM public.auth_challenge_deliveries d
                  JOIN public.auth_challenges c ON c.id = d.challenge_id
                 WHERE c.transaction_id = $1`, txnID).Scan(&last)
	if err != nil {
		return time.Time{}, false, apperrors.InternalError().WithCause(err)
	}
	return last.Time, last.Valid, nil
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}

// consumeChallengeTx is the ATOMIC proof-consumption engine (the
// refactor of the old verifyChallenge boundary): successful proof
// consumption is coordinated with the operation it authorizes — the
// protected mutation runs INSIDE the same database transaction, and a
// failure of the protected mutation rolls the consumption back.
//
// Under the transaction row's authoritative lock it:
//  1. revalidates the transaction (completed / cancelled / expired
//     fail closed);
//  2. loads the single active challenge FOR UPDATE;
//  3. revalidates the challenge: expiry, per-challenge attempts, and
//     the EXACT destination binding (expectedDestination is the
//     authoritative destination the calling flow re-resolved — a
//     mismatched or missing binding fails closed);
//  4. enforces the AGGREGATE attempt budget (sum of burned attempts
//     across every challenge of the transaction) — at EVERY
//     verification, not only at delivery reservation;
//  5. verifies the code in constant time.
//
// A WRONG code burns exactly one attempt and COMMITS (the budget
// actually depletes — returning the error from inside the closure would
// roll the increment back and give an attacker unbounded guesses); only
// genuine database errors roll back. An EMPTY submission is rejected
// before any database work and burns NOTHING.
//
// A CORRECT code consumes the challenge, runs the protected mutation,
// and — when keepOpen is false — completes the transaction, all inside
// ONE database transaction. keepOpen is the onboarding-verification
// continuation: the proof is RECORDED on the transaction
// (verified_destination + verified_at) and the transaction stays live
// for the password step it now authorizes.
//
// The outcome error (wrong/expired/exhausted/no-challenge) is returned
// as outcomeErr AFTER the commit, exactly like the old boundary — the
// caller distinguishes it from database failure, and the attempt
// accounting remains correct.
func (s *Service) consumeChallengeTx(ctx context.Context, txn *preauthTxn, code, expectedDestination string, keepOpen bool, protected func(tx pgx.Tx, ch *authChallenge) error) (*authChallenge, error) {
	if code == "" {
		return nil, errChallengeInvalid
	}
	var consumed *authChallenge
	var outcomeErr error
	err := s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		// Lock the transaction row: concurrent verifications of the same
		// transaction serialize here; the state is revalidated under the
		// authoritative lock.
		var (
			completed sql.NullTime
			cancelled sql.NullTime
			expiresAt time.Time
		)
		if err := tx.QueryRow(ctx, `
                        SELECT completed_at, cancelled_at, expires_at
                          FROM public.auth_transactions
                         WHERE id = $1 FOR UPDATE`, txn.ID).Scan(&completed, &cancelled, &expiresAt); err != nil {
			return err
		}
		if completed.Valid || cancelled.Valid || !time.Now().Before(expiresAt) {
			outcomeErr = errPreauthInvalid
			return nil
		}

		var ch authChallenge
		err := tx.QueryRow(ctx, `
                        SELECT id, transaction_id, destination, destination_masked, otp_mac,
                               expires_at, attempts, max_attempts, consumed_at, superseded_at,
                               delivery_status, created_at
                          FROM public.auth_challenges
                         WHERE transaction_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL
                         FOR UPDATE`,
			txn.ID).Scan(
			&ch.ID, &ch.TransactionID, &ch.Destination, &ch.DestinationMask, &ch.OTPMac,
			&ch.ExpiresAt, &ch.Attempts, &ch.MaxAttempts, &ch.ConsumedAt, &ch.SupersededAt,
			&ch.DeliveryStatus, &ch.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			outcomeErr = errChallengeInvalid
			return nil
		}
		if err != nil {
			return err
		}
		if !time.Now().Before(ch.ExpiresAt) || ch.Attempts >= ch.MaxAttempts {
			outcomeErr = errChallengeInvalid
			return nil
		}
		// The exact destination binding: the challenge must be bound to
		// the destination the calling flow re-resolved from authoritative
		// state (the masked column is display-only and never authoritative).
		if ch.Destination == nil || *ch.Destination != expectedDestination {
			outcomeErr = errPreauthInvalid
			return nil
		}
		// The AGGREGATE attempt budget at EVERY verification (under the
		// transaction lock — authoritative, committed durably).
		var totalAttempts sql.NullInt64
		if err := tx.QueryRow(ctx, `
                        SELECT coalesce(sum(attempts), 0) FROM public.auth_challenges
                         WHERE transaction_id = $1`, txn.ID).Scan(&totalAttempts); err != nil {
			return err
		}
		if totalAttempts.Valid && int(totalAttempts.Int64) >= s.otp.MaxAttemptsPerTxn {
			outcomeErr = errAttemptLimit
			return nil
		}

		if !s.mac.Equal(ch.ID, code, ch.OTPMac) {
			// Wrong code: burn one attempt — the transaction COMMITS the
			// burn (returning the error here would roll it back).
			if _, err := tx.Exec(ctx, `
                                UPDATE public.auth_challenges SET attempts = attempts + 1 WHERE id = $1`, ch.ID); err != nil {
				return err
			}
			outcomeErr = errChallengeInvalid
			return nil
		}
		// Correct code: consume the challenge, run the protected mutation
		// (atomic with the consumption), and complete the transaction for
		// terminal flows — all inside this database transaction.
		tag, err := tx.Exec(ctx, `
                        UPDATE public.auth_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, ch.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			outcomeErr = errChallengeInvalid
			return nil
		}
		if protected != nil {
			if err := protected(tx, &ch); err != nil {
				return err // rolls the consumption back with the mutation
			}
		}
		if !keepOpen {
			tag, err = tx.Exec(ctx, `
                                UPDATE public.auth_transactions
                                   SET completed_at = now(), updated_at = now()
                                 WHERE id = $1 AND completed_at IS NULL AND cancelled_at IS NULL`, txn.ID)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				outcomeErr = errPreauthInvalid
				return nil
			}
		}
		consumed = &ch
		return nil
	})
	if err != nil {
		if apperrors.As(err) != nil {
			return nil, err
		}
		return nil, apperrors.InternalError().WithCause(err)
	}
	return consumed, outcomeErr
}

// cancelLiveTxnsTx cancels the user's live transactions inside a caller
// transaction (the invalidation half of every protected mutation). The
// excluded transaction (the one being completed right now) survives.
func cancelLiveTxnsTx(ctx context.Context, tx pgx.Tx, userID, excludeTxnID, reason string) error {
	_, err := tx.Exec(ctx, `
                UPDATE public.auth_transactions
                   SET cancelled_at = now(), completion_reason = $3, updated_at = now()
                 WHERE user_id = $1
                   AND completed_at IS NULL AND cancelled_at IS NULL
                   AND id <> $2`,
		userID, excludeTxnID, reason)
	return err
}

// cancelUserLiveTxns (pool-level, outside any caller transaction) cancels
// every live authentication transaction of the user — the invalidation
// that follows a password change.
func (s *Service) cancelUserLiveTxns(ctx context.Context, userID, reason string) error {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.auth_transactions
                   SET cancelled_at = now(), completion_reason = $2, updated_at = now()
                 WHERE user_id = $1 AND completed_at IS NULL AND cancelled_at IS NULL`,
		userID, reason)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	return nil
}

// cleanupExpiredAuthTxns is the idempotent retention sweep (terminal and
// long-expired rows). Called opportunistically by the runtime — no
// scheduler infrastructure.
func (s *Service) cleanupExpiredAuthTxns(ctx context.Context) {
	if _, err := s.pool.Exec(ctx, `SELECT public.cleanup_auth_transactions(now() - interval '1 day')`); err != nil {
		s.log.Warn("authentication retention sweep failed (will retry on the next trigger)", "cause", err.Error())
	}
}
