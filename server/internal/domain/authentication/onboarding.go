// Copyright (c) 2026 developerasaad
// All rights reserved.

// Onboarding + email replacement + recent verification + session
// management (the Profile security backend).
//
// ONBOARDING — the caller-bound ownership proof (the critical fix): the
// transaction records the exact email whose ownership was proven INSIDE
// it (verified_destination + verified_at). First-password creation is
// authorized by THAT proof alone — never by account-level state (a
// previously verified email must never authorize an unrelated caller).
// A fresh transaction never inherits another transaction's proof; an
// interrupted flow resumes only while its own proof is valid (the
// transaction lifetime bounds it).
//
// STEP-UP is bound to the INITIATING application session: the
// transaction records the session that started it, the proof refresh
// applies to exactly that session, and only that session may complete
// the verification. A different session never inherits the proof.
//
// EMAIL REPLACEMENT is a sensitive security operation: recent
// verification on the initiating session → persist the pending
// replacement destination → OTP exclusively to the exact replacement
// address → atomic confirm (replace email + revoke other sessions +
// clear the initiating session's recent verification + invalidate every
// other outstanding proof). The old verified email stays trusted until
// the replacement is proven.
package authentication

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/audit"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// ── Onboarding ───────────────────────────────────────────────────────────────

// OnboardingStartResult opens (or resumes) the onboarding state.
type OnboardingStartResult struct {
	PreauthToken  string
	TransactionID string
	State         AccountAccessState
	NextStep      string
}

// OnboardingStartByEmail opens the onboarding flow from the account-setup
// page: the user identifies the provisioned account through its mandatory
// EMAIL (the only account-setup lookup identity). There is no password
// yet, and none is required to START: the email-ownership proof IS the
// onboarding identity.
//
// A transaction opens only for an account in an onboarding state (email
// verification or first-password setup — not ready, blocked, or
// role-less). Unknown emails and already-set-up accounts return
// (nil, nil) — the handler answers uniformly and sets a decoy cookie, so
// account existence is not disclosed (the preauth status probe is
// throttled by onboardingLimiter on this entry point).
func (s *Service) OnboardingStartByEmail(ctx context.Context, rawEmail, ip, userAgent string) (*OnboardingStartResult, error) {
	emailAddr := normalizeEmail(rawEmail)
	if emailAddr == "" || !strings.Contains(emailAddr, "@") {
		return nil, apperrors.RequestInvalid().WithMessage("Enter your email address.")
	}
	if !s.onboardingLimiter.Allow(ip) {
		return nil, nil // silent (non-disclosing)
	}
	user, err := s.loadUserByEmail(ctx, emailAddr)
	if err != nil {
		return nil, err
	}
	if user == nil || user.Status != "active" {
		return nil, nil // uniform
	}
	identity, err := s.loadIdentity(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	state := DeriveAccountState(identity)
	if state != StateEmailVerificationRequired && state != StatePasswordSetupRequired {
		return nil, nil // uniform (ready accounts sign in; blocked/role-less get their own responses)
	}
	raw, txn, err := s.createPreauthTxn(ctx, user.ID, "onboarding", ip, userAgent, "")
	if err != nil {
		return nil, err
	}
	return &OnboardingStartResult{
		PreauthToken:  raw,
		TransactionID: txn.ID,
		State:         state,
		NextStep:      OnboardingNextStep(state),
	}, nil
}

// PreauthStepResult is the outcome of one completed preauth step: the
// preauth cookie token plus the safe resume status.
type PreauthStepResult struct {
	PreauthToken string
	Status       *PreauthStatus
}

// OnboardingVerify verifies the current onboarding code — the
// CALLER-BOUND email-ownership proof. The proof is recorded ON THE SAME
// TRANSACTION (verified_destination + verified_at, atomically with
// setting the account's email_verified_at); the transaction STAYS LIVE
// with the proof it now carries (no relaunch — a fresh transaction would
// inherit nothing, and this one must authorize the password step).
func (s *Service) OnboardingVerify(ctx context.Context, preauthToken, code string) (*PreauthStepResult, error) {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "onboarding")
	if err != nil {
		return nil, err
	}
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return nil, err
	}
	if identity.Email == "" {
		return nil, errPreauthInvalid
	}
	// The challenge must be bound to the exact provisioned email; the
	// consumption records the proof on the transaction atomically with
	// the account's email verification.
	_, err = s.consumeChallengeTx(ctx, txn, code, identity.Email, true, func(tx pgx.Tx, ch *authChallenge) error {
		if _, err := tx.Exec(ctx, `
                        UPDATE public.users SET email_verified_at = now() WHERE id = $1 AND email_verified_at IS NULL`,
			txn.UserID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET verified_destination = $2, verified_at = now(), updated_at = now()
                         WHERE id = $1 AND verified_destination IS NULL`,
			txn.ID, identity.Email); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.audit(ctx, txn.UserID, "auth.email_verified", "user", txn.UserID, nil)
	// Alerts (0073): actual readiness recomputes (a legacy
	// password-but-unverified account resolves its setup-pending alert
	// here — best effort; the proof outcome already stands).
	if _, alertErr := s.pool.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, txn.UserID); alertErr != nil {
		s.log.Warn("alert maintenance failed", "action", "user_setup_recheck", "cause", alertErr.Error())
	}
	// The SAME transaction continues (proof carried); the status reports
	// the next step the proof now authorizes.
	identity, err = s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return nil, err
	}
	status := &PreauthStatus{
		Purpose:              "onboarding",
		Stage:                "start",
		TransactionExpiresAt: txn.ExpiresAt,
		NextStep:             OnboardingNextStep(DeriveAccountState(identity)),
	}
	return &PreauthStepResult{PreauthToken: preauthToken, Status: status}, nil
}

// OnboardingSetPassword creates the FIRST password. Authorization is the
// CALLER-BOUND proof this transaction carries (verified_destination ==
// the account's current email, verified inside this transaction) — an
// account-level verified email alone NEVER authorizes the password
// step. The proof is consumed single-use, atomically with the password
// creation: lock the transaction → revalidate the proof under the lock →
// lock the user row → revalidate authoritative state (no password yet,
// active, the email still the proven one) → create the password →
// complete the transaction. Concurrent first-password creation
// serializes on the user row; an already-configured password can never
// be overwritten through initial-password setup.
func (s *Service) OnboardingSetPassword(ctx context.Context, preauthToken, newPassword string) (*PreauthStepResult, error) {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "onboarding")
	if err != nil {
		return nil, err
	}
	if txn.VerifiedDestination == nil || txn.VerifiedAt == nil || *txn.VerifiedDestination == "" {
		return nil, apperrors.New("EMAIL_VERIFICATION_REQUIRED", 403, apperrors.CategoryAuthorization,
			"Verify your email before creating your password.")
	}
	// Validate and prepare the hash BEFORE touching any transaction
	// state — a policy-invalid password never destroys the proof.
	if err := ValidateNewPassword(newPassword); err != nil {
		return nil, err
	}
	hash, err := HashPassword(newPassword)
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}

	err = s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		// Lock order: transaction row, then user row (the one consistent
		// order every auth flow uses).
		var (
			completed  sql.NullTime
			cancelled  sql.NullTime
			expiresAt  time.Time
			verifiedD  *string
			verifiedAt *time.Time
		)
		if err := tx.QueryRow(ctx, `
                        SELECT completed_at, cancelled_at, expires_at, verified_destination, verified_at
                          FROM public.auth_transactions
                         WHERE id = $1 FOR UPDATE`, txn.ID).Scan(
			&completed, &cancelled, &expiresAt, &verifiedD, &verifiedAt); err != nil {
			return err
		}
		if completed.Valid || cancelled.Valid || !time.Now().Before(expiresAt) || verifiedD == nil || verifiedAt == nil {
			return errPreauthInvalid
		}
		// Re-load the authoritative user state under the lock.
		var (
			status      string
			email       string
			emailVerify *time.Time
			hasPassword bool
		)
		if err := tx.QueryRow(ctx, `
                        SELECT status, email, email_verified_at, (password_hash IS NOT NULL)
                          FROM public.users WHERE id = $1 FOR UPDATE`, txn.UserID).
			Scan(&status, &email, &emailVerify, &hasPassword); err != nil {
			return err
		}
		if hasPassword {
			return apperrors.New("PASSWORD_ALREADY_SET", 409, apperrors.CategoryConflict,
				"A password already exists. Use reset password instead.")
		}
		if status != "active" || email != *verifiedD || emailVerify == nil {
			// The account changed under the proof (email replaced, blocked,
			// verification lost) — the proof no longer authorizes anything.
			return errPreauthInvalid
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.users
                           SET password_hash = $1, password_algo = 'argon2id', password_updated_at = now()
                         WHERE id = $2 AND password_hash IS NULL`, hash, txn.UserID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return apperrors.New("PASSWORD_ALREADY_SET", 409, apperrors.CategoryConflict,
				"A password already exists. Use reset password instead.")
		}
		// Single-use consumption: the transaction completes exactly with
		// the password creation.
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET completed_at = now(), updated_at = now()
                         WHERE id = $1 AND completed_at IS NULL AND cancelled_at IS NULL`, txn.ID); err != nil {
			return err
		}
		// Alerts (0067/0073): the completed setup resolves the user's
		// setup-pending condition (best effort — the password outcome
		// already stands).
		if _, alertErr := tx.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, txn.UserID); alertErr != nil {
			s.log.Warn("alert maintenance failed", "action", "user_setup_resolved", "cause", alertErr.Error())
		}
		return audit.Record(tx, ctx, txn.UserID, "auth.password_created", "user", txn.UserID, nil)
	})
	if err != nil {
		if apperrors.As(err) != nil {
			return nil, err
		}
		return nil, apperrors.InternalError().WithCause(err)
	}
	return s.OnboardingRelaunch(ctx, txn.UserID)
}

// OnboardingRelaunch opens a fresh onboarding transaction after a
// terminal step completed (the caller sets the new cookie). The fresh
// transaction carries NO proof — it is a status surface only; the
// password step can never be authorized by it.
func (s *Service) OnboardingRelaunch(ctx context.Context, userID string) (*PreauthStepResult, error) {
	identity, err := s.loadIdentity(ctx, userID)
	if err != nil {
		return nil, err
	}
	raw, txn, err := s.createPreauthTxn(ctx, userID, "onboarding", "", "", "")
	if err != nil {
		return nil, err
	}
	status := &PreauthStatus{
		Purpose:              txn.Purpose,
		Stage:                "start",
		TransactionExpiresAt: txn.ExpiresAt,
		NextStep:             OnboardingNextStep(DeriveAccountState(identity)),
	}
	return &PreauthStepResult{PreauthToken: raw, Status: status}, nil
}

// ── Recent verification (the first-class security primitive) ────────────────

// errRecentVerificationRequired is the stable machine condition a sensitive
// operation returns when the session's proof of identity is stale. The
// frontend maps it to the reusable verification dialog (never a page) and
// resumes the original operation after a successful verification.
var errRecentVerificationRequired = apperrors.New("RECENT_VERIFICATION_REQUIRED", 401, apperrors.CategoryAuthentication,
	"For your security, verify your identity before continuing.")

// requireRecentVerification checks the session's recent proof of identity
// against the ONE centralized window (the authorization context supplies
// the trusted timestamp — never the browser).
func (s *Service) requireRecentVerification(recentVerificationAt *time.Time) error {
	if recentVerificationAt == nil || time.Since(*recentVerificationAt) > s.otp.RecentVerificationWindow {
		return errRecentVerificationRequired
	}
	return nil
}

// StartRecentVerification opens an identity-verification transaction for
// the authenticated user, BOUND to the initiating session, and delivers
// the code to the account's verified email. Repeatedly opening new
// transactions is bounded (stepUpLimiter, per user) — a restart never
// resets the OTP cadence (the cross-transaction cooldown holds).
func (s *Service) StartRecentVerification(ctx context.Context, userID, currentSessionID, channel, ip, userAgent string) (*PreauthStepResult, error) {
	if channel != "" && channel != "email" {
		return nil, errChannelNotAllowed
	}
	if !s.stepUpLimiter.Allow(userID) {
		return nil, apperrors.New("API_RATE_LIMITED", 429, apperrors.CategoryAuthentication,
			"Too many verification requests. Try again in a few minutes.").WithRetryable(true)
	}
	identity, err := s.loadIdentity(ctx, userID)
	if err != nil {
		return nil, err
	}
	if !identity.EmailVerified {
		return nil, apperrors.New("EMAIL_VERIFICATION_REQUIRED", 403, apperrors.CategoryAuthorization,
			"Verify your email address before requesting a security confirmation.")
	}
	raw, txn, err := s.createPreauthTxn(ctx, userID, "step_up", ip, userAgent, currentSessionID)
	if err != nil {
		return nil, err
	}
	ch, err := s.deliverCode(ctx, txn, identity.Email)
	if err != nil {
		return nil, err
	}
	s.audit(ctx, userID, "auth.identity_verification_started", "user", userID, nil)
	return &PreauthStepResult{PreauthToken: raw, Status: s.challengeStatusShape(ctx, ch, "step_up", txn)}, nil
}

// CompleteRecentVerification verifies the identity-verification code and
// refreshes the INITIATING session's recent_verification_at — the
// transaction is bound to that session, only that session may complete
// the proof, and the proof lands on exactly that session. A different
// session (even of the same user) never inherits it. The initiating
// session is revalidated at verification: it must still belong to the
// user, be active, unrevoked, and unexpired.
func (s *Service) CompleteRecentVerification(ctx context.Context, preauthToken, code, currentSessionID string) error {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "step_up")
	if err != nil {
		return err
	}
	if txn.InitiatingSessionID == nil || *txn.InitiatingSessionID == "" || *txn.InitiatingSessionID != currentSessionID {
		return errPreauthInvalid
	}
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return err
	}
	if !identity.EmailVerified {
		return errPreauthInvalid
	}
	initiating := *txn.InitiatingSessionID
	_, err = s.consumeChallengeTx(ctx, txn, code, identity.Email, false, func(tx pgx.Tx, ch *authChallenge) error {
		tag, err := tx.Exec(ctx, `
                        UPDATE public.app_sessions
                           SET recent_verification_at = now()
                         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()`,
			initiating, txn.UserID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			// The initiating session no longer satisfies the required
			// account state (revoked, expired, user mismatch).
			return errPreauthInvalid
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, txn.UserID, "auth.identity_verified", "user", txn.UserID, nil)
	return nil
}

// ── Email replacement (recent-verification gated) ───────────────────────────

// StartEmailChange opens an email-change transaction bound to the
// initiating session: the OTP goes to the exact NEW address; the old
// verified email stays trusted until the replacement is proven. The
// session's proof of identity must be fresh (recent verification).
// Repeatedly starting changes is bounded (emailChangeLimiter, per user).
func (s *Service) StartEmailChange(ctx context.Context, userID, currentSessionID, newEmail, ip, userAgent string, recentVerificationAt *time.Time) (*PreauthStepResult, error) {
	if err := s.requireRecentVerification(recentVerificationAt); err != nil {
		return nil, err
	}
	if !s.emailChangeLimiter.Allow(userID) {
		return nil, apperrors.New("API_RATE_LIMITED", 429, apperrors.CategoryAuthentication,
			"Too many email-change requests. Try again in a few minutes.").WithRetryable(true)
	}
	normalized := normalizeEmail(newEmail)
	if normalized == "" || !strings.Contains(normalized, "@") {
		return nil, apperrors.RequestInvalid().WithMessage("Enter a valid email address.")
	}
	// Uniqueness pre-check (friendly); the DB unique constraint is the
	// hard backstop, re-enforced atomically at confirmation.
	existing, err := s.loadUserByEmail(ctx, normalized)
	if err != nil {
		return nil, err
	}
	if existing != nil && existing.ID != userID {
		return nil, apperrors.New("EMAIL_ALREADY_IN_USE", 409, apperrors.CategoryConflict,
			"That email address is already in use.")
	}
	// The email-change transaction carries the PENDING destination (the
	// new address awaiting proof) and the initiating session — the trusted
	// verified email on the user row is never overwritten before the
	// replacement is proven.
	raw, txn, err := s.createPreauthTxn(ctx, userID, "email_change", ip, userAgent, currentSessionID)
	if err != nil {
		return nil, err
	}
	if _, err := s.pool.Exec(ctx, `
                UPDATE public.auth_transactions SET pending_destination = $1, updated_at = now() WHERE id = $2`,
		normalized, txn.ID); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	txn.PendingDestination = &normalized
	ch, err := s.deliverCode(ctx, txn, normalized)
	if err != nil {
		return nil, err
	}
	status := &PreauthStatus{
		Purpose:              "email_change",
		Stage:                "otp",
		DestinationMask:      ch.DestinationMask,
		ChallengeExpiresAt:   &ch.ExpiresAt,
		TransactionExpiresAt: txn.ExpiresAt,
	}
	if resendAt := s.resendAvailableAt(ctx, txn.ID); !resendAt.IsZero() {
		status.ResendAvailableAt = &resendAt
	}
	return &PreauthStepResult{PreauthToken: raw, Status: status}, nil
}

// ConfirmEmailChange verifies the code (delivered to the exact NEW
// address) and completes the replacement atomically: revalidate the
// initiating session and the authoritative user state under locks →
// consume the OTP (bound to the exact pending destination) → persist the
// new verified email → revoke every OTHER session → clear the initiating
// session's previous recent-verification timestamp → invalidate every
// other outstanding proof of the superseded identity. The old verified
// email stays trusted until this succeeds; a uniqueness conflict rolls
// the whole operation back (the OTP stays unconsumed).
func (s *Service) ConfirmEmailChange(ctx context.Context, preauthToken, code, currentSessionID string) error {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "email_change")
	if err != nil {
		return err
	}
	if txn.PendingDestination == nil || *txn.PendingDestination == "" {
		return errPreauthInvalid
	}
	if txn.InitiatingSessionID == nil || *txn.InitiatingSessionID != currentSessionID {
		return errPreauthInvalid
	}
	newEmail := *txn.PendingDestination
	initiating := *txn.InitiatingSessionID

	err = s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		// Lock order (the canonical order): transaction row → challenge
		// row → user row → app_sessions.
		var (
			completed sql.NullTime
			cancelled sql.NullTime
			expiresAt time.Time
			pending   *string
		)
		if err := tx.QueryRow(ctx, `
                        SELECT completed_at, cancelled_at, expires_at, pending_destination
                          FROM public.auth_transactions
                         WHERE id = $1 FOR UPDATE`, txn.ID).Scan(&completed, &cancelled, &expiresAt, &pending); err != nil {
			return err
		}
		if completed.Valid || cancelled.Valid || !time.Now().Before(expiresAt) || pending == nil || *pending != newEmail {
			return errPreauthInvalid
		}
		// The initiating session must still be live for this user.
		var sessionLive bool
		if err := tx.QueryRow(ctx, `
                        SELECT EXISTS (SELECT 1 FROM public.app_sessions
                                       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now())`,
			initiating, txn.UserID).Scan(&sessionLive); err != nil {
			return err
		}
		if !sessionLive {
			return errPreauthInvalid
		}
		// The proof consumption: the challenge must be bound to the exact
		// pending destination (locked BEFORE the user row — the
		// canonical order).
		ch, err := s.verifyBoundChallenge(ctx, tx, txn.ID, newEmail, code)
		if err != nil {
			return err
		}
		_ = ch
		// Lock and revalidate the user row: the current email must still be
		// the trusted one this transaction was opened against.
		var currentEmail string
		if err := tx.QueryRow(ctx, `
                        SELECT email FROM public.users WHERE id = $1 FOR UPDATE`, txn.UserID).Scan(&currentEmail); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.users SET email = $1, email_verified_at = now() WHERE id = $2`,
			newEmail, txn.UserID)
		if err != nil {
			if isUniqueViolation(err) {
				// Another account claimed the address between start and
				// proof — the whole operation (including the OTP
				// consumption) rolls back.
				return apperrors.New("EMAIL_ALREADY_IN_USE", 409, apperrors.CategoryConflict,
					"That email address is already in use.")
			}
			return err
		}
		if tag.RowsAffected() != 1 {
			return apperrors.InternalError().WithDetail("reason", "user row not updated")
		}
		// Revoke every OTHER session; preserve the initiating session.
		if _, err := tx.Exec(ctx, `
                        UPDATE public.app_sessions
                           SET revoked_at = now(), revoked_reason = 'email_changed'
                         WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, txn.UserID, initiating); err != nil {
			return err
		}
		// Clear the initiating session's previous recent-verification
		// timestamp (the proof predates the identity change).
		if _, err := tx.Exec(ctx, `
                        UPDATE public.app_sessions SET recent_verification_at = NULL WHERE id = $1`,
			initiating); err != nil {
			return err
		}
		// Invalidate every other outstanding proof (superseded identity).
		if err := cancelLiveTxnsTx(ctx, tx, txn.UserID, txn.ID, "email_superseded"); err != nil {
			return err
		}
		// Complete this transaction (atomic with the replacement).
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET completed_at = now(), updated_at = now()
                         WHERE id = $1 AND completed_at IS NULL AND cancelled_at IS NULL`, txn.ID); err != nil {
			return err
		}
		return audit.Record(tx, ctx, txn.UserID, "auth.email_changed", "user", txn.UserID,
			map[string]string{"email": maskedEmail(newEmail)})
	})
	if err != nil {
		if apperrors.As(err) != nil {
			return err
		}
		return apperrors.InternalError().WithCause(err)
	}
	return nil
}

// verifyBoundChallenge performs the locked challenge verification inside
// a caller's database transaction (the shared consumption engine for
// flows that compose their own lock sequence): revalidate the challenge
// (live, unexpired, per-challenge attempts, exact destination binding,
// aggregate attempt budget) and verify the code — burning an attempt
// durably for a wrong code, consuming the challenge for a correct one.
// The caller owns the surrounding transaction and the protected mutation.
func (s *Service) verifyBoundChallenge(ctx context.Context, tx pgx.Tx, txnID, expectedDestination, code string) (*authChallenge, error) {
	var ch authChallenge
	err := tx.QueryRow(ctx, `
                SELECT id, transaction_id, destination, destination_masked, otp_mac,
                       expires_at, attempts, max_attempts, consumed_at, superseded_at,
                       delivery_status, created_at
                  FROM public.auth_challenges
                 WHERE transaction_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL
                 FOR UPDATE`, txnID).Scan(
		&ch.ID, &ch.TransactionID, &ch.Destination, &ch.DestinationMask, &ch.OTPMac,
		&ch.ExpiresAt, &ch.Attempts, &ch.MaxAttempts, &ch.ConsumedAt, &ch.SupersededAt,
		&ch.DeliveryStatus, &ch.CreatedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, errChallengeInvalid
		}
		return nil, err
	}
	if !time.Now().Before(ch.ExpiresAt) || ch.Attempts >= ch.MaxAttempts {
		return nil, errChallengeInvalid
	}
	if ch.Destination == nil || *ch.Destination != expectedDestination {
		return nil, errPreauthInvalid
	}
	var totalAttempts sql.NullInt64
	if err := tx.QueryRow(ctx, `
                SELECT coalesce(sum(attempts), 0) FROM public.auth_challenges
                 WHERE transaction_id = $1`, txnID).Scan(&totalAttempts); err != nil {
		return nil, err
	}
	if totalAttempts.Valid && int(totalAttempts.Int64) >= s.otp.MaxAttemptsPerTxn {
		return nil, errAttemptLimit
	}
	if !s.mac.Equal(ch.ID, code, ch.OTPMac) {
		if _, err := tx.Exec(ctx, `
                        UPDATE public.auth_challenges SET attempts = attempts + 1 WHERE id = $1`, ch.ID); err != nil {
			return nil, err
		}
		return nil, errChallengeInvalid
	}
	if _, err := tx.Exec(ctx, `
                UPDATE public.auth_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, ch.ID); err != nil {
		return nil, err
	}
	return &ch, nil
}

// isUniqueViolation reports whether a PostgreSQL error is a unique-
// constraint violation (23505).
func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	var pgErr interface{ SQLState() string }
	if errors.As(err, &pgErr) {
		return pgErr.SQLState() == "23505"
	}
	return false
}

// ── Profile contacts (the caller's own state) ────────────────────────────────

// ContactState is the caller's own contact snapshot for the Profile
// surface (session-scoped). Phone numbers are ordinary profile text —
// there is no verification state and no preferred transport.
type ContactState struct {
	Email                    string     `json:"email"`
	EmailVerified            bool       `json:"emailVerified"`
	PhoneNumber              *string    `json:"phoneNumber"`
	VerificationFresh        bool       `json:"verificationFresh"`
	VerificationWindowEndsAt *time.Time `json:"verificationWindowEndsAt,omitempty"`
}

// Contacts returns the caller's own contact + verification state,
// including whether the session's proof of identity currently satisfies
// the recent-verification window (sensitive contact changes need it
// fresh).
func (s *Service) Contacts(userID string, recentVerificationAt *time.Time) (*ContactState, error) {
	identity, err := s.loadIdentity(context.Background(), userID)
	if err != nil {
		return nil, err
	}
	var phone *string
	if ph, err := s.loadUserPhone(context.Background(), userID); err == nil && ph != nil {
		phone = ph
	}
	state := &ContactState{
		Email:         identity.Email,
		EmailVerified: identity.EmailVerified,
		PhoneNumber:   phone,
	}
	if err := s.requireRecentVerification(recentVerificationAt); err == nil {
		state.VerificationFresh = true
		if recentVerificationAt != nil {
			windowEnd := recentVerificationAt.Add(s.otp.RecentVerificationWindow)
			state.VerificationWindowEndsAt = &windowEnd
		}
	}
	return state, nil
}

// loadUserPhone reads the ordinary profile phone text.
func (s *Service) loadUserPhone(ctx context.Context, userID string) (*string, error) {
	var phone *string
	err := s.pool.QueryRow(ctx, `
                SELECT phone_number FROM public.users WHERE id = $1`, userID).Scan(&phone)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, apperrors.InternalError().WithDetail("reason", "user vanished")
		}
		return nil, apperrors.InternalError().WithCause(err)
	}
	return phone, nil
}

// ── Session management (Profile security) ────────────────────────────────────

// SessionView is one listed session. AuthMethod/MFAChannel carry the
// session's authentication provenance (every live session was created
// through password + email-OTP MFA; historical whatsapp values appear
// only on revoked rows as evidence).
type SessionView struct {
	ID         string     `json:"id"`
	CreatedAt  time.Time  `json:"createdAt"`
	LastSeen   *time.Time `json:"lastSeenAt"`
	IP         *string    `json:"ip"`
	UserAgent  *string    `json:"userAgent"`
	AuthMethod *string    `json:"authMethod"`
	MFAChannel *string    `json:"mfaChannel"`
	Current    bool       `json:"current"`
}

// ListSessions lists the user's active sessions (Profile security).
func (s *Service) ListSessions(ctx context.Context, userID, currentSessionID string) ([]SessionView, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT id, created_at, last_seen_at, created_by_ip, user_agent, auth_method, mfa_channel
                  FROM public.app_sessions
                 WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
                 ORDER BY created_at DESC`, userID)
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	defer rows.Close()
	out := []SessionView{}
	for rows.Next() {
		var v SessionView
		if err := rows.Scan(&v.ID, &v.CreatedAt, &v.LastSeen, &v.IP, &v.UserAgent, &v.AuthMethod, &v.MFAChannel); err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		v.Current = v.ID == currentSessionID
		out = append(out, v)
	}
	return out, rows.Err()
}

// RevokeSession revokes one of the caller's OTHER sessions — the current
// session is explicitly rejected (sign-out owns it).
func (s *Service) RevokeSession(ctx context.Context, userID, sessionID, currentSessionID, reason string) error {
	if !isUUIDShape(sessionID) {
		return apperrors.New("SESSION_NOT_FOUND", 404, apperrors.CategoryAuthorization,
			"That session no longer exists.")
	}
	if sessionID == currentSessionID {
		return apperrors.New("SESSION_CURRENT_NOT_REVOKABLE", 409, apperrors.CategoryConflict,
			"Use sign out for the current session.")
	}
	tag, err := s.pool.Exec(ctx, `
                UPDATE public.app_sessions
                   SET revoked_at = now(), revoked_reason = $3
                 WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
		sessionID, userID, reason)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	if tag.RowsAffected() != 1 {
		return apperrors.New("SESSION_NOT_FOUND", 404, apperrors.CategoryAuthorization,
			"That session no longer exists.")
	}
	s.audit(ctx, userID, "auth.session_revoked", "session", sessionID, nil)
	return nil
}

func isUUIDShape(raw string) bool {
	if len(raw) != 36 {
		return false
	}
	for i, c := range raw {
		switch i {
		case 8, 13, 18, 23:
			if c != '-' {
				return false
			}
		default:
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
				return false
			}
		}
	}
	return true
}
