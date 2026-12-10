// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage shared by the authentication package: the HTTP
// surface (logout regression, CSRF, the email-only response shapes), login
// rate limiting (including the success reset), the blocked-user lockout
// path through the real user-management service, and the PostgreSQL
// permission second challenge. The flow-level MFA behavior (state machine,
// OTP policy, onboarding, reset, contact changes) lives in flows_test.go.
package authentication

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/domain/users"
	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/platform/authorization"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/origin"
)

// captureMailer records sent messages (the test double for the
// users-domain notification sender).
type captureMailer struct {
	Deliveries []email.Delivery
}

func (m *captureMailer) Send(_ context.Context, delivery email.Delivery) (string, error) {
	m.Deliveries = append(m.Deliveries, delivery)
	return "test-acceptance", nil
}

// connectPool opens the runtime pool against the TEST database using the
// fusion_app credential from server/.env — the tests exercise the real
// runtime grants, not an administrative connection.
func connectPool(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	pool, err := database.Connect(ctx, env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

const (
	ownerEmail = "owner.e2e@fusionone.test"
	staffEmail = "staff.e2e@fusionone.test"
)

// resetUserState restores the transition state for both fixture users: no
// password, no sessions, no authentication transactions.
func resetUserState(t *testing.T, pool *database.Pool) {
	t.Helper()
	ctx := context.Background()
	for _, emailAddr := range []string{ownerEmail, staffEmail} {
		if _, err := pool.Exec(ctx, `
                        DELETE FROM public.app_sessions WHERE user_id IN (SELECT id FROM public.users WHERE email = $1)`, emailAddr); err != nil {
			t.Fatalf("cleanup sessions: %v", err)
		}
		if _, err := pool.Exec(ctx, `
                        DELETE FROM public.auth_transactions WHERE user_id IN (SELECT id FROM public.users WHERE email = $1)`, emailAddr); err != nil {
			t.Fatalf("cleanup transactions: %v", err)
		}
		if _, err := pool.Exec(ctx, `
                        UPDATE public.users SET password_hash = NULL, password_algo = NULL, password_updated_at = NULL
                         WHERE email = $1 AND status = 'active'`, emailAddr); err != nil {
			t.Fatalf("cleanup password: %v", err)
		}
	}
}

func userIDByEmail(t *testing.T, pool *database.Pool, emailAddr string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE email = $1`, emailAddr).Scan(&id); err != nil {
		t.Fatalf("load user %s: %v", emailAddr, err)
	}
	return id
}

// TestHTTPLogoutRevokesSession is the regression test for the M7 fix:
// POST /api/auth/logout through the real router must revoke the
// server-side session (the old cookie token stops validating) while
// staying idempotent for cookie-less callers. The session is established
// through the REAL HTTP login-MFA flow (the dev capture supplies the
// code — the same real verification path, no bypass).
func TestHTTPLogoutRevokesSession(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	ctx := context.Background()
	sessions := authorization.NewSessionService(pool.Pool)
	capture := NewDevOTPCapture()
	service := NewService(pool, sessions, []byte("test-otp-hmac-key-32-bytes-long!xy"),
		NewDevCaptureDelivery(func(format string, args ...any) {}), capture, nil)
	handler := NewHandler(service, CookieConfigFor(false, "lax"))
	router := httpapi.NewRouter()
	originCheck := httpapi.OriginValidation(mustTrusted(t, "http://localhost:3000"))
	requireSession := authorization.RequireSession(sessions)
	optionalSession := authorization.OptionalSession(sessions)
	handler.RegisterRoutes(router, requireSession, optionalSession, originCheck, true)

	// A ready fixture account (verified email + password).
	setFixtureState(t, pool, true, "", "Logout#2026pass")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// Login stage 1 over HTTP.
	loginBody := `{"email":"` + ownerEmail + `","password":"Logout#2026pass"}`
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(loginBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:3000")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("HTTP login stage 1 failed: %d %s", rec.Code, rec.Body.String())
	}
	var preauth *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == "fusion_preauth" {
			preauth = c
		}
	}
	if preauth == nil || preauth.Value == "" {
		t.Fatal("login stage 1 must set the preauth cookie")
	}

	// Fetch the real code through the dev capture endpoint (the same
	// normal verification path — no bypass), then complete stage 2.
	devReq := httptest.NewRequest(http.MethodGet, "/api/auth/dev/otp", nil)
	devReq.AddCookie(preauth)
	devRec := httptest.NewRecorder()
	router.ServeHTTP(devRec, devReq)
	if devRec.Code != http.StatusOK {
		t.Fatalf("dev capture fetch failed: %d %s", devRec.Code, devRec.Body.String())
	}
	var captured struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(devRec.Body.Bytes(), &captured); err != nil || captured.Code == "" {
		t.Fatalf("decode captured code: %v %s", err, devRec.Body.String())
	}
	verifyBody := `{"code":"` + captured.Code + `"}`
	req = httptest.NewRequest(http.MethodPost, "/api/auth/mfa/verify", strings.NewReader(verifyBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:3000")
	req.AddCookie(preauth)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("HTTP login stage 2 failed: %d %s", rec.Code, rec.Body.String())
	}
	var cookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == developmentCookieName {
			cookie = c
		}
	}
	if cookie == nil || cookie.Value == "" {
		t.Fatal("login must set the session cookie")
	}
	if _, _, err := sessions.Validate(ctx, cookie.Value); err != nil {
		t.Fatalf("fresh session must validate: %v", err)
	}
	// No session may exist without provenance.
	var provenanceCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.app_sessions WHERE auth_method IS NULL AND revoked_at IS NULL`).Scan(&provenanceCount); err != nil || provenanceCount != 0 {
		t.Fatalf("live sessions without provenance: %d (err %v)", provenanceCount, err)
	}

	// Logout without Origin is still CSRF-rejected (the revocation must
	// not happen through a cross-site form post).
	req = httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil)
	req.AddCookie(cookie)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("logout without Origin must be CSRF-rejected, got %d", rec.Code)
	}
	if _, _, err := sessions.Validate(ctx, cookie.Value); err != nil {
		t.Fatalf("a CSRF-rejected logout must not revoke the session: %v", err)
	}

	// Logout with the cookie and Origin: 200, cookie expired, and — the
	// regression — the old token no longer validates.
	req = httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil)
	req.Header.Set("Origin", "http://localhost:3000")
	req.AddCookie(cookie)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("logout failed: %d %s", rec.Code, rec.Body.String())
	}
	var expiredCookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == developmentCookieName {
			expiredCookie = c
		}
	}
	if expiredCookie == nil || expiredCookie.MaxAge >= 0 {
		t.Fatal("logout must expire the session cookie")
	}
	if _, _, err := sessions.Validate(ctx, cookie.Value); err == nil {
		t.Fatal("REGRESSION: the old session token must be revoked server-side by HTTP logout")
	}

	// Logout with no cookie stays idempotent (200, no error).
	req = httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil)
	req.Header.Set("Origin", "http://localhost:3000")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("cookie-less logout must stay idempotent, got %d", rec.Code)
	}

	// Logout with a garbage cookie: also idempotent, no session leaks.
	req = httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil)
	req.Header.Set("Origin", "http://localhost:3000")
	req.AddCookie(&http.Cookie{Name: developmentCookieName, Value: "not-a-real-token"})
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("invalid-cookie logout must stay idempotent, got %d", rec.Code)
	}
}

// TestLoginAndDevOTPResponseShapes: the login response carries ONLY the
// email-only MFA state (masked destination + expiries + resend
// availability — no channel concepts); the preauth status and the dev
// capture responses are equally lean.
func TestLoginAndDevOTPResponseShapes(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	sessions := authorization.NewSessionService(pool.Pool)
	capture := NewDevOTPCapture()
	service := NewService(pool, sessions, []byte("test-otp-hmac-key-32-bytes-long!xy"),
		NewDevCaptureDelivery(func(format string, args ...any) {}), capture, nil)
	handler := NewHandler(service, CookieConfigFor(false, "lax"))
	router := httpapi.NewRouter()
	originCheck := httpapi.OriginValidation(mustTrusted(t, "http://localhost:3000"))
	requireSession := authorization.RequireSession(sessions)
	optionalSession := authorization.OptionalSession(sessions)
	handler.RegisterRoutes(router, requireSession, optionalSession, originCheck, true)

	setFixtureState(t, pool, true, "", "Shape#2026pass")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// ── Login stage 1 response shape. ───────────────────────────────────
	loginBody := `{"email":"` + ownerEmail + `","password":"Shape#2026pass"}`
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(loginBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:3000")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", rec.Code, rec.Body.String())
	}
	var loginBodyMap map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &loginBodyMap); err != nil {
		t.Fatalf("decode login response: %v", err)
	}
	allowed := map[string]bool{
		"mfaRequired":          true,
		"destinationMask":      true,
		"challengeExpiresAt":   true,
		"transactionExpiresAt": true,
		"resendAvailableAt":    true,
	}
	for key := range loginBodyMap {
		if !allowed[key] {
			t.Fatalf("the login response must not carry %q (email-only: no channel concepts)", key)
		}
	}
	for _, required := range []string{"mfaRequired", "destinationMask", "challengeExpiresAt", "transactionExpiresAt", "resendAvailableAt"} {
		if _, ok := loginBodyMap[required]; !ok {
			t.Fatalf("the login response must carry %q, got %v", required, loginBodyMap)
		}
	}
	if loginBodyMap["mfaRequired"] != true {
		t.Fatalf("mfaRequired must be true, got %v", loginBodyMap["mfaRequired"])
	}
	if mask, _ := loginBodyMap["destinationMask"].(string); mask == "" || strings.Contains(mask, ownerEmail) {
		t.Fatalf("destinationMask must be a masked form, got %v", loginBodyMap["destinationMask"])
	}

	// ── The preauth status shape. ────────────────────────────────────────
	var preauth *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == "fusion_preauth" {
			preauth = c
		}
	}
	if preauth == nil {
		t.Fatal("login must set the preauth cookie")
	}
	req = httptest.NewRequest(http.MethodGet, "/api/auth/preauth", nil)
	req.AddCookie(preauth)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("preauth status failed: %d %s", rec.Code, rec.Body.String())
	}
	var statusMap map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &statusMap); err != nil {
		t.Fatalf("decode status: %v", err)
	}
	statusAllowed := map[string]bool{
		"purpose":              true,
		"stage":                true,
		"destinationMask":      true,
		"challengeExpiresAt":   true,
		"transactionExpiresAt": true,
		"resendAvailableAt":    true,
		"nextStep":             true,
	}
	for key := range statusMap {
		if !statusAllowed[key] {
			t.Fatalf("the preauth status must not carry %q", key)
		}
	}
	if statusMap["purpose"] != "login_mfa" || statusMap["stage"] != "otp" {
		t.Fatalf("the status must report the login_mfa otp stage, got %v", statusMap)
	}

	// ── The dev capture response is {code} only. ────────────────────────
	req = httptest.NewRequest(http.MethodGet, "/api/auth/dev/otp", nil)
	req.AddCookie(preauth)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("dev capture failed: %d %s", rec.Code, rec.Body.String())
	}
	var captureMap map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &captureMap); err != nil {
		t.Fatalf("decode capture: %v", err)
	}
	if len(captureMap) != 1 {
		t.Fatalf("the dev capture response must carry ONLY the code, got %v", captureMap)
	}
	if code, _ := captureMap["code"].(string); code == "" {
		t.Fatalf("the dev capture response must carry the code, got %v", captureMap)
	}
}

// TestForgotPasswordHTTPUniformity: the recovery entry is
// enumeration-resistant at the HTTP level: every request — existing,
// unknown, or ineligible — answers the IDENTICAL {ok:true} body with a
// (real or decoy) preauth cookie, so neither the body nor Set-Cookie
// presence discloses account existence.
func TestForgotPasswordHTTPUniformity(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	sessions := authorization.NewSessionService(pool.Pool)
	service := NewService(pool, sessions, []byte("test-otp-hmac-key-32-bytes-long!xy"),
		NewDevCaptureDelivery(func(format string, args ...any) {}), nil, nil)
	handler := NewHandler(service, CookieConfigFor(false, "lax"))
	router := httpapi.NewRouter()
	originCheck := httpapi.OriginValidation(mustTrusted(t, "http://localhost:3000"))
	requireSession := authorization.RequireSession(sessions)
	optionalSession := authorization.OptionalSession(sessions)
	handler.RegisterRoutes(router, requireSession, optionalSession, originCheck, false)

	setFixtureState(t, pool, true, "", "Uniform#2026pass")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	post := func(emailAddr string) (int, string, *http.Cookie) {
		req := httptest.NewRequest(http.MethodPost, "/api/auth/password/forgot",
			strings.NewReader(`{"email":"`+emailAddr+`"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://localhost:3000")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		var preauth *http.Cookie
		for _, c := range rec.Result().Cookies() {
			if c.Name == "fusion_preauth" {
				preauth = c
			}
		}
		return rec.Code, rec.Body.String(), preauth
	}

	codeKnown, bodyKnown, cookieKnown := post(ownerEmail)
	if codeKnown != http.StatusOK {
		t.Fatalf("known eligible account: %d %s", codeKnown, bodyKnown)
	}
	codeUnknown, bodyUnknown, cookieUnknown := post("ghost@nowhere.test")
	if codeUnknown != http.StatusOK {
		t.Fatalf("unknown account: %d %s", codeUnknown, bodyUnknown)
	}
	// Unverified (ineligible) account: the identical response.
	setFixtureState(t, pool, false, "", "Uniform#2026pass")
	codeIneligible, bodyIneligible, cookieIneligible := post(ownerEmail)
	if codeIneligible != http.StatusOK {
		t.Fatalf("ineligible account: %d %s", codeIneligible, bodyIneligible)
	}
	if bodyKnown != bodyUnknown || bodyKnown != bodyIneligible {
		t.Fatalf("the recovery entry must be byte-identical for every outcome, got %q / %q / %q", bodyKnown, bodyUnknown, bodyIneligible)
	}
	if cookieKnown == nil || cookieUnknown == nil || cookieIneligible == nil {
		t.Fatal("every recovery entry must set a (real or decoy) preauth cookie")
	}
	if cookieKnown.Value == "" || cookieUnknown.Value == "" || cookieIneligible.Value == "" {
		t.Fatal("Set-Cookie presence must never distinguish outcomes")
	}
}

func TestLoginRateLimiting(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	ctx := context.Background()
	delivery := &recordingDelivery{}
	service, _ := newAuthTestService(t, pool, delivery)
	setFixtureState(t, pool, true, "", "Rate#2026pass")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// Five failed attempts from one ip+identifier are allowed, then blocked.
	var lastErr error
	for i := 0; i < 6; i++ {
		_, lastErr = service.LoginMFA(ctx, ownerEmail, "wrong-password-123", "9.9.9.9", "test")
	}
	if !apperrors.Is(lastErr, "API_RATE_LIMITED") {
		t.Fatalf("expected rate limiting after repeated failures, got %v", lastErr)
	}

	// A different ip is not affected by another ip's bucket.
	if _, err := service.LoginMFA(ctx, ownerEmail, "wrong-password-123", "8.8.8.8", "test"); !apperrors.Is(err, "INVALID_CREDENTIALS") {
		t.Fatalf("other ip should still get the uniform credentials error, got %v", err)
	}

	// A burned bucket also blocks a CORRECT-password attempt from that ip:
	// the limiter check precedes the password check by design (an
	// attacker must not probe more passwords; a legitimate user waits out
	// the window).
	if _, err := service.LoginMFA(ctx, ownerEmail, "Rate#2026pass", "9.9.9.9", "test"); !apperrors.Is(err, "API_RATE_LIMITED") {
		t.Fatalf("a burned bucket must block even the correct password, got %v", err)
	}

	// Success resets the caller's bucket: from a fresh ip, two typos,
	// then a successful stage-1 (the password proven — the guessing phase
	// is over), then FIVE more typos are all answered with the uniform
	// credentials error. Without the success reset the accumulated count
	// (2 + 5) would have blocked the later attempts.
	if _, err := service.LoginMFA(ctx, ownerEmail, "wrong-password-123", "7.7.7.7", "test"); !apperrors.Is(err, "INVALID_CREDENTIALS") {
		t.Fatalf("fresh ip typo 1: %v", err)
	}
	if _, err := service.LoginMFA(ctx, ownerEmail, "wrong-password-123", "7.7.7.7", "test"); !apperrors.Is(err, "INVALID_CREDENTIALS") {
		t.Fatalf("fresh ip typo 2: %v", err)
	}
	if _, err := service.LoginMFA(ctx, ownerEmail, "Rate#2026pass", "7.7.7.7", "test"); err != nil {
		t.Fatalf("successful stage 1 after two typos: %v", err)
	}
	for i := 0; i < 5; i++ {
		_, err := service.LoginMFA(ctx, ownerEmail, "wrong-password-123", "7.7.7.7", "test")
		if !apperrors.Is(err, "INVALID_CREDENTIALS") {
			t.Fatalf("post-reset failure %d must be the uniform credentials error (bucket reset by success), got %v", i, err)
		}
	}
	// A phone number is NEVER a login identity: supplying one in the email
	// field is rejected as malformed input (uniform REQUEST_INVALID — no
	// account disclosure, no rate-limit interplay).
	setFixtureState(t, pool, true, "+919999900003", "Rate#2026pass")
	if _, err := service.LoginMFA(ctx, "+919999900003", "wrong-password-123", "7.7.7.7", "test"); err == nil || apperrors.Is(err, "INVALID_CREDENTIALS") || apperrors.Is(err, "API_RATE_LIMITED") {
		t.Fatalf("phone-as-identifier must be rejected as malformed input (never credentials), got %v", err)
	}
}

func TestBlockedStaffUserLosesAccessImmediately(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	ctx := context.Background()
	delivery := &recordingDelivery{}
	service, sessions := newAuthTestService(t, pool, delivery)

	// The STAFF fixture carries the mutable state (the owner fixture is
	// protected by the never-zero-active-owners invariant). The restore
	// puts its baseline back (unverified, password-less).
	staffID := userIDByEmail(t, pool, staffEmail)
	restore := func() {
		_, _ = pool.Exec(ctx, `UPDATE public.users SET status = 'active', user_type = 'user',
                        password_hash = NULL, password_algo = NULL, password_updated_at = NULL,
                        email_verified_at = NULL WHERE id = $1`, staffID)
	}
	restore()
	t.Cleanup(restore)

	// The staff fixture signs in through the full MFA flow.
	setFixtureState(t, pool, false, "", "")
	if _, err := pool.Exec(ctx, `
                UPDATE public.users SET email_verified_at = now(), phone_number = NULL,
                       password_hash = $2, password_algo = 'argon2id', password_updated_at = now()
                 WHERE email = $1`, staffEmail, mustHash(t, "Staffable#2026pass")); err != nil {
		t.Fatalf("staff fixture: %v", err)
	}
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })
	result, err := service.LoginMFA(ctx, staffEmail, "Staffable#2026pass", "1.2.3.4", "test")
	if err != nil {
		t.Fatalf("staff stage 1: %v", err)
	}
	raw, principal, err := service.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "1.2.3.4", "test")
	if err != nil {
		t.Fatalf("staff stage 2: %v", err)
	}
	if principal.Role != "user" {
		t.Fatalf("staff fixture must have the user role, got %q", principal.Role)
	}
	if _, _, err := sessions.Validate(ctx, raw); err != nil {
		t.Fatalf("staff session valid: %v", err)
	}

	// An owner disables the staff user through the user-management
	// service (the real path: permission guard + DB + audit + session
	// revocation).
	ownerID := userIDByEmail(t, pool, ownerEmail)
	usersService := users.NewService(pool, &captureMailer{})
	if err := usersService.Disable(ctx, ownerID, staffID); err != nil {
		t.Fatalf("disable through the service failed: %v", err)
	}

	// The staff session fails closed immediately; login is blocked.
	if _, _, err := sessions.Validate(ctx, raw); err == nil {
		t.Fatal("a disabled user's session must fail closed immediately")
	}
	if _, err := service.LoginMFA(ctx, staffEmail, "Staffable#2026pass", "1.2.3.4", "test"); !apperrors.Is(err, "ACCOUNT_BLOCKED") {
		t.Fatalf("disabled login should be ACCOUNT_BLOCKED, got %v", err)
	}

	// Re-enable restores access (a new login is required; the delivery
	// cooldown from the first login is aged out for determinism).
	if err := usersService.Enable(ctx, ownerID, staffID); err != nil {
		t.Fatalf("enable failed: %v", err)
	}
	ageUserDeliveries(t, pool, staffEmail)
	result, err = service.LoginMFA(ctx, staffEmail, "Staffable#2026pass", "1.2.3.4", "test")
	if err != nil {
		t.Fatalf("re-enabled stage 1 should work: %v", err)
	}
	if _, _, err := service.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "1.2.3.4", "test"); err != nil {
		t.Fatalf("re-enabled stage 2 should work: %v", err)
	}
}

func TestPermissionGuardSecondChallenge(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	ownerID := userIDByEmail(t, pool, ownerEmail)

	// The owner's role carries users.read: the guard passes inside a
	// user-scoped transaction.
	err := pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "SELECT private.require_app_permission('users.read')")
		return err
	})
	if err != nil {
		t.Fatalf("owner must pass require_app_permission('users.read'): %v", err)
	}

	// An unknown permission is denied even for the owner — the second
	// challenge resolves from the database, not from Go claims.
	err = pool.WithUserTransaction(ctx, ownerID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "SELECT private.require_app_permission('no.such_permission')")
		return err
	})
	if err == nil {
		t.Fatal("unknown permission must be denied by PostgreSQL")
	}

	// A 'user'-role actor is denied the owner-only permission.
	staffID := userIDByEmail(t, pool, staffEmail)
	err = pool.WithUserTransaction(ctx, staffID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "SELECT private.require_app_permission('users.read')")
		return err
	})
	if err == nil {
		t.Fatal("staff must be denied users.read by the PostgreSQL guard")
	}

	// Without an established app.user_id the guard fails closed.
	if _, err := pool.Exec(ctx, "SELECT private.require_app_permission('users.read')"); err == nil {
		t.Fatal("require_app_permission must fail without app.user_id context")
	}
}

// mustTrusted builds a single-origin trust authority for the CSRF tests.
func mustTrusted(t *testing.T, origins string) *origin.TrustedOrigins {
	t.Helper()
	trusted, err := origin.NewTrustedOrigins(origins)
	if err != nil {
		t.Fatalf("test trusted origins: %v", err)
	}
	return trusted
}

// TestHTTPNativeClientIdentityIsNotAuthentication is the native-transport
// seam regression of the 2026-12-10 login-failure correction: the
// first-party client marker (X-FusionOne-Client) passes the unsafe-method
// CSRF gate WITHOUT any Origin/Referer header — and proves, on the real
// router with the real session service, that the marker is NOT
// authentication: authorization still rejects the request without a
// valid session (401 API_AUTH_REQUIRED), never a silent acceptance.
// Requests with neither marker nor trusted origin still fail closed 403
// CSRF_ORIGIN_REJECTED (the browser gate unchanged).
func TestHTTPNativeClientIdentityIsNotAuthentication(t *testing.T) {
	pool := connectPool(t)

	sessions := authorization.NewSessionService(pool.Pool)
	service := NewService(pool, sessions, []byte("test-otp-hmac-key-32-bytes-long!xy"),
		NewDevCaptureDelivery(func(format string, args ...any) {}), nil, nil)
	handler := NewHandler(service, CookieConfigFor(false, "lax"))
	router := httpapi.NewRouter()
	originCheck := httpapi.OriginValidation(mustTrusted(t, "http://localhost:3000"))
	requireSession := authorization.RequireSession(sessions)
	optionalSession := authorization.OptionalSession(sessions)
	handler.RegisterRoutes(router, requireSession, optionalSession, originCheck, false)

	// 1. The marker passes the CSRF gate and authorization still
	//    demands a real session: 401 API_AUTH_REQUIRED (not 403, not
	//    acceptance).
	req := httptest.NewRequest(http.MethodPost, "/api/auth/password/change",
		strings.NewReader(`{"currentPassword":"x","newPassword":"y"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(origin.ClientIdentityHeader, "android")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("marker without a session: %d %s, want 401 (the marker is not authentication)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "API_AUTH_REQUIRED") {
		t.Fatalf("marker without a session: body %s, want the API_AUTH_REQUIRED envelope", rec.Body.String())
	}

	// 2. The same endpoint with neither marker nor Origin: fail closed
	//    exactly as before (the browser gate must not weaken).
	req = httptest.NewRequest(http.MethodPost, "/api/auth/password/change",
		strings.NewReader(`{"currentPassword":"x","newPassword":"y"}`))
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("no marker, no Origin: %d %s, want 403 CSRF_ORIGIN_REJECTED", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "CSRF_ORIGIN_REJECTED") {
		t.Fatalf("no marker, no Origin: body %s, want the CSRF_ORIGIN_REJECTED envelope", rec.Body.String())
	}

	// 3. The pre-fix production failure path, now passing the gate: the
	//    native login request reaches VALIDATION (400 API_REQUEST_INVALID
	//    for an empty body — the same answer production gives a trusted
	//    Tauri request), never the CSRF 403 the operator's device hit.
	req = httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(origin.ClientIdentityHeader, "android")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("native login with an empty body: %d %s, want 400 (gate passed, validation ran)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "API_REQUEST_INVALID") {
		t.Fatalf("native login with an empty body: body %s, want the API_REQUEST_INVALID envelope", rec.Body.String())
	}
}
