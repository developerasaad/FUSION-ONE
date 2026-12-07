// Copyright (c) 2026 developerasaad
// All rights reserved.

// The login flow: email (the ONLY account identity) + password → preauth
// transaction → mandatory OTP MFA → application session, plus the OTP-based
// password recovery (no links, no URL tokens anywhere). The OTP challenge
// is channel-agnostic: one transaction, one active challenge, one code —
// deliverable through every VERIFIED transport (email or WhatsApp) without
// minting a new code.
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

// errChannelNotAllowed is the stable machine error a send request receives
// when it asks for a transport that is invalid for the current verification
// purpose (e.g. "send the phone-change code to email"). The browser hides
// the disallowed button, but the backend owns the decision — a direct API
// request can never bypass it. CategoryAuthentication keeps it with the
// other OTP policy errors (OTP_CHANNEL_UNAVAILABLE / OTP_RESEND_COOLDOWN).
var errChannelNotAllowed = apperrors.New("OTP_CHANNEL_NOT_ALLOWED", 400, apperrors.CategoryAuthentication,
	"That delivery method is not available for this verification.")

// loadIdentity loads the full identity snapshot for a user id.
func (s *Service) loadIdentity(ctx context.Context, userID string) (AccountIdentity, error) {
	var id AccountIdentity
	var phone, preferred, role *string
	var emailVerified, phoneVerified *time.Time
	err := s.pool.QueryRow(ctx, `
                SELECT email, email_verified_at, password_hash IS NOT NULL,
                       phone_number, phone_verified_at, user_type, status, preferred_mfa_channel
                  FROM public.users WHERE id = $1`, userID).
		Scan(&id.Email, &emailVerified, &id.HasPassword, &phone, &phoneVerified,
			&role, &id.Status, &preferred)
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
	if phone != nil {
		id.PhoneNumber = *phone
	}
	if phoneVerified != nil {
		id.PhoneVerified = true
	}
	if preferred != nil {
		id.PreferredMFA = *preferred
	}
	return id, nil
}

// maskedDestination renders a masked display form (never the complete
// contact).
func maskedDestination(channel, destination string) string {
	if channel == "email" {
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
	// Phone: last 4 digits.
	if len(destination) <= 4 {
		return "••••"
	}
	return "••••" + destination[len(destination)-4:]
}

// channelDestination resolves the verified destination for a channel from
// the identity (the browser NEVER supplies it). Phone is a SECONDARY
// VERIFICATION TRANSPORT only: it must be verified before any code may be
// delivered to it, and it is never an account identity.
func channelDestination(id AccountIdentity, channel string) (destination string, ok bool) {
	switch channel {
	case "email":
		return id.Email, id.EmailVerified
	case "whatsapp":
		return id.PhoneNumber, id.PhoneNumber != "" && id.PhoneVerified
	}
	return "", false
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
	case "phone_change":
		return "phone verification"
	case "step_up":
		return "security confirmation"
	}
	return "verification"
}

// DeliveredDestination is one transport the current code was delivered
// through (display state for the browser — masked only).
type DeliveredDestination struct {
	Channel         string `json:"channel"`
	DestinationMask string `json:"destinationMask"`
}

// deliveredTransports lists the DISTINCT transports the transaction's
// CURRENT challenge code was delivered through (email and/or WhatsApp) —
// the "we sent the same verification code to…" display state.
func (s *Service) deliveredTransports(ctx context.Context, challengeID string) []DeliveredDestination {
	rows, err := s.pool.Query(ctx, `
                SELECT DISTINCT transport, destination_masked
                  FROM public.auth_challenge_deliveries
                 WHERE challenge_id = $1 AND status = 'sent'
                 ORDER BY transport`, challengeID)
	if err != nil {
		return []DeliveredDestination{}
	}
	defer rows.Close()
	out := []DeliveredDestination{}
	for rows.Next() {
		var d DeliveredDestination
		if err := rows.Scan(&d.Channel, &d.DestinationMask); err != nil {
			return out
		}
		out = append(out, d)
	}
	return out
}

// allowedChannelsForPurpose returns the channels a verification code MAY be
// delivered through for the given transaction purpose — the source of truth
// the browser consumes to decide which "Send code to …" buttons to render.
//
// Purpose-aware delivery (mandate): the same active OTP may travel through
// any VERIFIED account transport for identity verification (login MFA,
// password recovery, recent verification / step-up) — but a NEW-contact
// ownership proof (email change, phone change) is deliverable ONLY to the
// pending NEW contact being proven. Onboarding offers every CONFIGURED
// contact (proving either is a separate proof, never a transport switch of
// the same code).
func allowedChannelsForPurpose(purpose string, identity AccountIdentity) []string {
	switch purpose {
	case "email_change":
		// The OTP proves the NEW email — email is the only transport.
		return []string{"email"}
	case "phone_change":
		// The OTP proves the NEW phone — WhatsApp is the only transport.
		return []string{"whatsapp"}
	case "onboarding":
		return onboardingChannels(identity)
	default:
		// login_mfa / password_reset / step_up: every VERIFIED transport.
		return MFAChannels(identity)
	}
}

// validateChannelForPurpose enforces the purpose-aware delivery rule BEFORE
// any destination resolution or provider call: a request for an invalid
// transport for the current verification purpose fails with the stable
// machine error OTP_CHANNEL_NOT_ALLOWED (the browser hides the button, but
// the backend owns the decision — a direct API request can never bypass it).
func validateChannelForPurpose(purpose, channel string) error {
	switch purpose {
	case "email_change":
		if channel != "email" {
			return errChannelNotAllowed
		}
	case "phone_change":
		if channel != "whatsapp" {
			return errChannelNotAllowed
		}
	}
	return nil
}

// challengeStatusShape renders the safe post-send state for the browser:
// where the code went, which OTHER verified transports may carry the SAME
// code (per the purpose-aware delivery rule), when a resend becomes
// available, and the expiry.
func (s *Service) challengeStatusShape(ctx context.Context, ch *authChallenge, identity AccountIdentity, purpose string, expiresAt time.Time) *PreauthStatus {
	resendAt := ch.CreatedAt.Add(s.otp.ResendCooldown)
	status := &PreauthStatus{
		Purpose:           purpose,
		Stage:             "otp",
		Channel:           ch.Channel,
		DestinationMask:   ch.DestinationMask,
		DeliveredTo:       s.deliveredTransports(ctx, ch.ID),
		ResendAvailableAt: &resendAt,
		ExpiresAt:         expiresAt,
	}
	if identity != (AccountIdentity{}) {
		status.Channels = allowedChannelsForPurpose(purpose, identity)
	}
	return status
}

// ── Login: email + password → preauth + OTP → (verify) session ─────────

// LoginMFAResult is the stage-1 outcome.
type LoginMFAResult struct {
	PreauthToken  string // the raw cookie value
	TransactionID string
	Status        *PreauthStatus
	// Onboarding routing for incomplete accounts (no OTP sent in that
	// case — the onboarding flow owns verification).
	OnboardingState  AccountAccessState
	OnboardingUserID string
}

// LoginMFA starts the login: verify the password, then open a login-MFA
// preauth transaction and deliver the first OTP through the user's valid
// PREFERRED transport automatically (an email-only account never sees a
// pointless method choice). A wrong password NEVER triggers a delivery.
// Incomplete accounts are routed into onboarding (a preauth transaction
// with purpose=onboarding is opened so the account-setup page can resume).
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

	// Resolve the user by the canonical EMAIL identity. A phone number is
	// never a login identifier — supplying one here simply does not match
	// an account.
	user, err := s.loadUserByEmail(ctx, emailAddr)
	if err != nil {
		return nil, err
	}
	if user == nil || user.PasswordHash == nil || !VerifyPassword(password, *user.PasswordHash) {
		dummyVerify(password)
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

	if identity.Status != "active" {
		return nil, apperrors.New("ACCOUNT_BLOCKED", 403, apperrors.CategoryAuthorization,
			"This account has been blocked.")
	}

	state := DeriveAccountState(identity)
	if state != StateReady {
		// Route into onboarding: open an onboarding transaction (no OTP
		// here — the account-setup flow picks the channel).
		raw, txn, err := s.createPreauthTxn(ctx, user.ID, "onboarding", ip, userAgent)
		if err != nil {
			return nil, err
		}
		return &LoginMFAResult{
			PreauthToken: raw, TransactionID: txn.ID,
			OnboardingState: state, OnboardingUserID: user.ID,
		}, nil
	}

	if identity.Role == "" {
		return nil, apperrors.New("APP_ACCESS_REQUIRED", 403, apperrors.CategoryAuthorization,
			"This account does not have access to FUSION ONE.")
	}

	// READY: open the login-MFA transaction and deliver the first OTP
	// through the valid preferred transport (automatic — the user is never
	// asked to pick a channel at login).
	raw, txn, err := s.createPreauthTxn(ctx, user.ID, "login_mfa", ip, userAgent)
	if err != nil {
		return nil, err
	}
	if err := s.markPasswordVerified(ctx, txn.ID); err != nil {
		return nil, err
	}
	channels := MFAChannels(identity)
	channel := channels[0]
	destination, _ := channelDestination(identity, channel)
	ch, err := s.deliverCode(ctx, txn, channel, destination, maskedDestination(channel, destination), false)
	if err != nil {
		return nil, err
	}
	s.audit(ctx, user.ID, "auth.mfa_started", "user", user.ID, map[string]string{"channel": ch.Channel})
	return &LoginMFAResult{
		PreauthToken:  raw,
		TransactionID: txn.ID,
		Status:        s.challengeStatusShape(ctx, ch, identity, "login_mfa", txn.ExpiresAt),
	}, nil
}

// MFAVerify completes the login: verify the OTP (channel-agnostic — the
// code alone, never channel+code), consume the transaction, mint a
// brand-new app_session (never an upgrade of the preauth token).
func (s *Service) MFAVerify(ctx context.Context, preauthToken, code, ip, userAgent string) (string, *Principal, error) {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "login_mfa")
	if err != nil {
		return "", nil, err
	}
	if !txn.PasswordVerified {
		return "", nil, errPreauthInvalid
	}
	ch, err := s.verifyChallenge(ctx, txn, code)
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
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return "", nil, err
	}
	if DeriveAccountState(identity) != StateReady {
		// The account degraded between stage 1 and now (disabled,
		// deprovisioned…): no session.
		s.audit(ctx, txn.UserID, "auth.login_blocked", "user", txn.UserID, nil)
		return "", nil, apperrors.New("ACCOUNT_BLOCKED", 403, apperrors.CategoryAuthorization,
			"This account can no longer sign in.")
	}
	raw, _, err := s.sessions.Create(ctx, txn.UserID, ip, userAgent, "password_mfa", ch.Channel)
	if err != nil {
		return "", nil, err
	}
	s.audit(ctx, txn.UserID, "auth.login_completed", "user", txn.UserID,
		map[string]string{"method": "password_mfa", "channel": ch.Channel})
	// Alerts (0067): a successful sign-in ends any open repeated-failed-
	// sign-ins incident for this identity (best effort).
	if alertErr := alerts.ResolveAuthFailures(ctx, s.pool.Pool, txn.UserID); alertErr != nil {
		s.log.Warn("security alert maintenance failed", "action", "auth_failures_resolve", "cause", alertErr.Error())
	}
	user, err := s.loadUserByID(ctx, txn.UserID)
	if err != nil {
		return "", nil, err
	}
	return raw, &Principal{ID: user.ID, Email: user.Email, DisplayName: user.DisplayName, Role: derefString(user.Role)}, nil
}

// SendCurrentCode delivers the CURRENT code of the transaction resolved
// from the preauth cookie through the requested verified channel (an
// empty channel means the challenge's current channel). The SAME active
// code is re-delivered when the challenge is usable — transport switching
// never mints a new OTP, never resets expiry, never resets attempts, and
// never widens the brute-force budget. When the current challenge is no
// longer usable (expired or exhausted), a NEW code is minted through the
// requested channel (the explicit regeneration policy — bounded by the
// same cooldown, send, and attempt budgets).
//
// The destination is resolved from the transaction's purpose:
//   - login_mfa / password_reset / step_up: the account's VERIFIED contacts;
//   - onboarding: the account's CONFIGURED contacts (verification state
//     irrelevant — proving them is the point);
//   - email_change / phone_change: the pending NEW contact awaiting proof.
func (s *Service) SendCurrentCode(ctx context.Context, preauthToken, channel string) (*PreauthStatus, error) {
	txn, err := s.resolvePreauthTxnAny(ctx, preauthToken)
	if err != nil {
		return nil, err
	}
	if txn.Purpose == "login_mfa" || txn.Purpose == "password_reset" {
		if !txn.PasswordVerified {
			return nil, errPreauthInvalid
		}
	}
	identity, err := s.loadIdentity(ctx, txn.UserID)
	if err != nil {
		return nil, err
	}

	// Resolve the default channel from the active challenge (the code's
	// current transport) when the caller did not choose one.
	current, err := s.activeChallenge(ctx, txn.ID)
	if err != nil {
		return nil, err
	}
	if channel == "" {
		if current != nil {
			channel = current.Channel
		} else {
			switch txn.Purpose {
			case "email_change", "phone_change":
				channel = pendingDestinationChannel(txn)
			default:
				if chans := MFAChannels(identity); len(chans) > 0 {
					channel = chans[0]
				}
			}
		}
	}
	if channel != "email" && channel != "whatsapp" {
		return nil, apperrors.RequestInvalid().WithMessage("Choose email or WhatsApp.")
	}
	// Purpose-aware delivery enforcement (mandate): a NEW-contact ownership
	// proof (email change, phone change) is deliverable ONLY to the pending
	// NEW contact — a request for any other transport fails with the stable
	// machine error OTP_CHANNEL_NOT_ALLOWED. The browser hides the button;
	// the backend owns the decision (a direct API request can never bypass
	// it). Identity verification (login/reset/step-up) accepts any verified
	// transport and re-delivers the SAME active code.
	if err := validateChannelForPurpose(txn.Purpose, channel); err != nil {
		return nil, err
	}

	destination, ok := sendDestination(txn, identity, channel)
	if !ok {
		return nil, apperrors.New("OTP_CHANNEL_UNAVAILABLE", 400, apperrors.CategoryAuthentication,
			"That delivery method is not available for your account.")
	}

	ch, err := s.deliverCode(ctx, txn, channel, destination, maskedDestination(channel, destination), mintFreshFor(txn, current, channel))
	if err != nil {
		return nil, err
	}
	// Telemetry distinction: re-delivering the still-active code through
	// an additional transport vs a first/new code.
	if current != nil && current.ID == ch.ID {
		s.audit(ctx, txn.UserID, "auth.code_resent", "user", txn.UserID,
			map[string]string{"channel": channel, "purpose": txn.Purpose})
	} else {
		s.audit(ctx, txn.UserID, "auth.code_sent", "user", txn.UserID,
			map[string]string{"channel": channel, "purpose": txn.Purpose})
	}
	return s.challengeStatusShape(ctx, ch, identity, txn.Purpose, txn.ExpiresAt), nil
}

// sendDestination resolves the delivery destination for a channel by the
// transaction's purpose (server-side only — the browser never supplies a
// destination).
func sendDestination(txn *preauthTxn, identity AccountIdentity, channel string) (string, bool) {
	switch txn.Purpose {
	case "email_change":
		if channel != "email" || txn.PendingDestination == nil || *txn.PendingDestination == "" {
			return "", false
		}
		return *txn.PendingDestination, true
	case "phone_change":
		if channel != "whatsapp" || txn.PendingDestination == nil || *txn.PendingDestination == "" {
			return "", false
		}
		return *txn.PendingDestination, true
	case "onboarding":
		// The CONFIGURED contacts (verification is the point of the flow).
		switch channel {
		case "email":
			return identity.Email, identity.Email != ""
		case "whatsapp":
			return identity.PhoneNumber, identity.PhoneNumber != ""
		}
		return "", false
	default:
		// login_mfa / password_reset / step_up: VERIFIED contacts only.
		return channelDestination(identity, channel)
	}
}

// pendingDestinationChannel names the fixed channel of a contact-change
// transaction's pending destination.
func pendingDestinationChannel(txn *preauthTxn) string {
	if txn.Purpose == "phone_change" {
		return "whatsapp"
	}
	return "email"
}

// PreauthStatus is the safe resume surface for the browser.
type PreauthStatus struct {
	Purpose           string                 `json:"purpose"`
	Stage             string                 `json:"stage"`
	Channel           string                 `json:"channel,omitempty"`
	DestinationMask   string                 `json:"destinationMask,omitempty"`
	Channels          []string               `json:"channels,omitempty"`
	DeliveredTo       []DeliveredDestination `json:"deliveredTo,omitempty"`
	ResendAvailableAt *time.Time             `json:"resendAvailableAt,omitempty"`
	ExpiresAt         time.Time              `json:"expiresAt"`
	NextStep          string                 `json:"nextStep"`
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
		Purpose:   txn.Purpose,
		ExpiresAt: txn.ExpiresAt,
		NextStep:  OnboardingNextStep(DeriveAccountState(identity)),
	}
	if ch, _ := s.activeChallenge(ctx, txn.ID); ch != nil {
		status.Stage = "otp"
		status.Channel = ch.Channel
		status.DestinationMask = ch.DestinationMask
		status.DeliveredTo = s.deliveredTransports(ctx, ch.ID)
		resendAt := ch.CreatedAt.Add(s.otp.ResendCooldown)
		status.ResendAvailableAt = &resendAt
	} else {
		status.Stage = "start"
	}
	// The channels a code may be delivered through for this purpose (the
	// purpose-aware delivery rule — see allowedChannelsForPurpose). The
	// browser renders "Send code to …" only for these.
	status.Channels = allowedChannelsForPurpose(txn.Purpose, identity)
	return status, nil
}

// resolvePreauthTxnAny resolves a live transaction of any purpose.
func (s *Service) resolvePreauthTxnAny(ctx context.Context, rawToken string) (*preauthTxn, error) {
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
	if err == pgx.ErrNoRows {
		return nil, errPreauthInvalid
	}
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	if txn.CompletedAt.Valid || txn.CancelledAt.Valid || !time.Now().Before(txn.ExpiresAt) {
		return nil, errPreauthInvalid
	}
	return &txn, nil
}

// ── Password reset via OTP (no links) ────────────────────────────────────

// ForgotPasswordStart is enumeration-resistant: the response is uniform
// whether the email resolves, the account is eligible, or the delivery
// fails — the OTP flows only to the VERIFIED stored contact of a resolved
// eligible account. It returns the raw preauth token when a reset
// transaction actually opened ("" otherwise — the handler then sets a
// random DECOY cookie so Set-Cookie presence never discloses account
// existence to an HTTP-level prober). The account is identified by EMAIL
// ONLY (a phone number is never a forgot-password identity).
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
	if !identity.EmailVerified && !(identity.PhoneNumber != "" && identity.PhoneVerified) {
		return "", nil // no verified contact → uniform
	}
	raw, txn, err := s.createPreauthTxn(ctx, user.ID, "password_reset", ip, userAgent)
	if err != nil {
		return "", err
	}
	if err := s.markPasswordVerified(ctx, txn.ID); err != nil {
		return "", err
	}
	channels := MFAChannels(identity)
	destination, _ := channelDestination(identity, channels[0])
	if _, err := s.deliverCode(ctx, txn, channels[0], destination, maskedDestination(channels[0], destination), false); err != nil {
		// Delivery failure must not disclose account existence — uniform
		// success; the user retries.
		s.log.Warn("password-reset OTP delivery failed (uniform response)", "cause", err.Error())
	}
	s.audit(ctx, user.ID, "auth.password_reset_requested", "user", user.ID, nil)
	return raw, nil
}

// ResetPasswordWithOTP completes the reset: verify the OTP from the
// preauth cookie, write the new Argon2id password, revoke ALL sessions.
func (s *Service) ResetPasswordWithOTP(ctx context.Context, preauthToken, code, newPassword string) error {
	txn, err := s.resolvePreauthTxn(ctx, preauthToken, "password_reset")
	if err != nil {
		return err
	}
	if !txn.PasswordVerified {
		return errPreauthInvalid
	}
	if _, err := s.verifyChallenge(ctx, txn, code); err != nil {
		return err
	}
	if err := ValidateNewPassword(newPassword); err != nil {
		return err
	}
	hash, err := HashPassword(newPassword)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	err = s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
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
		_, err = tx.Exec(ctx, `
                        UPDATE public.app_sessions
                           SET revoked_at = now(), revoked_reason = 'password_reset'
                         WHERE user_id = $1 AND revoked_at IS NULL`, txn.UserID)
		return err
	})
	if err != nil {
		return apperrors.InternalError().WithCause(err)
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
