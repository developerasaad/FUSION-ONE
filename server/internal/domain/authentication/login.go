// Copyright (c) 2026 developerasaad
// All rights reserved.

// The login flow: email (the ONLY account identity) + password → preauth
// transaction → mandatory email OTP → application session, plus the OTP-based
// password recovery (no links, no URL tokens anywhere). One transaction, one
// active challenge, one code — delivered to the exact email the server
// resolved from authoritative state; the browser never selects a transport
// or a destination.
package authentication

import (
	"context"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/domain/alerts"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// loginLimiterKey builds the login rate-limit key from the NORMALIZED
// email (not the raw input), so the success-path reset below can
// reconstruct the exact key from the resolved user row.
func loginLimiterKey(ip, emailAddr string) string {
	return ip + "|" + emailAddr
}

// errChannelNotAllowed is the stable machine error an obsolete request
// receives when it selects an unsupported authentication transport
// (e.g. channel "whatsapp"): the request is rejected explicitly, never
// silently reinterpreted as an email request.
var errChannelNotAllowed = apperrors.New("OTP_CHANNEL_NOT_ALLOWED", 400, apperrors.CategoryAuthentication,
	"That delivery method is not available for this verification.")

// loadIdentity loads the full identity snapshot for a user id.
func (s *Service) loadIdentity(ctx context.Context, userID string) (AccountIdentity, error) {
	var id AccountIdentity
	var role *string
	var emailVerified, passwordUpdatedAt *time.Time
	err := s.pool.QueryRow(ctx, `
                SELECT email, email_verified_at, (password_hash IS NOT NULL),
                       password_updated_at, user_type, status
                  FROM public.users WHERE id = $1`, userID).
		Scan(&id.Email, &emailVerified, &id.HasPassword, &passwordUpdatedAt, &role, &id.Status)
	if role != nil {
		id.Role = *role
	}
	if err != nil {
		if err == pgx.ErrNoRows {
			return id, apperrors.InternalError().WithDetail("reason", "user vanished mid-transaction")
		}
		return id, apperrors.InternalError().WithCause(err)
	}
	if emailVerified != nil {
		id.EmailVerified = true
	}
	id.PasswordUpdatedAt = passwordUpdatedAt
	return id, nil
}

// maskedEmail renders a masked display form of an email address (never
// the complete address).
func maskedEmail(destination string) string {
	at := strings.IndexByte(destination, '@')
	if at <= 0 {
		return "***"
	}
	local := destination[:at]
	if len(local) <= 2 {
		return local[:1] + "•••" + destination[at:]
	}
	return local[:2] + "•••" + destination[at:]
}

// purposeLabel maps a transaction purpose to the human label the email
// template renders.
func purposeLabel(purpose string) string {
	switch purpose {
	case "login_mfa":
		return "sign-in"
	case "password_reset":
		return "password reset"
	case "onboarding":
		return "account setup"
	case "email_change":
		return "email change"
	case "step_up":
		return "security confirmation"
	}
	return "verification"
}

// challengeStatusShape renders the safe post-send state for the browser:
// where the code went (masked only), the AUTHORITATIVE challenge expiry,
// the transaction expiry, when a resend becomes available, and the next
// valid operation. Channel selection and multichannel delivery state no
// longer exist — there is exactly one transport.
func (s *Service) challengeStatusShape(ctx context.Context, ch *authChallenge, purpose string, txn *preauthTxn) *PreauthStatus {
	status := &PreauthStatus{
		Purpose:              purpose,
		Stage:                "otp",
		DestinationMask:      ch.DestinationMask,
		ChallengeExpiresAt:   &ch.ExpiresAt,
		TransactionExpiresAt: txn.ExpiresAt,
	}
	if resendAt := s.resendAvailableAt(ctx, txn.ID); !resendAt.IsZero() {
		status.ResendAvailableAt = &resendAt
	}
	return status
}

// resendAvailableAt computes when the next send may be reserved: the
// transaction's latest delivery attempt plus the cooldown (the
// authoritative delivery-attempt timing, never challenge creation time).
func (s *Service) resendAvailableAt(ctx context.Context, txnID string) time.Time {
	last, ok, err := s.lastDeliveryAt(ctx, txnID)
	if err != nil || !ok {
		return time.Time{}
	}
	return last.Add(s.otp.ResendCooldown)
}

// ── Login: email + password → preauth + OTP → (verify) session ─────────

// LoginMFAResult is the stage-1 outcome.
type LoginMFAResult struct {
	PreauthToken  string
	TransactionID string
	Status        *PreauthStatus
	// Onboarding routing for incomplete accounts (no OTP sent in that
	// case — the onboarding flow owns verification).
	OnboardingState  AccountAccessState
	OnboardingUserID string
}

// LoginMFA starts the login: verify the password, then open a login-MFA
// preauth transaction and deliver the first OTP to the account's verified
// email automatically. A wrong password NEVER triggers a delivery.
// Incomplete accounts are routed into onboarding (a preauth transaction
// with purpose=onboarding is opened so the account-setup page can resume);
// role-less accounts get the explicit no-access response (never an
// onboarding detour), blocked accounts the blocked response.
func (s *Service) LoginMFA(ctx context.Context, rawEmail, password, ip, userAgent string) (*LoginMFAResult, error) {
	emailAddr := normalizeEmail(rawEmail)
	if emailAddr == "" || !strings.Contains(emailAddr, "@") || password == "" {
		return nil, apperrors.RequestInvalid().WithMessage("Enter your email address and your password.")
	}
	// The limiter keys the NORMALIZED email so a successful sign-in can
	// reset the exact bucket.
	if !s.loginLimiter.Allow(loginLimiterKey(ip, emailAddr)) {
		return nil, apperrors.New("API_RATE_LIMITED", 429, apperrors.CategoryAuthentication,
			"Too many sign-in attempts. Try again in a few minutes.").WithRetryable(true)
	}

	// Resolve the user by the canonical EMAIL identity (the only login
	// identifier there ever was).
	user, err := s.loadUserByEmail(ctx, emailAddr)
	if err != nil {
		return nil, err
	}
	if user == nil || user.PasswordHash == nil {
		dummyVerify(password)
		return nil, invalidCredentials()
	}
	if !VerifyPassword(password, *user.PasswordHash) {
		// Exactly ONE Argon2id derivation ran — the same cost as the
		// nonexistent-account dummy above — so login timing never
		// discloses account existence (a second dummy burn here would
		// be a measurable account-exists oracle).
		return nil, invalidCredentials()
	}

	// The password is proven: the guessing phase is over — clear the
	// user's failed-attempt bucket (derivable from the row) so an earlier
	// typo does not accumulate against a legitimate user.
	s.loginLimiter.Reset(loginLimiterKey(ip, user.Email))

	identity, err := s.loadIdentity(ctx, user.ID)
	if err != nil {
		return nil, err
	}

	state := DeriveAccountState(identity)
	switch state {
	case StateBlocked:
		return nil, apperrors.New("ACCOUNT_BLOCKED", 403, apperrors.CategoryAuthorization,
			"This account has been blocked.")
	case StateAppAccessRequired:
		// A role-less/unprovisioned account is never misreported as
		// awaiting email verification.
		return nil, apperrors.New("APP_ACCESS_REQUIRED", 403, apperrors.CategoryAuthorization,
			"This account does not have access to FUSION ONE.")
	case StateReady:
	default:
		// Email verification or first-password setup: route into
		// onboarding (no OTP here — the account-setup flow owns
		// verification of the exact email).
		raw, txn, err := s.createPreauthTxn(ctx, user.ID, "onboarding", ip, userAgent, "")
		if err != nil {
			return nil, err
		}
		return &LoginMFAResult{
			PreauthToken: raw, TransactionID: txn.ID,
			OnboardingState: state, OnboardingUserID: user.ID,
		}, nil
	}

	// READY: open the login-MFA transaction (password proof recorded),
	// deliver the first OTP to the account's verified email.
	raw, txn, err := s.createPreauthTxn(ctx, user.ID, "login_mfa", ip, userAgent, "")
	if err != nil {
		return nil, err
	}
	if err := s.markPasswordVerified(ctx, txn.ID); err != nil {
		return nil, err
	}
	destination := identity.Email
	ch, err := s.deliverCode(ctx, txn, destination)
	if err != nil {
		return nil, err
	}
	s.audit(ctx, user.ID, "auth.mfa_started", "user", user.ID, nil)
	return &LoginMFAResult{
		PreauthToken:  raw,
		TransactionID: txn.ID,
		Status:        s.challengeStatusShape(ctx, ch, "login_mfa", txn),
	}, nil
}

// MFAVerify completes the login: verify the OTP — revalidating purpose,
// user identity, the EXACT email destination binding, password-proof
// freshness, account status and role under the authoritative lock —
// consume the transaction, and mint a brand-new app_session (never an
// upgrade of the preauth token) ATOMICALLY with the proof consumption.
// A password change or reset after the proof was recorded invalidates
// the superseded login authorization (freshness check here + the
// invalidation writes in the password flows).
func (s *Service) MFAVerify(ctx context.Context, preauthToken, code, ip, userAgent string) (string, *Principal, error) {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "login_mfa")
	if err != nil {
		return "", nil, err
	}
	if txn.PasswordVerifiedAt == nil {
		return "", nil, errPreauthInvalid
	}
	// The account is revalidated from authoritative state at final
	// verification (status, role, verified email — the exact destination
	// the challenge must be bound to).
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return "", nil, err
	}
	if DeriveAccountState(identity) != StateReady {
		// The account degraded between stage 1 and now (blocked,
		// deprovisioned, unverified…): no session.
		return "", nil, apperrors.New("ACCOUNT_BLOCKED", 403, apperrors.CategoryAuthorization,
			"This account can no longer sign in.")
	}
	// Credential freshness: the password must not have been updated after
	// the proof this transaction carries (a reset/change supersedes the
	// login authorization; the invalidation also cancels the transaction).
	if identity.PasswordUpdatedAt != nil && txn.PasswordVerifiedAt.Before(*identity.PasswordUpdatedAt) {
		return "", nil, errPreauthInvalid
	}

	var rawSession, sessionID string
	_, err = s.consumeChallengeTx(ctx, txn, code, identity.Email, false, func(tx pgx.Tx, ch *authChallenge) error {
		var sessionErr error
		rawSession, sessionID, sessionErr = s.sessions.CreateTx(ctx, tx, txn.UserID, ip, userAgent, "password_mfa", "email")
		return sessionErr
	})
	if err != nil {
		s.audit(ctx, txn.UserID, "auth.mfa_failed", "user", txn.UserID, nil)
		// Alerts (0067): count the failure toward the repeated-failed-
		// sign-ins security incident (best effort — the verify outcome
		// already stands).
		if alertErr := alerts.RecordAuthFailure(ctx, s.pool.Pool, txn.UserID); alertErr != nil {
			s.log.Warn("security alert maintenance failed", "action", "auth_failures", "cause", alertErr.Error())
		}
		return "", nil, err
	}
	s.audit(ctx, txn.UserID, "auth.login_completed", "user", txn.UserID,
		map[string]string{"method": "password_mfa", "sessionId": sessionID})
	// Alerts (0067): a successful sign-in ends any open repeated-failed-
	// sign-ins incident for this identity (best effort).
	if alertErr := alerts.ResolveAuthFailures(ctx, s.pool.Pool, txn.UserID); alertErr != nil {
		s.log.Warn("security alert maintenance failed", "action", "auth_failures_resolve", "cause", alertErr.Error())
	}
	user, err := s.loadUserByID(ctx, txn.UserID)
	if err != nil {
		return "", nil, err
	}
	return rawSession, &Principal{ID: user.ID, Email: user.Email, DisplayName: user.DisplayName, Role: derefString(user.Role)}, nil
}

// SendCurrentCode delivers the CURRENT code of the transaction resolved
// from the preauth cookie to the exact destination the server resolves
// for the transaction's purpose. The SAME active code is re-delivered
// when the challenge is usable — a resend never mints a new OTP, never
// resets expiry, never resets attempts, and never widens the
// brute-force budget. When the current challenge is no longer usable
// (expired or exhausted), a NEW code is minted (the explicit
// regeneration policy — bounded by the same cooldown, send, and
// attempt budgets).
//
// A request that selects an obsolete transport ("whatsapp") is rejected
// explicitly; it is never silently reinterpreted as an email request.
func (s *Service) SendCurrentCode(ctx context.Context, preauthToken, channel string) (*PreauthStatus, error) {
	if channel != "" && channel != "email" {
		return nil, errChannelNotAllowed
	}
	txn, err := s.resolvePreauthTxnAny(ctx, preauthToken)
	if err != nil {
		return nil, err
	}
	if txn.Purpose == "login_mfa" && txn.PasswordVerifiedAt == nil {
		return nil, errPreauthInvalid
	}
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return nil, err
	}
	destination, ok := sendDestination(txn, identity)
	if !ok {
		// The destination the transaction was opened against is no
		// longer valid on the account (e.g. a reset/recovery transaction
		// whose email is no longer verified).
		return nil, errPreauthInvalid
	}

	ch, err := s.deliverCode(ctx, txn, destination)
	if err != nil {
		return nil, err
	}
	// Telemetry distinction: re-delivering the still-active code vs a
	// first/new code.
	s.audit(ctx, txn.UserID, "auth.code_sent", "user", txn.UserID,
		map[string]string{"purpose": txn.Purpose})
	return s.challengeStatusShape(ctx, ch, txn.Purpose, txn), nil
}

// sendDestination resolves the delivery destination for the
// transaction's purpose (server-side only — the browser never supplies
// a destination):
//   - login_mfa / password_reset / step_up: the account's VERIFIED email;
//   - onboarding: the account's CONFIGURED email (proving it is the
//     point of the flow);
//   - email_change: the exact pending replacement address awaiting
//     proof.
func sendDestination(txn *preauthTxn, identity AccountIdentity) (string, bool) {
	switch txn.Purpose {
	case "email_change":
		if txn.PendingDestination == nil || *txn.PendingDestination == "" {
			return "", false
		}
		return *txn.PendingDestination, true
	case "onboarding":
		return identity.Email, identity.Email != ""
	default:
		return identity.Email, identity.EmailVerified
	}
}

// PreauthStatus is the safe resume surface for the browser: purpose,
// stage, the masked email destination, the AUTHORITATIVE challenge
// expiry, the transaction expiry, resend availability, and the next
// valid operation — nothing else.
type PreauthStatus struct {
	Purpose              string     `json:"purpose"`
	Stage                string     `json:"stage"`
	DestinationMask      string     `json:"destinationMask,omitempty"`
	ChallengeExpiresAt   *time.Time `json:"challengeExpiresAt,omitempty"`
	TransactionExpiresAt time.Time  `json:"transactionExpiresAt"`
	ResendAvailableAt    *time.Time `json:"resendAvailableAt,omitempty"`
	NextStep             string     `json:"nextStep"`
}

// PreauthStatus resolves the current preauth state from the cookie (any
// purpose; only non-secret values are returned).
func (s *Service) PreauthStatus(ctx context.Context, preauthToken string) (*PreauthStatus, error) {
	if preauthToken == "" {
		return nil, errPreauthInvalid
	}
	txn, err := s.resolvePreauthTxnAny(ctx, preauthToken)
	if err != nil {
		return nil, err
	}
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return nil, err
	}
	status := &PreauthStatus{
		Purpose:              txn.Purpose,
		TransactionExpiresAt: txn.ExpiresAt,
		NextStep:             OnboardingNextStep(DeriveAccountState(identity)),
	}
	if ch, _ := s.activeChallenge(ctx, txn.ID); ch != nil {
		status.Stage = "otp"
		status.DestinationMask = ch.DestinationMask
		status.ChallengeExpiresAt = &ch.ExpiresAt
		if resendAt := s.resendAvailableAt(ctx, txn.ID); !resendAt.IsZero() {
			status.ResendAvailableAt = &resendAt
		}
	} else {
		status.Stage = "start"
	}
	return status, nil
}

// ── Password reset via OTP (no links) ────────────────────────────────────

// ForgotPasswordStart is enumeration-resistant: the response is uniform
// whether the email resolves, the account is eligible, or the delivery
// fails — the OTP flows only to the VERIFIED stored email of a resolved
// eligible account (only the verified account email may authorize
// password recovery; proving email ownership is a DIFFERENT proof from
// knowing the password — the reset transaction carries NO password
// proof). It returns the raw preauth token when a reset transaction
// actually opened ("" otherwise — the handler then sets a random DECOY
// cookie so Set-Cookie presence never discloses account existence to an
// HTTP-level prober). The account is identified by EMAIL ONLY.
func (s *Service) ForgotPasswordStart(ctx context.Context, rawEmail, ip, userAgent string) (string, error) {
	emailAddr := normalizeEmail(rawEmail)
	if emailAddr == "" || !strings.Contains(emailAddr, "@") {
		return "", apperrors.RequestInvalid().WithMessage("Enter your email address.")
	}
	if !s.resetLimiter.Allow(ip) {
		return "", nil // silent (non-disclosing)
	}
	user, err := s.loadUserByEmail(ctx, emailAddr)
	if err != nil {
		return "", err // logged server-side; uniform response below
	}
	if user == nil || !user.PasswordHashPresent || user.Status != "active" || derefString(user.Role) == "" {
		return "", nil // uniform
	}
	identity, err := s.loadIdentity(ctx, user.ID)
	if err != nil {
		return "", err
	}
	if !identity.EmailVerified {
		return "", nil // only the verified email authorizes recovery — uniform
	}
	raw, txn, err := s.createPreauthTxn(ctx, user.ID, "password_reset", ip, userAgent, "")
	if err != nil {
		return "", err
	}
	if _, err := s.deliverCode(ctx, txn, identity.Email); err != nil {
		// Delivery failure must not disclose account existence — uniform
		// success; the user retries.
		s.log.Warn("password-reset OTP delivery failed (uniform response)", "cause", err.Error())
	}
	s.audit(ctx, user.ID, "auth.password_reset_requested", "user", user.ID, nil)
	return raw, nil
}

// ResetPasswordWithOTP completes the reset. The proposed password is
// VALIDATED (and its Argon2id hash prepared outside any lock) BEFORE the
// OTP is consumed — an invalid password proposal never destroys the
// recovery authorization. The proof consumption and the protected
// mutation run in ONE database transaction:
//
//	validate + consume the OTP (bound to the exact verified email),
//	update the password + credential lifecycle metadata,
//	revoke every session,
//	cancel every other live authentication transaction of the user
//	(the superseded login and recovery proofs).
//
// A genuine database failure rolls the whole thing back — the recovery
// authorization survives a failed attempt.
func (s *Service) ResetPasswordWithOTP(ctx context.Context, preauthToken, code, newPassword string) error {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "password_reset")
	if err != nil {
		return err
	}
	if err := ValidateNewPassword(newPassword); err != nil {
		return err
	}
	hash, err := HashPassword(newPassword)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return err
	}
	if !identity.EmailVerified || identity.Status != "active" {
		// Only a verified ACTIVE account may complete a recovery (a block
		// that lands mid-transaction freezes the outstanding proof).
		return errPreauthInvalid
	}
	_, err = s.consumeChallengeTx(ctx, txn, code, identity.Email, false, func(tx pgx.Tx, ch *authChallenge) error {
		tag, err := tx.Exec(ctx, `
                        UPDATE public.users
                           SET password_hash = $1, password_algo = 'argon2id', password_updated_at = now()
                         WHERE id = $2`, hash, txn.UserID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return apperrors.InternalError().WithDetail("reason", "password row not updated")
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.app_sessions
                           SET revoked_at = now(), revoked_reason = 'password_reset'
                         WHERE user_id = $1 AND revoked_at IS NULL`, txn.UserID); err != nil {
			return err
		}
		// Superseded proofs: every other live transaction (login
		// authorizations, any onboarding continuation) is cancelled with
		// the password change.
		return cancelLiveTxnsTx(ctx, tx, txn.UserID, txn.ID, "password_superseded")
	})
	if err != nil {
		return err
	}
	s.audit(ctx, txn.UserID, "auth.password_reset_completed", "user", txn.UserID, nil)
	return nil
}

func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
