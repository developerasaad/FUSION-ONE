// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package authentication owns the FUSION ONE authentication system:
// email (the ONLY account identity) + password → pre-auth transaction
// → mandatory OTP MFA → application session; OTP-based password recovery;
// onboarding of admin-provisioned users (contact verification + first
// password); recent identity verification; and the Profile security
// surface (contacts, preferred verification method, session
// listing/revocation). Authentication never creates users — provisioning
// is the users domain's sole authority.
package authentication

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/audit"
	"fusionone.com/server/internal/platform/authorization"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// Service implements authentication.
type Service struct {
	pool               *database.Pool
	sessions           *authorization.SessionService
	loginLimiter       *RateLimiter
	resetLimiter       *RateLimiter
	onboardingLimiter  *RateLimiter
	stepUpLimiter      *RateLimiter
	emailChangeLimiter *RateLimiter

	log     *slog.Logger
	otp     OTPPolicy
	mac     OTPMACer
	deliver OTPDelivery
	capture *DevOTPCapture // nil in production (never registered)
}

// NewService creates the authentication service with the full wiring: the
// OTP policy, the keyed MAC secret, and the OTP delivery boundary
// (production providers, or the development capture when devCapture is
// non-nil).
func NewService(pool *database.Pool, sessions *authorization.SessionService, otpMACKey []byte, delivery OTPDelivery, capture *DevOTPCapture, log *slog.Logger) *Service {
	svc := &Service{
		pool:              pool,
		sessions:          sessions,
		loginLimiter:      NewRateLimiter(5, 10*time.Minute),
		resetLimiter:      NewRateLimiter(3, 15*time.Minute),
		onboardingLimiter: NewRateLimiter(3, 15*time.Minute),
		// Bounded abuse controls for repeatedly OPENING transactions (the
		// per-user step-up and email-change starts): the OTP cadence itself
		// stays governed by the cross-transaction cooldown; these bound
		// transaction churn. In-memory windows (no permanent lockout — a
		// restart clears them, and the DB-level cooldown/budgets hold).
		stepUpLimiter:      NewRateLimiter(6, 10*time.Minute),
		emailChangeLimiter: NewRateLimiter(3, 15*time.Minute),
		log:                slog.Default(),
		otp:                DefaultOTPPolicy(),
		mac:                NewOTPMACer(otpMACKey),
		deliver:            delivery,
		capture:            capture,
	}
	if log != nil {
		svc.log = log
	}
	return svc
}

// deliverOTP routes one generated code through the active delivery
// boundary (the ONE canonical email sender; development captures the same
// real code). expiryMinutes is the ACTUAL remaining validity to advertise;
// deliveryID is the durable identity of this individual send intent.
// Returns the provider acceptance id ("" when none).
func (s *Service) deliverOTP(ctx context.Context, txn *preauthTxn, destination, code, purpose string, expiryMinutes int, deliveryID string) (string, error) {
	if s.deliver == nil {
		return "", apperrors.New("OTP_DELIVERY_UNAVAILABLE", 503, apperrors.CategoryDependency,
			"OTP delivery is not configured.")
	}
	messageID, err := s.deliver.Deliver(ctx, destination, code, purpose, expiryMinutes, deliveryID)
	if err != nil {
		return "", err
	}
	// Development capture: record the SAME real code for the current
	// transaction (in-memory only; expires with the challenge).
	if s.capture != nil {
		s.capture.Record(txn.ID, code, time.Duration(expiryMinutes)*time.Minute)
	}
	return messageID, nil
}

// audit records one security audit event (state changes only — never
// secret values, never raw contacts, never codes). Best effort: an audit
// write failure logs a warning but never fails the already-committed
// security outcome it describes.
func (s *Service) audit(ctx context.Context, actorID, action, targetType, targetID string, details map[string]string) {
	if err := audit.Record(s.pool.Pool, ctx, actorID, action, targetType, targetID, details); err != nil {
		s.log.Warn("security audit write failed", "action", action, "cause", err.Error())
	}
}

// capturedOTP reads the development capture for a transaction ("" in
// production — the capture is nil and the dev endpoint is unregistered).
func (s *Service) capturedOTP(transactionID string) string {
	if s.capture == nil {
		return ""
	}
	return s.capture.Code(transactionID)
}

// CleanupAuthTransactions is the exported idempotent retention sweep for
// expired or terminal authentication transaction rows (called
// opportunistically by the runtime; no scheduler infrastructure).
func (s *Service) CleanupAuthTransactions(ctx context.Context) {
	s.cleanupExpiredAuthTxns(ctx)
}

// Principal is the authenticated user representation returned to clients.
type Principal struct {
	ID          string  `json:"id"`
	Email       string  `json:"email"`
	DisplayName *string `json:"displayName"`
	Role        string  `json:"role"`
}

// userRecord is the internal login lookup shape.
type userRecord struct {
	ID                  string
	Email               string
	DisplayName         *string
	Role                *string
	Status              string
	PasswordHash        *string
	PasswordHashPresent bool
}

// loadUserByEmail resolves the canonical email identity (the only login
// lookup — a phone number is never an account identifier).
func (s *Service) loadUserByEmail(ctx context.Context, emailAddr string) (*userRecord, error) {
	return s.loadUser(ctx, `WHERE u.email = $1`, emailAddr)
}

// StoreSetupState reports the store-level onboarding completion for the
// session response — the ONE piece of setup/access state routing needs
// beyond the principal itself. The gate is OWNER-ONLY: staff accounts can
// only exist after the store is set up (they are invited through user
// management), so the answer for them is a constant and the store row is
// never queried. The backend remains the authority — the frontend stops
// probing /api/store merely to learn this flag.
func (s *Service) StoreSetupState(ctx context.Context, role string) (bool, error) {
	if role != "owner" {
		return true, nil
	}
	var complete *bool
	if err := s.pool.QueryRow(ctx,
		`SELECT onboarding_complete FROM public.store LIMIT 1`).Scan(&complete); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil // no store row at all → setup required
		}
		return false, err
	}
	return complete != nil && *complete, nil
}

// ChangePassword verifies the current password, stores the new one,
// revokes every OTHER session of the user, and INVALIDATES every
// outstanding authentication transaction of the user (the superseded
// login/recovery authorizations die with the password they proved). The
// session's proof of identity must be fresh (the ONE centralized
// recent-verification window) — a stale session first re-verifies
// through the reusable verification dialog. The own-row scope is
// anchored to the transaction-local identity (app.user_id), not to an
// id supplied by the caller — a second-line guard against wrong-row
// mutations.
func (s *Service) ChangePassword(ctx context.Context, userID, currentPassword, newPassword, currentSessionID string, recentVerificationAt *time.Time) error {
	if err := s.requireRecentVerification(recentVerificationAt); err != nil {
		return err
	}
	if err := ValidateNewPassword(newPassword); err != nil {
		return err
	}

	user, err := s.loadUserByID(ctx, userID)
	if err != nil {
		return err
	}
	if user == nil || user.PasswordHash == nil || !VerifyPassword(currentPassword, *user.PasswordHash) {
		return invalidCredentials()
	}

	hash, err := HashPassword(newPassword)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}

	err = s.pool.WithUserTransaction(ctx, userID, func(tx pgx.Tx) error {
		// Lock order (the ONE canonical auth order — auth_transactions
		// rows first, then users, then app_sessions): lock the user's
		// live authentication transactions BEFORE touching the user
		// row, so a concurrent OTP-consumption flow holding a
		// transaction row and waiting for the user row can never
		// deadlock against this flow.
		if _, err := tx.Exec(ctx, `
                        SELECT id FROM public.auth_transactions
                         WHERE user_id = current_setting('app.user_id')::uuid
                           AND completed_at IS NULL AND cancelled_at IS NULL
                         FOR UPDATE`); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.users
                           SET password_hash = $1, password_algo = 'argon2id', password_updated_at = now()
                         WHERE id = current_setting('app.user_id')::uuid`,
			hash)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errPasswordRowNotUpdated()
		}
		_, err = tx.Exec(ctx, `
                        UPDATE public.app_sessions
                           SET revoked_at = now(), revoked_reason = 'password_changed'
                         WHERE user_id = current_setting('app.user_id')::uuid
                           AND id <> $1 AND revoked_at IS NULL`, currentSessionID)
		if err != nil {
			return err
		}
		// Invalidate the superseded proofs: every live authentication
		// transaction (login authorizations carrying the old password proof,
		// recovery/step-up/onboarding continuations) is cancelled in the
		// SAME transaction as the password change.
		_, err = tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET cancelled_at = now(), completion_reason = 'password_superseded', updated_at = now()
                         WHERE user_id = current_setting('app.user_id')::uuid
                           AND completed_at IS NULL AND cancelled_at IS NULL`)
		return err
	})
	if err != nil {
		return err
	}
	return nil
}

func (s *Service) loadUserByID(ctx context.Context, id string) (*userRecord, error) {
	return s.loadUser(ctx, `WHERE u.id = $1`, id)
}

func (s *Service) loadUser(ctx context.Context, where string, arg any) (*userRecord, error) {
	var u userRecord
	err := s.pool.QueryRow(ctx, `
                SELECT u.id, u.email, u.display_name, u.user_type, u.status, u.password_hash
                  FROM public.users u `+where, arg).
		Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.Status, &u.PasswordHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	u.PasswordHashPresent = u.PasswordHash != nil
	return &u, nil
}

func normalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// dummyVerify burns the same CPU as a real Argon2id verification so login
// timing does not reveal whether an identifier exists.
func dummyVerify(password string) {
	_ = VerifyPassword(password, "argon2id$v=19$m=65536,t=2,p=2$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000")
}

func errPasswordRowNotUpdated() error {
	return apperrors.InternalError().WithDetail("reason", "password row not updated")
}
