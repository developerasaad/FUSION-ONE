// Copyright (c) 2026 developerasaad
// All rights reserved.

// The authentication HTTP API: the login-MFA state machine (stage 1 at
// /api/auth/login with the EMAIL identity, stage 2 verify + resume +
// send-the-current-code under /api/auth/mfa/* and /api/auth/preauth), the
// OTP password reset, the onboarding (account-setup) surface, recent
// identity verification, the Profile security surface (contacts,
// sessions, preferred verification method), and the development-only OTP
// capture (NOT registered in production — the router simply never mounts
// it, so it answers 404).
package authentication

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"time"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
)

// Cookie settings. In production the cookies use the __Host- prefix (which
// the browser only accepts over HTTPS with Secure, no Domain, Path=/). In
// development behind a plain-HTTP preview the unprefixed names with
// Secure=false keep the same guarantees the topology allows.
const (
	productionCookieName  = "__Host-fusion_session"
	developmentCookieName = "fusion_session"
)

// CookieConfig describes how the session cookie is written.
type CookieConfig struct {
	Name     string
	Secure   bool
	SameSite http.SameSite
}

// CookieConfigFor returns the cookie configuration for the environment and
// the configured SameSite mode.
//
// "lax" (the default) is correct for same-site topologies — local
// development (localhost:3000 → localhost:3001: same site, different
// origins) and sibling production domains (app.example.com ↔
// api.example.com).
//
// "none" serves genuinely cross-site frontend/backend pairs (e.g. a
// preview origin on an unrelated domain): the browser then requires the
// Secure attribute, which is forced on. Do NOT select "none" merely to
// make an insecure HTTP cross-site deployment work — fix the deployment.
func CookieConfigFor(production bool, sameSite string) CookieConfig {
	name := developmentCookieName
	secure := false
	site := http.SameSiteLaxMode
	if production {
		name = productionCookieName
		secure = true
	}
	if sameSite == "none" {
		site = http.SameSiteNoneMode
		secure = true
	}
	return CookieConfig{Name: name, Secure: secure, SameSite: site}
}

// Handler serves the authentication HTTP API.
type Handler struct {
	service *Service
	cookie  CookieConfig
}

// NewHandler creates the authentication handler.
func NewHandler(service *Service, cookie CookieConfig) *Handler {
	return &Handler{service: service, cookie: cookie}
}

// RegisterRoutes mounts the authentication endpoints — the ONE canonical
// surface. originCheck validates Origin/Referer for unsafe methods (CSRF
// defense-in-depth on top of SameSite cookies); it may be nil when no
// origin is configured. optionalSession resolves the current session when
// present WITHOUT rejecting the request — logout must revoke a live
// session yet stay idempotent for cookie-less callers. devCaptureEnabled
// controls ONLY the development OTP capture endpoint; in production the
// caller passes false and the route is never registered (404 behavior).
func (h *Handler) RegisterRoutes(router *httpapi.Router, requireSession, optionalSession func(http.HandlerFunc) http.HandlerFunc, originCheck func(http.HandlerFunc) http.HandlerFunc, devCaptureEnabled bool) {
	wrap := func(handler http.HandlerFunc) http.HandlerFunc {
		if originCheck == nil {
			return handler
		}
		return originCheck(handler)
	}

	// Login stage 1 (email + password → preauth + first OTP through the
	// preferred verified transport). A correct password NEVER creates a
	// session; only the OTP verification does.
	router.Handle(http.MethodPost, "/api/auth/login", wrap(h.login))

	// MFA stage 2 + preauth resume (preauth-cookie scoped).
	// SendCurrentCode: deliver the CURRENT code through another verified
	// transport (the SAME code — no new OTP while it is usable), or mint
	// a new one when the current code is no longer usable.
	router.Handle(http.MethodPost, "/api/auth/mfa/verify", wrap(h.mfaVerify))
	router.Handle(http.MethodPost, "/api/auth/mfa/send", wrap(h.mfaSend))
	router.Handle(http.MethodGet, "/api/auth/preauth", h.preauthStatus)

	// Sessions (authenticated).
	router.Handle(http.MethodPost, "/api/auth/logout", wrap(optionalSession(h.logout)))
	router.Handle(http.MethodPost, "/api/auth/logout-all", wrap(requireSession(h.logoutAll)))
	router.Handle(http.MethodGet, "/api/auth/session", requireSession(h.session))
	router.Handle(http.MethodPost, "/api/auth/password/change", wrap(requireSession(h.changePassword)))

	// OTP password reset (no links, no URL tokens).
	router.Handle(http.MethodPost, "/api/auth/password/forgot", wrap(h.forgotStart))
	router.Handle(http.MethodPost, "/api/auth/password/reset/otp", wrap(h.resetWithOTP))

	// Onboarding (the account-setup surface). The start identifies the
	// provisioned account through its mandatory EMAIL (no password exists
	// yet — the contact proof IS the identity); the code delivery goes
	// through the same shared /api/auth/mfa/send endpoint.
	router.Handle(http.MethodPost, "/api/auth/onboarding/start", wrap(h.onboardingStart))
	router.Handle(http.MethodPost, "/api/auth/onboarding/verify", wrap(h.onboardingVerify))
	router.Handle(http.MethodPost, "/api/auth/onboarding/password", wrap(h.onboardingPassword))

	// Recent identity verification (authenticated, session-scoped): the
	// reusable verification-dialog backend. A sensitive operation that
	// returns RECENT_VERIFICATION_REQUIRED is resumed automatically after
	// this flow succeeds.
	router.Handle(http.MethodPost, "/api/auth/identity/send", wrap(requireSession(h.identitySend)))
	router.Handle(http.MethodPost, "/api/auth/identity/verify", wrap(requireSession(h.identityVerify)))

	// Profile security (authenticated).
	router.Handle(http.MethodGet, "/api/auth/contacts", requireSession(h.contactsState))
	router.Handle(http.MethodGet, "/api/auth/sessions", requireSession(h.listSessions))
	router.Handle(http.MethodDelete, "/api/auth/sessions/{id}", wrap(requireSession(h.revokeSession)))
	router.Handle(http.MethodPost, "/api/auth/mfa/preference", wrap(requireSession(h.mfaPreference)))
	router.Handle(http.MethodPost, "/api/auth/contacts/email/change", wrap(requireSession(h.emailChangeStart)))
	router.Handle(http.MethodPost, "/api/auth/contacts/email/confirm", wrap(h.emailChangeConfirm))
	router.Handle(http.MethodPost, "/api/auth/contacts/phone", wrap(requireSession(h.phoneChangeStart)))
	router.Handle(http.MethodPost, "/api/auth/contacts/phone/confirm", wrap(h.phoneChangeConfirm))
	router.Handle(http.MethodPost, "/api/auth/contacts/phone/remove", wrap(requireSession(h.phoneRemove)))

	// Own profile.
	router.Handle(http.MethodPut, "/api/auth/profile", wrap(requireSession(h.updateProfile)))

	if devCaptureEnabled {
		router.Handle(http.MethodGet, "/api/auth/dev/otp", h.devOTP)
	}
}

// ── Cookies ──────────────────────────────────────────────────────────────────

// preauthCookie reads the raw preauth token from the request cookie (both
// the __Host- and dev-prefixed names, mirroring the session cookie
// pattern).
func (h *Handler) preauthCookie(r *http.Request) string {
	productionName := preauthProdPrefix + h.service.otp.PreauthCookieName
	if c, err := r.Cookie(productionName); err == nil && c.Value != "" {
		return c.Value
	}
	if c, err := r.Cookie(h.service.otp.PreauthCookieName); err == nil && c.Value != "" {
		return c.Value
	}
	return ""
}

// preauthCookieName resolves the preauth cookie name for the environment
// (the __Host- prefix requires Secure + no Domain, exactly like the
// session cookie). The preauth cookie NEVER shares the session cookie's
// name.
func (h *Handler) preauthCookieName() string {
	return h.service.otp.PreauthCookieNameFor(h.cookie.Name == productionCookieName)
}

func (h *Handler) setPreauth(w http.ResponseWriter, rawToken string, lifetime time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name:     h.preauthCookieName(),
		Value:    rawToken,
		Path:     "/",
		MaxAge:   int(lifetime.Seconds()),
		HttpOnly: true,
		Secure:   h.cookie.Secure,
		SameSite: h.cookie.SameSite,
	})
}

func (h *Handler) clearPreauth(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     h.preauthCookieName(),
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cookie.Secure,
		SameSite: h.cookie.SameSite,
	})
}

func (h *Handler) sessionCookie(rawToken string, lifetime time.Duration) *http.Cookie {
	return &http.Cookie{
		Name:     h.cookie.Name,
		Value:    rawToken,
		Path:     "/",
		MaxAge:   int(lifetime.Seconds()),
		HttpOnly: true,
		Secure:   h.cookie.Secure,
		SameSite: h.cookie.SameSite,
	}
}

func (h *Handler) expiredCookie() *http.Cookie {
	return &http.Cookie{
		Name:     h.cookie.Name,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cookie.Secure,
		SameSite: h.cookie.SameSite,
	}
}

// ── Login (identifier + password → preauth + OTP) ────────────────────────────

// login is the login stage 1: identifier (email or verified phone) +
// password → preauth transaction + first OTP. A correct password NEVER
// creates a session; only the OTP verification does.
func (h *Handler) login(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Email == "" || body.Password == "" {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Enter your email address and your password."))
		return
	}
	result, err := h.service.LoginMFA(r.Context(), body.Email, body.Password, authorization.ClientIP(r), r.UserAgent())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.setPreauth(w, result.PreauthToken, h.service.otp.TransactionTTL)
	if result.OnboardingState != "" && result.Status == nil {
		// Incomplete account: route into onboarding (no OTP sent here —
		// the account-setup flow owns contact selection).
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"mfaRequired": false,
			"onboarding": map[string]any{
				"state":    string(result.OnboardingState),
				"nextStep": OnboardingNextStep(result.OnboardingState),
			},
		})
		return
	}
	status := result.Status
	response := map[string]any{
		"mfaRequired":     true,
		"channel":         status.Channel,
		"destinationMask": status.DestinationMask,
		"deliveredTo":     status.DeliveredTo,
		"channels":        status.Channels,
		"expiresAt":       status.ExpiresAt.UTC().Format(time.RFC3339),
	}
	if status.ResendAvailableAt != nil {
		response["resendAvailableAt"] = status.ResendAvailableAt.UTC().Format(time.RFC3339)
	}
	httpapi.WriteJSON(w, http.StatusOK, response)
}

func (h *Handler) mfaVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	raw, principal, err := h.service.MFAVerify(r.Context(), h.preauthCookie(r), body.Code, authorization.ClientIP(r), r.UserAgent())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.clearPreauth(w)
	http.SetCookie(w, h.sessionCookie(raw, authorization.SessionLifetime))
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"user": principal})
}

// mfaSend delivers the CURRENT code of the caller's preauth transaction
// through the requested verified transport (empty channel = the current
// one). The SAME still-usable code is re-delivered — the response lists
// every transport the code went to ("we sent the same verification code
// to…"). When the current code is no longer usable (expired or
// exhausted), a NEW one is minted (the explicit regeneration policy —
// same cooldown, send, and attempt budgets).
func (h *Handler) mfaSend(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Channel string `json:"channel"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	status, err := h.service.SendCurrentCode(r.Context(), h.preauthCookie(r), body.Channel)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, status)
}

// preauthStatus is the safe resume surface: the browser recovers the
// current preauth state after a refresh (only non-secret values).
func (h *Handler) preauthStatus(w http.ResponseWriter, r *http.Request) {
	status, err := h.service.PreauthStatus(r.Context(), h.preauthCookie(r))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, status)
}

// ── Sessions ──────────────────────────────────────────────────────────────────

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	if auth := authorization.FromRequest(r); auth != nil {
		if err := h.service.sessions.Revoke(r.Context(), auth.Session.ID, "logout"); err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
	}
	http.SetCookie(w, h.expiredCookie())
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) logoutAll(w http.ResponseWriter, r *http.Request) {
	auth := authorization.FromRequest(r)
	if err := h.service.sessions.RevokeAllForUser(r.Context(), auth.User.ID, "logout_all"); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	http.SetCookie(w, h.expiredCookie())
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) session(w http.ResponseWriter, r *http.Request) {
	auth := authorization.FromRequest(r)
	if auth == nil {
		httpapi.WriteError(w, r, authorization.ErrUnauthenticated())
		return
	}
	// The minimum setup/access state routing needs rides the session
	// response (the owner's store-onboarding flag): the SPA no longer
	// probes /api/store as a startup gate. Staff accounts never trigger
	// the store query — the gate is owner-only by construction.
	storeComplete := true
	if auth.User.Role == "owner" {
		complete, err := h.service.StoreSetupState(r.Context(), auth.User.Role)
		if err != nil {
			httpapi.WriteError(w, r, apperrors.InternalError().WithCause(err))
			return
		}
		storeComplete = complete
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{
		"user": Principal{
			ID:          auth.User.ID,
			Email:       auth.User.Email,
			DisplayName: auth.User.DisplayName,
			Role:        auth.User.Role,
		},
		"session": map[string]string{
			"expiresAt": auth.Session.ExpiresAt.UTC().Format(time.RFC3339),
		},
		"setup": map[string]bool{
			"storeComplete": storeComplete,
		},
	})
}

func (h *Handler) changePassword(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	auth := authorization.FromRequest(r)
	if err := h.service.ChangePassword(r.Context(), auth.User.ID, body.CurrentPassword, body.NewPassword, auth.Session.ID, auth.RecentVerificationAt); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ── Password reset via OTP ────────────────────────────────────────────────────

// forgotStart is enumeration-resistant: the response body is ALWAYS
// {ok:true}. The preauth cookie is set when a reset transaction actually
// opened; otherwise a random DECOY cookie is set so even Set-Cookie
// presence cannot distinguish existing from unknown accounts (the decoy
// token resolves to no transaction — the reset step fails uniformly).
func (h *Handler) forgotStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email string `json:"email"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Email == "" {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Enter your email address."))
		return
	}
	raw, err := h.service.ForgotPasswordStart(r.Context(), body.Email, authorization.ClientIP(r), r.UserAgent())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if raw == "" {
		raw = randomPreauthCookieValue()
	}
	h.setPreauth(w, raw, h.service.otp.TransactionTTL)
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// randomPreauthCookieValue mints an opaque decoy value (32 random bytes,
// hex — the same shape as a real preauth token, resolving to nothing).
func randomPreauthCookieValue() string {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "00000000000000000000000000000000" // unreachable in practice; still a non-resolving value
	}
	return hex.EncodeToString(buf)
}

// resetWithOTP completes the OTP password reset: the code + new password
// arrive together; the transaction is resolved from the preauth cookie.
// A successful reset revokes ALL the user's sessions.
func (h *Handler) resetWithOTP(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code        string `json:"code"`
		NewPassword string `json:"newPassword"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if err := h.service.ResetPasswordWithOTP(r.Context(), h.preauthCookie(r), body.Code, body.NewPassword); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.clearPreauth(w)
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ── Onboarding (the /account-setup surface) ───────────────────────────────────

// onboardingStart opens the account-setup flow from an identifier (the
// admin-provisioned account by its EMAIL). Enumeration-resistant: uniform
// {ok:true}; a real transaction sets the preauth cookie, otherwise a
// random decoy does (Set-Cookie presence reveals nothing; the status
// probe is rate limited at the entry point).
func (h *Handler) onboardingStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email string `json:"email"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Email == "" {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Enter your email address."))
		return
	}
	result, err := h.service.OnboardingStartByEmail(r.Context(), body.Email, authorization.ClientIP(r), r.UserAgent())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	raw := randomPreauthCookieValue()
	if result != nil {
		raw = result.PreauthToken
	}
	h.setPreauth(w, raw, h.service.otp.TransactionTTL)
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) onboardingVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	// A completed step consumed its transaction and opened a fresh one:
	// re-issue the preauth cookie with the new token.
	result, err := h.service.OnboardingVerify(r.Context(), h.preauthCookie(r), body.Code)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.setPreauth(w, result.PreauthToken, h.service.otp.TransactionTTL)
	httpapi.WriteJSON(w, http.StatusOK, result.Status)
}

func (h *Handler) onboardingPassword(w http.ResponseWriter, r *http.Request) {
	var body struct {
		NewPassword string `json:"newPassword"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	result, err := h.service.OnboardingSetPassword(r.Context(), h.preauthCookie(r), body.NewPassword)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.setPreauth(w, result.PreauthToken, h.service.otp.TransactionTTL)
	httpapi.WriteJSON(w, http.StatusOK, result.Status)
}

// ── Security Center ───────────────────────────────────────────────────────────

// contactsState is the caller's own contact snapshot (Security Center).
func (h *Handler) contactsState(w http.ResponseWriter, r *http.Request) {
	auth := authorization.FromRequest(r)
	state, err := h.service.Contacts(auth.User.ID, auth.RecentVerificationAt)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, state)
}

func (h *Handler) listSessions(w http.ResponseWriter, r *http.Request) {
	auth := authorization.FromRequest(r)
	sessions, err := h.service.ListSessions(r.Context(), auth.User.ID, auth.Session.ID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

// revokeSession revokes one of the caller's OTHER sessions — the current
// session is never revocable here (sign-out owns it; the service rejects
// the current session with an explicit conflict).
func (h *Handler) revokeSession(w http.ResponseWriter, r *http.Request) {
	auth := authorization.FromRequest(r)
	if err := h.service.RevokeSession(r.Context(), auth.User.ID, r.PathValue("id"), auth.Session.ID, "user_revoked"); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) mfaPreference(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Channel string `json:"channel"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	auth := authorization.FromRequest(r)
	if err := h.service.SetPreferredMFAChannel(r.Context(), auth.User.ID, body.Channel); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// emailChangeStart opens the email-change transaction (step-up gated: the
// session's MFA verification must be recent). The OTP goes to the NEW
// address; the old verified email stays trusted until the proof lands.
func (h *Handler) emailChangeStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		NewEmail string `json:"newEmail"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	auth := authorization.FromRequest(r)
	result, err := h.service.StartEmailChange(r.Context(), auth.User.ID, body.NewEmail, authorization.ClientIP(r), r.UserAgent(), auth.RecentVerificationAt)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	// The preauth cookie carries the email-change transaction (set from
	// the RESULT — the request cookie cannot contain it yet).
	h.setPreauth(w, result.PreauthToken, h.service.otp.TransactionTTL)
	httpapi.WriteJSON(w, http.StatusOK, result.Status)
}

// emailChangeConfirm verifies the code delivered to the NEW address and
// persists it as the verified email.
func (h *Handler) emailChangeConfirm(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if err := h.service.ConfirmEmailChange(r.Context(), h.preauthCookie(r), body.Code); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.clearPreauth(w)
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// phoneChangeStart opens the phone-change transaction (step-up gated).
// The OTP goes to the NEW number; the old verified phone stays until the
// proof lands.
func (h *Handler) phoneChangeStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		NewPhone string `json:"newPhone"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	auth := authorization.FromRequest(r)
	result, err := h.service.StartPhoneChange(r.Context(), auth.User.ID, body.NewPhone, authorization.ClientIP(r), r.UserAgent(), auth.RecentVerificationAt)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.setPreauth(w, result.PreauthToken, h.service.otp.TransactionTTL)
	httpapi.WriteJSON(w, http.StatusOK, result.Status)
}

// phoneChangeConfirm verifies the code delivered to the NEW number and
// persists it as the verified phone (first-time add or replacement).
func (h *Handler) phoneChangeConfirm(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if err := h.service.ConfirmPhoneChange(r.Context(), h.preauthCookie(r), body.Code); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.clearPreauth(w)
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ── Recent identity verification (the reusable verification dialog) ─────

// identitySend opens the identity-verification flow for the CURRENT
// session and delivers a code through the requested VERIFIED transport
// (empty channel = the preferred valid transport). The preauth cookie
// carries the step_up transaction.
func (h *Handler) identitySend(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Channel string `json:"channel"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	auth := authorization.FromRequest(r)
	result, err := h.service.StartRecentVerification(r.Context(), auth.User.ID, body.Channel, authorization.ClientIP(r), r.UserAgent())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.setPreauth(w, result.PreauthToken, h.service.otp.TransactionTTL)
	httpapi.WriteJSON(w, http.StatusOK, result.Status)
}

// identityVerify completes the identity verification: the code is
// verified (channel-agnostic) and the CURRENT session's
// recent_verification_at is refreshed — the sensitive operation the
// frontend paused then resumes automatically.
func (h *Handler) identityVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	auth := authorization.FromRequest(r)
	if err := h.service.CompleteRecentVerification(r.Context(), h.preauthCookie(r), body.Code, auth.Session.ID); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	h.clearPreauth(w)
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// phoneRemove removes the optional WhatsApp security contact (requires a
// fresh recent verification; the preferred method atomically falls back
// to email when it was WhatsApp).
func (h *Handler) phoneRemove(w http.ResponseWriter, r *http.Request) {
	auth := authorization.FromRequest(r)
	if err := h.service.RemovePhone(r.Context(), auth.User.ID, auth.RecentVerificationAt); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ── Own profile ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// updateProfile changes the signed-in user's own display name.
func (h *Handler) updateProfile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DisplayName string `json:"displayName"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	auth := authorization.FromRequest(r)
	principal, err := h.service.UpdateDisplayName(r.Context(), auth.User.ID, body.DisplayName)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"user": principal})
}

// ── Development-only OTP capture ──────────────────────────────────────────────

// devOTP exposes the captured development code for the CALLER'S CURRENT
// preauth transaction (resolved from the cookie — no email/phone/userId
// parameters are accepted). It creates no session and alters no
// verification state. NEVER registered in production.
func (h *Handler) devOTP(w http.ResponseWriter, r *http.Request) {
	txn, err := h.service.resolvePreauthTxnAny(r.Context(), h.preauthCookie(r))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	code, channel := h.service.capturedOTP(txn.ID)
	if code == "" {
		httpapi.WriteError(w, r, apperrors.New("OTP_CAPTURE_UNAVAILABLE", 404, apperrors.CategoryNotFound,
			"No captured code is available for this security operation."))
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]string{"code": code, "channel": channel})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, target any) bool {
	if err := json.NewDecoder(r.Body).Decode(target); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return false
	}
	return true
}
