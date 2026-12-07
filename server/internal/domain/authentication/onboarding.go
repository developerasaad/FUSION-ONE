// Copyright (c) 2026 developerasaad
// All rights reserved.

// Onboarding + contact verification/change + recent verification + session
// management (the Profile security backend). Onboarding: verify a contact →
// create the first password → verify the MANDATORY email (postponable, but
// no application session until it is done). Contact changes verify the NEW
// contact first and only then persist it (the old verified contact stays
// trusted until the replacement is proven). Recent verification is the
// server-authoritative proof-of-identity window: login MFA initializes it,
// the identity-verification flow refreshes it, and sensitive security
// operations require it fresh — the backend owns the decision, React never
// decides whether authentication is fresh enough.
package authentication

import (
	"context"
	"errors"
	"strings"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// ── Onboarding ───────────────────────────────────────────────────────────────

// OnboardingStartResult opens (or resumes) the onboarding state.
type OnboardingStartResult struct {
	PreauthToken  string
	TransactionID string
	State         AccountAccessState
	Channels      []string // the contacts the user MAY verify right now
	NextStep      string
}

// onboardingChannels lists the contacts available for the NEXT onboarding
// verification: email always (mandatory identity); WhatsApp only when a
// phone is configured (an email-only account never sees a WhatsApp choice
// that cannot work).
func onboardingChannels(id AccountIdentity) []string {
	channels := []string{"email"}
	if id.PhoneNumber != "" {
		channels = append(channels, "whatsapp")
	}
	return channels
}

// OnboardingStartByEmail opens the onboarding flow from the account-setup
// page: the user identifies the provisioned account through its mandatory
// EMAIL (the only account-setup lookup identity — a phone number never
// identifies an account). There is no password yet, and none is required
// to START: the contact proof IS the onboarding identity.
//
// A transaction opens only for an account in an onboarding state (not
// ready, not blocked). Unknown emails and already-set-up accounts return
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
	if state == StateReady || state == StateBlocked {
		return nil, nil // uniform (a ready account signs in normally)
	}
	raw, txn, err := s.createPreauthTxn(ctx, user.ID, "onboarding", ip, userAgent)
	if err != nil {
		return nil, err
	}
	return &OnboardingStartResult{
		PreauthToken:  raw,
		TransactionID: txn.ID,
		State:         state,
		Channels:      onboardingChannels(identity),
		NextStep:      OnboardingNextStep(state),
	}, nil
}

// OnboardingVerify verifies the current onboarding code and marks the
// verified contact. Email verification on an onboarding transaction
// completes the mandatory-email requirement.
func (s *Service) OnboardingVerify(ctx context.Context, preauthToken, code string) (*PreauthStepResult, error) {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "onboarding")
	if err != nil {
		return nil, err
	}
	ch, err := s.verifyChallenge(ctx, txn, code)
	if err != nil {
		return nil, err
	}
	switch ch.Channel {
	case "email":
		if _, err := s.pool.Exec(ctx, `
			UPDATE public.users SET email_verified_at = now() WHERE id = $1 AND email_verified_at IS NULL`,
			txn.UserID); err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
	case "whatsapp":
		if _, err := s.pool.Exec(ctx, `
			UPDATE public.users SET phone_verified_at = now() WHERE id = $1 AND phone_number IS NOT NULL AND phone_verified_at IS NULL`,
			txn.UserID); err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
	}
	s.audit(ctx, txn.UserID, "auth.contact_verified", "user", txn.UserID, map[string]string{"channel": ch.Channel})
	// A completed verification consumes the transaction's purpose; open a
	// fresh onboarding transaction so the flow can continue (password
	// creation / email verification) — the handler re-issues the cookie.
	return s.OnboardingRelaunch(ctx, txn.UserID)
}

// PreauthStepResult is the outcome of one completed preauth step: the
// FRESH preauth cookie token (a completed step consumes its transaction
// and opens a new one) plus the safe resume status.
type PreauthStepResult struct {
	PreauthToken string
	Status       *PreauthStatus
}

// OnboardingRelaunch opens a fresh onboarding transaction after a step
// completed (the caller sets the new cookie).
func (s *Service) OnboardingRelaunch(ctx context.Context, userID string) (*PreauthStepResult, error) {
	identity, err := s.loadIdentity(ctx, userID)
	if err != nil {
		return nil, err
	}
	raw, txn, err := s.createPreauthTxn(ctx, userID, "onboarding", "", "")
	if err != nil {
		return nil, err
	}
	status := &PreauthStatus{
		Purpose:   txn.Purpose,
		ExpiresAt: txn.ExpiresAt,
		NextStep:  OnboardingNextStep(DeriveAccountState(identity)),
		Stage:     "start",
	}
	return &PreauthStepResult{PreauthToken: raw, Status: status}, nil
}

// OnboardingSetPassword creates the FIRST password. Enforced HERE (not
// only in React): at least one configured contact must be verified.
func (s *Service) OnboardingSetPassword(ctx context.Context, preauthToken, newPassword string) (*PreauthStepResult, error) {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "onboarding")
	if err != nil {
		return nil, err
	}
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return nil, err
	}
	if identity.HasPassword {
		return nil, apperrors.New("PASSWORD_ALREADY_SET", 409, apperrors.CategoryConflict,
			"A password already exists. Use reset password instead.")
	}
	if !MayCreatePassword(identity) {
		return nil, apperrors.New("CONTACT_VERIFICATION_REQUIRED", 403, apperrors.CategoryAuthorization,
			"Verify your email or phone before creating your password.")
	}
	if err := ValidateNewPassword(newPassword); err != nil {
		return nil, err
	}
	hash, err := HashPassword(newPassword)
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE public.users
		   SET password_hash = $1, password_algo = 'argon2id', password_updated_at = now()
		 WHERE id = $2 AND password_hash IS NULL`, hash, txn.UserID)
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	if tag.RowsAffected() != 1 {
		return nil, apperrors.New("PASSWORD_ALREADY_SET", 409, apperrors.CategoryConflict,
			"A password already exists. Use reset password instead.")
	}
	s.audit(ctx, txn.UserID, "auth.password_created", "user", txn.UserID, nil)
	// Alerts (0067): the completed setup resolves the user's
	// setup-pending condition (best effort — the password outcome
	// already stands).
	if _, alertErr := s.pool.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, txn.UserID); alertErr != nil {
		s.log.Warn("alert maintenance failed", "action", "user_setup_resolved", "cause", alertErr.Error())
	}
	return s.OnboardingRelaunch(ctx, txn.UserID)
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
// the authenticated user and delivers the code through the requested
// VERIFIED channel (empty channel = the user's valid preferred transport).
// The transaction is a normal step_up preauth transaction — the same
// channel-agnostic OTP architecture — and the handler sets the preauth
// cookie.
func (s *Service) StartRecentVerification(ctx context.Context, userID, channel, ip, userAgent string) (*PreauthStepResult, error) {
	identity, err := s.loadIdentity(ctx, userID)
	if err != nil {
		return nil, err
	}
	if channel == "" {
		if chans := MFAChannels(identity); len(chans) > 0 {
			channel = chans[0]
		}
	}
	if channel != "email" && channel != "whatsapp" {
		return nil, apperrors.RequestInvalid().WithMessage("Choose email or WhatsApp.")
	}
	destination, ok := channelDestination(identity, channel)
	if !ok {
		return nil, apperrors.New("OTP_CHANNEL_UNAVAILABLE", 400, apperrors.CategoryAuthentication,
			"That delivery method is not verified on your account.")
	}
	raw, txn, err := s.createPreauthTxn(ctx, userID, "step_up", ip, userAgent)
	if err != nil {
		return nil, err
	}
	ch, err := s.deliverCode(ctx, txn, channel, destination, maskedDestination(channel, destination), false)
	if err != nil {
		return nil, err
	}
	s.audit(ctx, userID, "auth.identity_verification_started", "user", userID, map[string]string{"channel": channel})
	return &PreauthStepResult{PreauthToken: raw, Status: s.challengeStatusShape(ctx, ch, identity, "step_up", txn.ExpiresAt)}, nil
}

// CompleteRecentVerification verifies the identity-verification code and
// refreshes the CURRENT session's recent_verification_at (the proof of
// identity is per-session — a verification in this session never refreshes
// a different session's window).
func (s *Service) CompleteRecentVerification(ctx context.Context, preauthToken, code, currentSessionID string) error {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "step_up")
	if err != nil {
		return err
	}
	if _, err := s.verifyChallenge(ctx, txn, code); err != nil {
		return err
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE public.app_sessions
		   SET recent_verification_at = now()
		 WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()`,
		currentSessionID, txn.UserID)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	if tag.RowsAffected() != 1 {
		return errPreauthInvalid
	}
	s.audit(ctx, txn.UserID, "auth.identity_verified", "user", txn.UserID, nil)
	return nil
}

// ── Contact verification/change (recent-verification gated) ─────────────────

// StartEmailChange opens an email-change transaction: the OTP goes to the
// NEW address; the old verified email stays trusted until the new one is
// proven. The session's proof of identity must be fresh (recent
// verification).
func (s *Service) StartEmailChange(ctx context.Context, userID, newEmail, ip, userAgent string, recentVerificationAt *time.Time) (*PreauthStepResult, error) {
	if err := s.requireRecentVerification(recentVerificationAt); err != nil {
		return nil, err
	}
	normalized := normalizeEmail(newEmail)
	if normalized == "" || !strings.Contains(normalized, "@") {
		return nil, apperrors.RequestInvalid().WithMessage("Enter a valid email address.")
	}
	// Uniqueness pre-check (friendly); the DB unique constraint is the
	// hard backstop.
	existing, err := s.loadUserByEmail(ctx, normalized)
	if err != nil {
		return nil, err
	}
	if existing != nil && existing.ID != userID {
		return nil, apperrors.New("EMAIL_ALREADY_IN_USE", 409, apperrors.CategoryConflict,
			"That email address is already in use.")
	}
	// The email-change transaction carries the PENDING destination (the
	// new address awaiting proof) on the transaction row — the trusted
	// verified email on the user row is never overwritten before the
	// replacement is proven.
	raw, txn, err := s.createPreauthTxn(ctx, userID, "email_change", ip, userAgent)
	if err != nil {
		return nil, err
	}
	if _, err := s.pool.Exec(ctx, `
		UPDATE public.auth_transactions SET pending_destination = $1, updated_at = now() WHERE id = $2`,
		normalized, txn.ID); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	ch, err := s.deliverCode(ctx, txn, "email", normalized, maskedDestination("email", normalized), false)
	if err != nil {
		return nil, err
	}
	resendAt := ch.CreatedAt.Add(s.otp.ResendCooldown)
	return &PreauthStepResult{PreauthToken: raw, Status: &PreauthStatus{
		Purpose: "email_change", Stage: "otp", Channel: ch.Channel,
		DestinationMask:   ch.DestinationMask,
		ResendAvailableAt: &resendAt,
		ExpiresAt:         txn.ExpiresAt,
	}}, nil
}

// ConfirmEmailChange verifies the code (delivered to the NEW address)
// and persists it as the verified email. The old verified email stayed
// trusted the whole time; only a successful proof replaces it.
func (s *Service) ConfirmEmailChange(ctx context.Context, preauthToken, code string) error {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "email_change")
	if err != nil {
		return err
	}
	if txn.PendingDestination == nil || *txn.PendingDestination == "" {
		return errPreauthInvalid
	}
	if _, err := s.verifyChallenge(ctx, txn, code); err != nil {
		return err
	}
	newEmail := *txn.PendingDestination
	if _, err := s.pool.Exec(ctx, `
		UPDATE public.users SET email = $1, email_verified_at = now() WHERE id = $2`,
		newEmail, txn.UserID); err != nil {
		if isUniqueViolation(err) {
			// Another account claimed the address between start and proof.
			return apperrors.New("EMAIL_ALREADY_IN_USE", 409, apperrors.CategoryConflict,
				"That email address is already in use.")
		}
		return apperrors.InternalError().WithCause(err)
	}
	s.audit(ctx, txn.UserID, "auth.email_changed", "user", txn.UserID,
		map[string]string{"email": maskedDestination("email", newEmail)})
	return nil
}

// isUniqueViolation reports whether a PostgreSQL error is a unique-
// constraint violation (23505).
func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	if errors.As(err, &pgErr) {
		return pgErr.SQLState() == "23505"
	}
	return false
}

// ContactState is the caller's own contact snapshot for the Profile
// security surface (session-scoped).
type ContactState struct {
	Email                    string     `json:"email"`
	EmailVerified            bool       `json:"emailVerified"`
	PhoneNumber              *string    `json:"phoneNumber"`
	PhoneVerified            bool       `json:"phoneVerified"`
	PreferredMFA             *string    `json:"preferredMfaChannel"`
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
	state := &ContactState{
		Email:         identity.Email,
		EmailVerified: identity.EmailVerified,
		PhoneVerified: identity.PhoneVerified,
	}
	if identity.PhoneNumber != "" {
		state.PhoneNumber = &identity.PhoneNumber
	}
	if identity.PreferredMFA != "" {
		state.PreferredMFA = &identity.PreferredMFA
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

// ── Session management (Profile security) ────────────────────────────────────

// SessionView is one listed session. AuthMethod/MFAChannel carry the
// session's authentication provenance (every live session was created
// through password + OTP MFA).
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
	return out, nil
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

// SetPreferredMFAChannel persists the user's preferred verification
// method (email or WhatsApp). A WhatsApp preference requires a VERIFIED
// phone — enforced here and pinned transactionally by the DB constraint
// (users_preferred_mfa_requires_verified_phone).
func (s *Service) SetPreferredMFAChannel(ctx context.Context, userID, channel string) error {
	if channel != "email" && channel != "whatsapp" {
		return apperrors.RequestInvalid().WithMessage("Choose email or WhatsApp.")
	}
	identity, err := s.loadIdentity(ctx, userID)
	if err != nil {
		return err
	}
	if channel == "whatsapp" && !(identity.PhoneNumber != "" && identity.PhoneVerified) {
		return apperrors.New("OTP_CHANNEL_UNAVAILABLE", 400, apperrors.CategoryAuthentication,
			"Verify a WhatsApp number before choosing it as your verification method.")
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE public.users SET preferred_mfa_channel = $1 WHERE id = $2`,
		channel, userID)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	if tag.RowsAffected() != 1 {
		return errPasswordRowNotUpdated()
	}
	s.audit(ctx, userID, "auth.mfa_preference_changed", "user", userID, map[string]string{"channel": channel})
	return nil
}

// StartPhoneChange opens a phone-add/change transaction: the OTP goes to
// the NEW number (the pending destination); the old verified phone stays
// trusted until the replacement is proven. The session's proof of
// identity must be fresh — verifying the NEW destination is a separate,
// additional proof from the recent identity verification.
func (s *Service) StartPhoneChange(ctx context.Context, userID, newPhone, ip, userAgent string, recentVerificationAt *time.Time) (*PreauthStepResult, error) {
	if err := s.requireRecentVerification(recentVerificationAt); err != nil {
		return nil, err
	}
	normalized, err := normalizeE164(newPhone)
	if err != nil {
		return nil, apperrors.RequestInvalid().WithMessage("Enter a valid phone number in international format (for example +919876543210).")
	}
	raw, txn, err := s.createPreauthTxn(ctx, userID, "phone_change", ip, userAgent)
	if err != nil {
		return nil, err
	}
	if _, err := s.pool.Exec(ctx, `
		UPDATE public.auth_transactions SET pending_destination = $1, updated_at = now() WHERE id = $2`,
		normalized, txn.ID); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	ch, err := s.deliverCode(ctx, txn, "whatsapp", normalized, maskedDestination("whatsapp", normalized), false)
	if err != nil {
		return nil, err
	}
	resendAt := ch.CreatedAt.Add(s.otp.ResendCooldown)
	return &PreauthStepResult{PreauthToken: raw, Status: &PreauthStatus{
		Purpose: "phone_change", Stage: "otp", Channel: ch.Channel,
		DestinationMask:   ch.DestinationMask,
		ResendAvailableAt: &resendAt,
		ExpiresAt:         txn.ExpiresAt,
	}}, nil
}

// ConfirmPhoneChange verifies the code (delivered to the NEW number) and
// persists it as the verified phone (first-time add or replacement).
func (s *Service) ConfirmPhoneChange(ctx context.Context, preauthToken, code string) error {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "phone_change")
	if err != nil {
		return err
	}
	if txn.PendingDestination == nil || *txn.PendingDestination == "" {
		return errPreauthInvalid
	}
	if _, err := s.verifyChallenge(ctx, txn, code); err != nil {
		return err
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE public.users
		   SET phone_number = $1, phone_verified_at = now()
		 WHERE id = $2`, *txn.PendingDestination, txn.UserID)
	if err != nil {
		if isUniqueViolation(err) {
			// Another account claimed the number between start and proof.
			return apperrors.New("PHONE_ALREADY_IN_USE", 409, apperrors.CategoryConflict,
				"That phone number is already in use.")
		}
		return apperrors.InternalError().WithCause(err)
	}
	if tag.RowsAffected() != 1 {
		return apperrors.InternalError().WithDetail("reason", "user row not updated")
	}
	s.audit(ctx, txn.UserID, "auth.phone_changed", "user", txn.UserID,
		map[string]string{"phone": maskedDestination("whatsapp", *txn.PendingDestination)})
	return nil
}

// RemovePhone removes the optional WhatsApp security contact. Requires a
// fresh recent verification — the user already proved their identity in
// this session, so NO OTP is sent to the phone being removed. If WhatsApp
// was the preferred verification method, the preference atomically falls
// back to email in the SAME update (pinned by the DB constraint: a
// WhatsApp preference can never survive without a verified phone).
func (s *Service) RemovePhone(ctx context.Context, userID string, recentVerificationAt *time.Time) error {
	if err := s.requireRecentVerification(recentVerificationAt); err != nil {
		return err
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE public.users
		   SET phone_number = NULL,
		       phone_verified_at = NULL,
		       preferred_mfa_channel = CASE WHEN preferred_mfa_channel = 'whatsapp' THEN 'email'
		                                    ELSE preferred_mfa_channel END
		 WHERE id = $1 AND phone_number IS NOT NULL`, userID)
	if err != nil {
		if isUniqueViolation(err) {
			// Unreachable (the row-level constraint is satisfied by the
			// same atomic fallback) — kept as a fail-closed backstop.
			return apperrors.InternalError().WithDetail("reason", "preferred-channel invariant violated")
		}
		return apperrors.InternalError().WithCause(err)
	}
	if tag.RowsAffected() != 1 {
		return apperrors.New("PHONE_NOT_CONFIGURED", 409, apperrors.CategoryConflict,
			"No WhatsApp number is configured on this account.")
	}
	s.audit(ctx, userID, "auth.phone_removed", "user", userID, nil)
	return nil
}

// normalizeE164 canonicalizes a phone number to +countrydigits form (10
// digit Indian numbers gain the +91 market context).
func normalizeE164(raw string) (string, error) {
	digits := digitsOnly(raw)
	switch {
	case strings.HasPrefix(strings.TrimSpace(raw), "+") && len(digits) >= 8 && len(digits) <= 15:
		return "+" + digits, nil
	case len(digits) == 10:
		return "+91" + digits, nil
	default:
		return "", apperrors.RequestInvalid().WithMessage("Enter a valid phone number.")
	}
}

func digitsOnly(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// mintFreshFor decides whether a send to the requested channel must mint a
// FRESH proof: contact-PROOF transactions (onboarding, email change,
// phone change) target exactly ONE destination per challenge — choosing a
// DIFFERENT contact to prove is a new proof (the previous code to the
// other contact dies), never a transport switch of the same verification.
// Login, password-reset, and step-up transactions deliver only to
// VERIFIED contacts, so the same active code may travel through every
// verified transport.
func mintFreshFor(txn *preauthTxn, current *authChallenge, channel string) bool {
	switch txn.Purpose {
	case "onboarding", "email_change", "phone_change":
		return current != nil && current.Channel != channel
	default:
		return false
	}
}
