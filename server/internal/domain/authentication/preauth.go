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
// Challenge lifecycle (channel-agnostic by design): at most ONE active
// challenge per transaction (a partial unique index enforces it) and the
// challenge owns ONE code — the code is DETERMINISTICALLY DERIVED from
// the challenge id (HMAC-SHA256 with the backend-only key), so it is
// recomputable for re-delivery but is never stored in any form. A
// delivery through another verified transport re-delivers the SAME
// still-active code: no new challenge, no expiry reset, no attempt
// reset, no widened brute-force budget. A NEW code is minted only when
// the current challenge is unusable (expired, exhausted, superseded) or
// none exists. Every delivery attempt is recorded in
// auth_challenge_deliveries (transport, masked destination, provider
// message id, status — never the OTP); challenge verification never
// depends on delivery rows. Verification is race-safe (SELECT … FOR
// UPDATE serializes concurrent attempts, the atomic consume plus the
// transaction's completed_at guard allow exactly one session from one
// completed transaction). The transaction-wide attempt budget (sum of
// burned attempts across every challenge of the transaction) bounds the
// total guess surface however many challenges are issued.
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
	ID                 string
	UserID             string
	Purpose            string
	PasswordVerified   bool
	SendsUsed          int
	ExpiresAt          time.Time
	CompletedAt        sql.NullTime
	CancelledAt        sql.NullTime
	PendingDestination *string // contact-change transactions: the NEW contact awaiting proof
}

// authChallenge is an auth_challenges row.
type authChallenge struct {
	ID              string
	TransactionID   string
	Channel         string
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

// createPreauthTxn opens a new pre-auth transaction and returns the raw
// cookie token. Any earlier still-open transaction of the same purpose
// for the user is cancelled (one live operation per purpose).
func (s *Service) createPreauthTxn(ctx context.Context, userID, purpose, ip, userAgent string) (string, *preauthTxn, error) {
	raw, digest, err := generatePreauthToken()
	if err != nil {
		return "", nil, apperrors.InternalError().WithCause(err)
	}
	expires := time.Now().Add(s.otp.TransactionTTL)
	var txn preauthTxn
	err = s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		// Cancel earlier live transactions of the same purpose (a fresh
		// attempt supersedes the old browser state).
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET cancelled_at = now(), completion_reason = 'superseded', updated_at = now()
                         WHERE user_id = $1 AND purpose = $2
                           AND completed_at IS NULL AND cancelled_at IS NULL`,
			userID, purpose); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.auth_transactions (user_id, purpose, token_digest, expires_at, requester_ip, user_agent)
                        VALUES ($1, $2, $3, $4, $5, $6)
                        RETURNING id, user_id, purpose, expires_at`,
			userID, purpose, digest, expires, ip, userAgent).
			Scan(&txn.ID, &txn.UserID, &txn.Purpose, &txn.ExpiresAt)
	})
	if err != nil {
		return "", nil, apperrors.InternalError().WithCause(err)
	}
	txn.SendsUsed = 0
	return raw, &txn, nil
}

// resolvePreauthTxn resolves the raw cookie token to a LIVE (unexpired,
// uncompleted, uncanceled) transaction of the expected purpose.
func (s *Service) resolvePreauthTxn(ctx context.Context, rawToken, expectedPurpose string) (*preauthTxn, error) {
	var txn preauthTxn
	err := s.pool.QueryRow(ctx, `
                SELECT id, user_id, purpose,
                       (password_verified_at IS NOT NULL), sends_used, expires_at,
                       completed_at, cancelled_at, pending_destination
                  FROM public.auth_transactions
                 WHERE token_digest = $1`,
		preauthDigest(rawToken)).Scan(
		&txn.ID, &txn.UserID, &txn.Purpose, &txn.PasswordVerified, &txn.SendsUsed,
		&txn.ExpiresAt, &txn.CompletedAt, &txn.CancelledAt, &txn.PendingDestination)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errPreauthInvalid
	}
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	if txn.Purpose != expectedPurpose || txn.CompletedAt.Valid || txn.CancelledAt.Valid || !time.Now().Before(txn.ExpiresAt) {
		return nil, errPreauthInvalid
	}
	return &txn, nil
}

// markPasswordVerified records the password proof inside the transaction
// (login/reset flows verify the password BEFORE the OTP step).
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
                SELECT id, transaction_id, channel, destination_masked, otp_mac,
                       expires_at, attempts, max_attempts, consumed_at, superseded_at,
                       delivery_status, created_at
                  FROM public.auth_challenges
                 WHERE transaction_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL`,
		txnID).Scan(
		&ch.ID, &ch.TransactionID, &ch.Channel, &ch.DestinationMask, &ch.OTPMac,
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

// deliverCode delivers the transaction's CURRENT code through the
// requested channel: if a USABLE active challenge exists (unexpired,
// unexhausted) and mintFresh is false, the SAME code is re-delivered —
// transport switching never mints a new OTP, never resets expiry, never
// resets attempts, never widens the brute-force budget; only the delivery
// counter advances. If the active challenge is UNUSABLE (expired or
// exhausted), none exists, or mintFresh is true (contact-PROOF
// transactions — onboarding, email/phone change — where choosing a
// DIFFERENT contact to prove is a new proof, not a transport switch of
// the same verification), a NEW challenge is minted (a fresh derived
// code, fresh expiry, fresh attempt allowance — bounded by the
// transaction-wide attempt budget) after superseding the unusable row.
//
// Same-code multi-delivery is SOUND exactly because login/reset/step-up
// deliver only to VERIFIED contacts: both endpoints were already proven.
// Contact-proof transactions pass mintFresh=true when switching target —
// the code that proves a NEW destination must never have been deliverable
// to an already-trusted one.
//
// COORDINATION — the durable three-phase reservation (multi-instance
// safe; no process-local mutex is load-bearing): the previous shape sent
// the email BEFORE the locked budget/cooldown re-validation, so two
// concurrent fresh-code requests could both deliver different codes
// while only one later won the lock — the user received a code that
// could never verify, and the send budget was bypassed. The corrected
// order:
//
//	Phase A — RESERVE (one short transaction): lock the transaction row,
//	re-validate budget, cooldown and the transaction-wide attempt budget
//	under the lock, supersede the outgoing challenge when minting fresh,
//	insert the challenge (delivery_status='sending'), insert the
//	delivery-attempt row (status='sending', attempted_at=now() — the
//	durable cooldown marker a concurrent Phase A reads), and increment
//	sends_used. COMMIT. No external call ever runs inside.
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
func (s *Service) deliverCode(ctx context.Context, txn *preauthTxn, channel, destination, destinationMasked string, mintFresh bool) (*authChallenge, error) {
	// Cheap pre-checks (read-only): budget and cooldown. Both are
	// re-checked under the write lock inside Phase A.
	if txn.SendsUsed >= s.otp.MaxSendsPerTxn {
		return nil, apperrors.New("OTP_SEND_LIMIT", 429, apperrors.CategoryAuthentication,
			"Too many codes requested. Start again.").WithRetryable(true)
	}
	existing, err := s.activeChallenge(ctx, txn.ID)
	if err != nil {
		return nil, err
	}
	if existing != nil {
		if lastDelivery, ok, err := s.lastDeliveryAt(ctx, txn.ID); err != nil {
			return nil, err
		} else if ok && time.Since(lastDelivery) < s.otp.ResendCooldown {
			return nil, apperrors.New("OTP_RESEND_COOLDOWN", 429, apperrors.CategoryAuthentication,
				"Please wait before requesting another code.").WithRetryable(true)
		}
	}

	// ── Phase A: the durable reservation ───────────────────────────────
	var (
		code            string
		challengeID     string
		deliveryID      string
		expiryMinutes   int
		reservedChannel = channel
	)
	err = s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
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

		// Lock the transaction row: concurrent sends/verifications of the
		// same transaction serialize here (across every server instance —
		// the reservation is coordinated by the database).
		var sends int
		if err := tx.QueryRow(ctx, `
                        SELECT sends_used FROM public.auth_transactions
                         WHERE id = $1 FOR UPDATE`, txn.ID).Scan(&sends); err != nil {
			return err
		}
		if sends >= s.otp.MaxSendsPerTxn {
			return apperrors.New("OTP_SEND_LIMIT", 429, apperrors.CategoryAuthentication,
				"Too many codes requested. Start again.").WithRetryable(true)
		}
		// Cooldown under the lock: the latest delivery attempt of the
		// transaction (ANY challenge — INCLUDING the just-reserved
		// 'sending' rows) must be older than the cooldown. A concurrent
		// send loses HERE, before any email leaves the machine.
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
			return apperrors.New("OTP_ATTEMPT_LIMIT", 429, apperrors.CategoryAuthentication,
				"Too many incorrect codes. Start again.").WithRetryable(true)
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

		if !mintFresh && liveID != "" && time.Now().Before(liveExpiresAt) && liveAttempts < liveMaxAttempts {
			// SAME code through the new transport: only the delivery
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
                                   SET channel = $2, destination_masked = $3, delivery_status = 'sending'
                                 WHERE id = $1`, liveID, reservedChannel, destinationMasked); err != nil {
				return err
			}
		} else {
			// A NEW challenge is minted: supersede the unusable active row
			// first, then insert. The id is formatted in PostgreSQL's
			// canonical dashed UUID form: the value read back from the uuid
			// column must be BYTE-IDENTICAL to the value the MAC was
			// computed over (the challenge id is the MAC context — an
			// undashed hex string would come back dashed and every
			// verification would fail).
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
			expiryMinutes = int(s.otp.CodeLifetime / time.Minute)
			otpMac := s.mac.MAC(challengeID, code)
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.auth_challenges
                                        (id, transaction_id, channel, destination_masked, otp_mac,
                                         expires_at, max_attempts, delivery_status)
                                VALUES ($1, $2, $3, $4, $5, $6, $7, 'sending')`,
				challengeID, txn.ID, reservedChannel, destinationMasked, otpMac,
				time.Now().Add(s.otp.CodeLifetime), s.otp.MaxAttempts); err != nil {
				return err
			}
		}

		// The durable delivery reservation (cooldown marker + telemetry).
		if _, err := tx.Exec(ctx, `
                        INSERT INTO public.auth_challenge_deliveries
                                (id, challenge_id, transport, destination_masked, attempted_at, status)
                        VALUES ($1, $2, $3, $4, now(), 'sending')`,
			deliveryID, challengeID, channel, destinationMasked); err != nil {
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
	providerMessageID, deliveryErr := s.deliverOTP(ctx, txn, channel, destination, code, purpose, expiryMinutes, deliveryID)

	// ── Phase C: the durable outcome ───────────────────────────────────
	if deliveryErr != nil {
		s.finalizeOTPDelivery(ctx, deliveryID, challengeID, "", deliveryErr)
		return nil, deliveryErr
	}
	s.finalizeOTPDelivery(ctx, deliveryID, challengeID, providerMessageID, nil)

	var ch authChallenge
	if err := s.pool.QueryRow(ctx, `
                SELECT id, transaction_id, channel, destination_masked, otp_mac,
                       expires_at, attempts, max_attempts, consumed_at, superseded_at,
                       delivery_status, created_at
                  FROM public.auth_challenges WHERE id = $1`, challengeID).
		Scan(&ch.ID, &ch.TransactionID, &ch.Channel, &ch.DestinationMask, &ch.OTPMac,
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

// verifyChallenge atomically verifies the candidate code against the
// transaction's active challenge. Wrong codes burn an attempt (race-safe
// AND durable — the burn COMMITS, so the attempt budget actually
// depletes: returning the error from inside the transaction closure
// would roll the increment back and give an attacker unbounded guesses);
// a correct code consumes the challenge and completes the transaction —
// exactly once (concurrent winners serialize; the loser sees the
// completed transaction).
//
// An EMPTY submission is rejected before any database work and burns
// NOTHING (an accidental submit must not consume an attempt); every
// non-empty wrong code burns exactly one.
//
// Outcome mapping: the closure returns nil for every VERDICT (wrong
// code, expired, exhausted, no challenge, already completed) after
// recording it in outcomeErr so the transaction COMMITS the state the
// verdict describes; only genuine database errors roll back.
func (s *Service) verifyChallenge(ctx context.Context, txn *preauthTxn, code string) (*authChallenge, error) {
	if code == "" {
		return nil, errChallengeInvalid
	}
	var consumed *authChallenge
	var outcomeErr error
	err := s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		// Lock the transaction row: concurrent verifications of the same
		// transaction serialize here.
		var completed sql.NullTime
		if err := tx.QueryRow(ctx, `
                        SELECT completed_at FROM public.auth_transactions
                         WHERE id = $1 FOR UPDATE`, txn.ID).Scan(&completed); err != nil {
			return err
		}
		if completed.Valid {
			outcomeErr = errPreauthInvalid // already consumed — one session per txn
			return nil
		}

		var ch authChallenge
		err := tx.QueryRow(ctx, `
                        SELECT id, transaction_id, channel, destination_masked, otp_mac,
                               expires_at, attempts, max_attempts, consumed_at, superseded_at,
                               delivery_status, created_at
                          FROM public.auth_challenges
                         WHERE transaction_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL
                         FOR UPDATE`,
			txn.ID).Scan(
			&ch.ID, &ch.TransactionID, &ch.Channel, &ch.DestinationMask, &ch.OTPMac,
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
		// Correct code: consume the challenge and complete the
		// transaction atomically.
		tag, err := tx.Exec(ctx, `
                        UPDATE public.auth_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, ch.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			outcomeErr = errChallengeInvalid
			return nil
		}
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

// completeTransactionWithReason terminalizes a transaction (cancel paths).
func (s *Service) cancelPreauthTxn(ctx context.Context, txnID, reason string) error {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.auth_transactions
                   SET cancelled_at = now(), completion_reason = $2, updated_at = now()
                 WHERE id = $1 AND completed_at IS NULL AND cancelled_at IS NULL`, txnID, reason)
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
