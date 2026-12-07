// Copyright (c) 2026 developerasaad
// All rights reserved.

// Authentication flow integration tests (the mandate's backend test
// list): the login MFA state machine, OTP policy enforcement, the reset
// flow, onboarding gating, session issuance rules, and the dev-capture
// properties. These run against the isolated TEST database using the
// REAL service stack (Argon2id, digests, HMAC challenges) — the delivery
// boundary is a recording fake so no provider is contacted; the same
// real codes the production flow generates are captured and replayed
// through the normal verification path (there is NO bypass anywhere).
package authentication

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"fusionone.com/server/internal/platform/authorization"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
)

// randomSessionToken mints an opaque session-token-shaped value and its
// SHA-256 hex digest (the same stored form app_sessions uses).
func randomSessionToken(t *testing.T) (raw, digestHex string) {
	t.Helper()
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		t.Fatalf("token: %v", err)
	}
	raw = hex.EncodeToString(buf)
	return raw, preauthDigest(raw)
}

// recordedCode is one captured delivery.
type recordedCode struct {
	Channel       string
	Destination   string
	Code          string
	Purpose       string
	ExpiryMinutes int
	Intent        string
}

// recordingDelivery is the test delivery boundary: every delivered code is
// recorded (and would be captured in development) — the tests submit the
// SAME code through the normal verification endpoint.
type recordingDelivery struct {
	mu    sync.Mutex
	codes []recordedCode
	fail  bool
}

func (d *recordingDelivery) Deliver(_ context.Context, channel, destination, code, purposeLabel string, expiryMinutes int, deliveryID string) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.fail {
		return "", apperrors.New("OTP_DELIVERY_UNAVAILABLE", 503, apperrors.CategoryDependency, "delivery forced failure")
	}
	d.codes = append(d.codes, recordedCode{Channel: channel, Destination: destination, Code: code, Purpose: purposeLabel,
		ExpiryMinutes: expiryMinutes, Intent: deliveryID})
	return "test-message-id", nil
}

func (d *recordingDelivery) count() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.codes)
}

func (d *recordingDelivery) last() recordedCode {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.codes[len(d.codes)-1]
}

// snapshotCodes returns every delivered code (for coordination
// assertions across concurrent sends).
func (d *recordingDelivery) snapshotCodes() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([]string, 0, len(d.codes))
	for _, c := range d.codes {
		out = append(out, c.Code)
	}
	return out
}

// newAuthTestService wires the full stack with the recording delivery and
// a fixed HMAC key.
func newAuthTestService(t *testing.T, pool *database.Pool, delivery *recordingDelivery) (*Service, *authorization.SessionService) {
	t.Helper()
	sessions := authorization.NewSessionService(pool.Pool)
	svc := NewService(pool, sessions,
		[]byte("test-otp-hmac-key-32-bytes-long!xy"), delivery, nil, nil)
	return svc, sessions
}

// fixtureUserID returns the owner fixture's id.
func fixtureUserID(t *testing.T, pool *database.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE email = $1`, ownerEmail).Scan(&id); err != nil {
		t.Fatalf("load owner fixture: %v", err)
	}
	return id
}

// setFixtureState shapes the owner fixture's verification/password state.
func setFixtureState(t *testing.T, pool *database.Pool, emailVerified, phoneVerified bool, phone string, password string) {
	t.Helper()
	ctx := context.Background()
	var pw any
	if password != "" {
		hash, err := HashPassword(password)
		if err != nil {
			t.Fatalf("hash: %v", err)
		}
		pw = hash
	}
	var phoneVal any
	if phone != "" {
		phoneVal = phone
	}
	tag, err := pool.Exec(ctx, `
                UPDATE public.users
                   SET email_verified_at = CASE WHEN $2::boolean THEN now() ELSE NULL END,
                       phone_number = $3::text,
                       phone_verified_at = CASE WHEN $4::boolean THEN now() ELSE NULL END,
                       password_hash = $5::text,
                       password_algo = CASE WHEN $5::text IS NULL THEN NULL ELSE 'argon2id' END,
                       password_updated_at = CASE WHEN $5::text IS NULL THEN NULL ELSE now() END,
                       preferred_mfa_channel = NULL
                 WHERE email = $1`, ownerEmail, emailVerified, phoneVal, phoneVerified, pw)
	if err != nil {
		t.Fatalf("set fixture state: %v", err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatal("fixture row not updated")
	}
	// Clean slate for V2 rows + sessions.
	_, _ = pool.Exec(ctx, `DELETE FROM public.auth_transactions WHERE user_id IN (SELECT id FROM public.users WHERE email = $1)`, ownerEmail)
	_, _ = pool.Exec(ctx, `DELETE FROM public.app_sessions WHERE user_id IN (SELECT id FROM public.users WHERE email = $1)`, ownerEmail)
}

func TestLoginMFAStateMachine(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// A READY account: verified email + password.
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// ── Wrong password: NO challenge, NO delivery, uniform error. ─────────
	delivery.codes = nil
	if _, err := svc.LoginMFA(ctx, ownerEmail, "wrong-password", "9.9.9.9", "test"); !apperrors.Is(err, "INVALID_CREDENTIALS") {
		t.Fatalf("wrong password must be uniform INVALID_CREDENTIALS, got %v", err)
	}
	if delivery.count() != 0 {
		t.Fatal("a wrong password must never trigger a delivery")
	}
	var challenges int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.auth_challenges c
                   JOIN public.auth_transactions t ON t.id = c.transaction_id
                   JOIN public.users u ON u.id = t.user_id
                  WHERE u.email = $1`, ownerEmail).Scan(&challenges); err != nil {
		t.Fatalf("count challenges: %v", err)
	}
	if challenges != 0 {
		t.Fatal("a wrong password must create no challenge row for the account")
	}

	// ── Correct password: preauth + OTP, but NO session yet. ──────────────
	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login stage 1: %v", err)
	}
	if result.Status == nil || result.Status.Channel == "" {
		t.Fatal("stage 1 must return the challenge status")
	}
	if result.PreauthToken == "" {
		t.Fatal("stage 1 must return the preauth token for the cookie")
	}
	if delivery.count() != 1 {
		t.Fatalf("stage 1 must deliver exactly one code, got %d", delivery.count())
	}
	if delivery.last().Channel != "email" {
		t.Fatalf("email-verified account without phone must be challenged on email, got %s", delivery.last().Channel)
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatalf("a correct password alone must create NO session, got %d", sess)
	}

	// The preauth token cannot authenticate a business request: resolving it
	// as a session fails closed.
	if _, _, err := svc.sessions.Validate(ctx, result.PreauthToken); err == nil {
		t.Fatal("the preauth token must never validate as an app session")
	}

	// ── Wrong OTP: no session; attempts burn. ─────────────────────────────
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, "000000", "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("wrong OTP must be OTP_INVALID, got %v", err)
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatal("a wrong OTP must create no session")
	}

	// ── Correct OTP: exactly one session with provenance. ─────────────────
	raw, principal, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("correct OTP: %v", err)
	}
	if principal == nil || principal.Email != ownerEmail {
		t.Fatalf("principal must be the fixture owner, got %+v", principal)
	}
	if raw == "" || raw == result.PreauthToken {
		t.Fatal("the session token must be fresh, never the preauth token")
	}
	if sess := countSessions(t, pool); sess != 1 {
		t.Fatalf("exactly one session expected, got %d", sess)
	}

	// ── The consumed transaction can never mint a second session. ─────────
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("a consumed transaction must fail closed, got %v", err)
	}
	if sess := countSessions(t, pool); sess != 1 {
		t.Fatal("no second session may be minted from a consumed transaction")
	}

	// The DB stores only the keyed MAC — never the raw code.
	var macRows int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.auth_challenges WHERE otp_mac = $1`, delivery.last().Code).Scan(&macRows); err != nil {
		t.Fatalf("mac scan: %v", err)
	}
	if macRows != 0 {
		t.Fatal("the raw OTP must never be stored (only the keyed MAC)")
	}
}

func TestLoginMFAConcurrentVerifySingleSession(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	code := delivery.last().Code

	var wg sync.WaitGroup
	results := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _, err := svc.MFAVerify(ctx, result.PreauthToken, code, "9.9.9.9", "test")
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	successes := 0
	for err := range results {
		if err == nil {
			successes++
		}
	}
	if successes != 1 {
		t.Fatalf("concurrent verification of one challenge must succeed EXACTLY once, got %d", successes)
	}
	if sess := countSessions(t, pool); sess != 1 {
		t.Fatalf("one completed transaction must yield one session, got %d", sess)
	}
}

func TestOTPPolicyEnforcement(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}

	// ── Resend cooldown: an immediate resend is rejected. ─────────────────
	if _, err := svc.SendCurrentCode(ctx, result.PreauthToken, ""); !apperrors.Is(err, "OTP_RESEND_COOLDOWN") {
		t.Fatalf("immediate resend must hit the cooldown, got %v", err)
	}

	// ── Max attempts: five wrong codes exhaust the challenge. ─────────────
	for i := 0; i < 5; i++ {
		if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, "000000", "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
			t.Fatalf("attempt %d must be OTP_INVALID, got %v", i+1, err)
		}
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("exhausted challenge must reject even the correct code, got %v", err)
	}

	// A fresh transaction + code works again (the retry path).
	result2, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("fresh stage 1: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result2.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("fresh code verify: %v", err)
	}
}

func TestSameCodeAcrossTransports(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	// Verified email + VERIFIED phone: both transports available.
	setFixtureState(t, pool, true, true, "+919999900000", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	firstCode := delivery.last().Code
	var attemptsAfterBurn int

	// ── The send cooldown is shared by every delivery (resend AND transport
	//    switch): an immediate second send is rejected. ─────────────────────
	if _, err := svc.SendCurrentCode(ctx, result.PreauthToken, "whatsapp"); !apperrors.Is(err, "OTP_RESEND_COOLDOWN") {
		t.Fatalf("an immediate transport switch must respect the shared cooldown, got %v", err)
	}

	// ── Wrong codes burn attempts FIRST (2 of 5) — the transport switch
	//    below must NOT reset them. ─────────────────────────────────────────
	for i := 0; i < 2; i++ {
		if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, "000000", "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
			t.Fatalf("attempt %d must burn, got %v", i+1, err)
		}
	}
	if err := pool.QueryRow(ctx, `SELECT attempts FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&attemptsAfterBurn); err != nil {
		t.Fatalf("read attempts: %v", err)
	}
	if attemptsAfterBurn != 2 {
		t.Fatalf("two wrong codes must burn exactly two attempts, got %d", attemptsAfterBurn)
	}

	// Age the delivery past the cooldown window.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '1 minute'
                 WHERE challenge_id IN (SELECT c.id FROM public.auth_challenges c
                                           JOIN public.auth_transactions t ON t.id = c.transaction_id
                                          WHERE t.token_digest = $1)`,
		preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("age delivery: %v", err)
	}

	// ── Switch transport: the SAME still-active code is re-delivered. ─────
	var expiresBefore time.Time
	if err := pool.QueryRow(ctx, `SELECT expires_at FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&expiresBefore); err != nil {
		t.Fatalf("read expiry: %v", err)
	}
	status, err := svc.SendCurrentCode(ctx, result.PreauthToken, "email")
	if err != nil {
		t.Fatalf("transport switch: %v", err)
	}
	secondCode := delivery.last().Code
	if secondCode != firstCode {
		t.Fatal("sending through another verified transport must re-deliver the SAME active code")
	}
	if delivery.last().Channel != "email" {
		t.Fatalf("the re-delivery must go through email, got %s", delivery.last().Channel)
	}
	// The status lists BOTH transports the code went to.
	if len(status.DeliveredTo) != 2 {
		t.Fatalf("the response must list both delivered transports, got %+v", status.DeliveredTo)
	}
	// Expiry was NOT extended.
	var expiresAfter time.Time
	if err := pool.QueryRow(ctx, `SELECT expires_at FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&expiresAfter); err != nil {
		t.Fatalf("read expiry after: %v", err)
	}
	if !expiresAfter.Equal(expiresBefore) {
		t.Fatal("a transport switch must never extend the code expiry")
	}
	// Attempts were NOT reset.
	var attemptsAfter int
	if err := pool.QueryRow(ctx, `SELECT attempts FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&attemptsAfter); err != nil {
		t.Fatalf("read attempts after: %v", err)
	}
	if attemptsAfter != attemptsAfterBurn {
		t.Fatalf("a transport switch must never reset attempts (had %d, got %d)", attemptsAfterBurn, attemptsAfter)
	}
	// Exactly ONE active challenge still exists (no second challenge minted).
	var active int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)
                   AND consumed_at IS NULL AND superseded_at IS NULL`,
		preauthDigest(result.PreauthToken)).Scan(&active); err != nil {
		t.Fatalf("count active: %v", err)
	}
	if active != 1 {
		t.Fatalf("transport switching must keep exactly ONE active challenge, got %d", active)
	}

	// The SAME code (received through EITHER transport) verifies.
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, firstCode, "9.9.9.9", "test"); err != nil {
		t.Fatalf("the same code delivered through both transports must verify: %v", err)
	}

	// Unverified/absent channels are rejected.
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	result3, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1 (no phone): %v", err)
	}
	if _, err := svc.SendCurrentCode(ctx, result3.PreauthToken, "whatsapp"); !apperrors.Is(err, "OTP_CHANNEL_UNAVAILABLE") {
		t.Fatalf("unverified transport send must fail, got %v", err)
	}
}

// TestExpiredCodeRegeneration: when the current challenge is EXPIRED, a
// send mints a NEW code (the explicit regeneration policy) bounded by the
// transaction-wide attempt budget — a fresh code does not reset the total.
func TestExpiredCodeRegeneration(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	firstCode := delivery.last().Code

	// Force-expire the challenge + age the delivery: a NEW code is minted.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenges SET expires_at = now() - interval '1 minute',
                       created_at = now() - interval '2 minute'
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("expire: %v", err)
	}
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minute'
                 WHERE challenge_id IN (SELECT c.id FROM public.auth_challenges c
                                           JOIN public.auth_transactions t ON t.id = c.transaction_id
                                          WHERE t.token_digest = $1)`,
		preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("age: %v", err)
	}
	if _, err := svc.SendCurrentCode(ctx, result.PreauthToken, ""); err != nil {
		t.Fatalf("regeneration after expiry: %v", err)
	}
	newCode := delivery.last().Code
	if newCode == firstCode {
		t.Fatal("an expired challenge must yield a NEW code on the next send")
	}
	// The old (expired) code is dead; the new one verifies.
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, firstCode, "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("the superseded expired code must be dead, got %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, newCode, "9.9.9.9", "test"); err != nil {
		t.Fatalf("the regenerated code must verify: %v", err)
	}
}

// TestPhoneIsNeverALoginIdentity: a phone number — VERIFIED or not — is
// NEVER an account/login identity. Supplying one as the login identifier
// simply does not resolve an account (uniform INVALID_CREDENTIALS).
func TestPhoneIsNeverALoginIdentity(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// Email verified, phone configured but UNVERIFIED, password set.
	setFixtureState(t, pool, true, false, "+919999900001", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// An UNVERIFIED phone must not resolve the account: supplying one in the
	// email field is rejected as malformed input (uniform, no disclosure).
	if _, err := svc.LoginMFA(ctx, "+919999900001", "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("an unverified phone must never act as a login identifier, got %v", err)
	}

	// A VERIFIED phone is STILL not a login identity (email only).
	setFixtureState(t, pool, true, true, "+919999900002", "V2TestPass#2026")
	if _, err := svc.LoginMFA(ctx, "+919999900002", "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("even a verified phone must never act as a login identifier, got %v", err)
	}
	if delivery.count() != 0 {
		t.Fatal("a phone-identifier login must never trigger a delivery")
	}

	// The verified EMAIL identity works (the WhatsApp transport still serves
	// OTP delivery — it is a verification transport, not an identity).
	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("verified email identifier must work: %v", err)
	}
	if delivery.last().Channel != "whatsapp" {
		t.Fatalf("default preferred transport is the verified WhatsApp, got %s", delivery.last().Channel)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("whatsapp-delivered code must verify: %v", err)
	}
}

func TestOnboardingGating(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// ── No contact verified: password creation is forbidden. ──────────────
	setFixtureState(t, pool, false, false, "", "")
	started, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || started == nil {
		t.Fatalf("onboarding start for an unverified account: %v / %+v", err, started)
	}
	if _, err := svc.OnboardingSetPassword(ctx, started.PreauthToken, "NewPassword#1"); !apperrors.Is(err, "CONTACT_VERIFICATION_REQUIRED") {
		t.Fatalf("password before ANY contact verification must be rejected, got %v", err)
	}

	// ── Verify the email through the OTP; the password then becomes
	//    possible; the MANDATORY email gate opens the session.
	if _, err := svc.SendCurrentCode(ctx, started.PreauthToken, "email"); err != nil {
		t.Fatalf("onboarding send: %v", err)
	}
	verified, err := svc.OnboardingVerify(ctx, started.PreauthToken, delivery.last().Code)
	if err != nil {
		t.Fatalf("onboarding verify: %v", err)
	}
	if verified.Status.NextStep != "create_password" {
		t.Fatalf("after email verification the next step is the password, got %s", verified.Status.NextStep)
	}
	pw, err := svc.OnboardingSetPassword(ctx, verified.PreauthToken, "NewPassword#1")
	if err != nil {
		t.Fatalf("password after verification: %v", err)
	}
	if pw.Status.NextStep != "complete" {
		t.Fatalf("email-first onboarding completes after the password, got %s", pw.Status.NextStep)
	}

	// READY now: a normal MFA login issues a session.
	result, err := svc.LoginMFA(ctx, ownerEmail, "NewPassword#1", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login after onboarding: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("verify after onboarding: %v", err)
	}
	if sess := countSessions(t, pool); sess != 1 {
		t.Fatalf("one session expected after the full onboarding + login, got %d", sess)
	}
	_ = sessions
}

func TestMandatoryEmailBlocksSession(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// Phone VERIFIED + password set, but the mandatory email UNVERIFIED:
	// onboarding-only — no application session.
	setFixtureState(t, pool, false, true, "+919999900003", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	if result.OnboardingState != StateEmailVerificationRequired {
		t.Fatalf("unverified mandatory email must route to onboarding, got %s", result.OnboardingState)
	}
	if result.Status != nil {
		t.Fatal("an onboarding-routed login sends no OTP")
	}
	if delivery.count() != 0 {
		t.Fatal("no delivery may happen on the onboarding routing path")
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatal("an unverified-email account must hold no application session")
	}

	// Completing the email verification through onboarding readies the
	// account (the postponed step).
	if _, err := svc.SendCurrentCode(ctx, result.PreauthToken, "email"); err != nil {
		t.Fatalf("onboarding send: %v", err)
	}
	if _, err := svc.OnboardingVerify(ctx, result.PreauthToken, delivery.last().Code); err != nil {
		t.Fatalf("onboarding verify: %v", err)
	}
	login, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login after email verification: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, login.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("verify after email verification: %v", err)
	}
}

func TestPasswordResetViaOTP(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "OldPassword#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// Establish TWO live sessions (the reset must revoke ALL).
	s1, _, err := sessions.Create(ctx, fixtureUserID(t, pool), "1.1.1.1", "test-a", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session 1: %v", err)
	}
	s2, _, err := sessions.Create(ctx, fixtureUserID(t, pool), "1.1.1.1", "test-b", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session 2: %v", err)
	}
	_ = s2

	// Start the reset: uniform for unknown identifiers too.
	raw, err := svc.ForgotPasswordStart(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || raw == "" {
		t.Fatalf("forgot start: %v / %q", err, raw)
	}
	if _, err := svc.ForgotPasswordStart(ctx, "ghost@nowhere.test", "9.9.9.9", "test"); err != nil {
		t.Fatalf("unknown identifier forgot start must be uniform-ok, got %v", err)
	}

	// Wrong code rejected; the correct code resets + revokes everything.
	if err := svc.ResetPasswordWithOTP(ctx, raw, "000000", "NewPassword#2027"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("wrong reset code must be OTP_INVALID, got %v", err)
	}
	if err := svc.ResetPasswordWithOTP(ctx, raw, delivery.last().Code, "NewPassword#2027"); err != nil {
		t.Fatalf("reset: %v", err)
	}
	if _, _, err := sessions.Validate(ctx, s1); err == nil {
		t.Fatal("the reset must revoke ALL existing sessions")
	}
	// The new password works; the old one does not.
	if _, err := svc.LoginMFA(ctx, ownerEmail, "OldPassword#2026", "9.9.9.9", "test"); !apperrors.Is(err, "INVALID_CREDENTIALS") {
		t.Fatalf("old password must fail after the reset, got %v", err)
	}
	if _, err := svc.LoginMFA(ctx, ownerEmail, "NewPassword#2027", "9.9.9.9", "test"); err != nil {
		t.Fatalf("new password must work: %v", err)
	}
}

func TestBlockedAndNoRoleAccounts(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	ctx := context.Background()

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)

	// The STAFF fixture carries the mutable state (the owner fixture is
	// protected by the never-zero-active-owners invariant).
	var staffID string
	if err := pool.QueryRow(ctx,
		`SELECT id FROM public.users WHERE email = $1`, staffEmail).Scan(&staffID); err != nil {
		t.Fatalf("load staff fixture: %v", err)
	}
	restore := func() {
		_, _ = pool.Exec(ctx, `UPDATE public.users SET status = 'active', user_type = 'user',
                        password_hash = NULL, password_algo = NULL, password_updated_at = NULL,
                        email_verified_at = NULL WHERE id = $1`, staffID)
	}
	restore()
	t.Cleanup(restore)
	if _, err := pool.Exec(ctx, `
                UPDATE public.users
                   SET password_hash = $2, password_algo = 'argon2id', password_updated_at = now(),
                       email_verified_at = now(), status = 'active', user_type = 'user'
                 WHERE id = $1`, staffID, mustHash(t, "V2TestPass#2026")); err != nil {
		t.Fatalf("staff state: %v", err)
	}

	// Blocked: uniform invalid-credentials (no account-state disclosure).
	if _, err := pool.Exec(ctx, `UPDATE public.users SET status = 'blocked' WHERE id = $1`, staffID); err != nil {
		t.Fatalf("block: %v", err)
	}
	// Correct credentials on a blocked account: the explicit terminal
	// ACCOUNT_BLOCKED (the login page routes to /blocked) — never a
	// challenge, never a delivery, never a session.
	if _, err := svc.LoginMFA(ctx, staffEmail, "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "ACCOUNT_BLOCKED") {
		t.Fatalf("blocked account with correct password must answer ACCOUNT_BLOCKED, got %v", err)
	}
	if delivery.count() != 0 {
		t.Fatal("a blocked account must receive no delivery")
	}
	if _, err := pool.Exec(ctx, `UPDATE public.users SET status = 'active' WHERE id = $1`, staffID); err != nil {
		t.Fatalf("unblock: %v", err)
	}

	// No role: blocked from the MFA flow (no application access).
	if _, err := pool.Exec(ctx, `UPDATE public.users SET user_type = NULL WHERE id = $1`, staffID); err != nil {
		t.Fatalf("clear role: %v", err)
	}
	// NULL role users cannot be READY; state routes to onboarding.
	result, err := svc.LoginMFA(ctx, staffEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	if result.OnboardingState == "" || result.Status != nil {
		t.Fatalf("a no-role account must route to onboarding (no OTP), got %+v", result)
	}
	if _, err := pool.Exec(ctx, `UPDATE public.users SET user_type = 'user' WHERE id = $1`, staffID); err != nil {
		t.Fatalf("restore role: %v", err)
	}
}

// mustHash hashes a test password or fails.
func mustHash(t *testing.T, password string) string {
	t.Helper()
	hash, err := HashPassword(password)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	return hash
}

func TestProviderSendFailureIsUniform(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// Login-MFA delivery failure surfaces (the user retries).
	delivery.fail = true
	if _, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "OTP_DELIVERY_UNAVAILABLE") {
		t.Fatalf("login delivery failure must surface, got %v", err)
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatal("a failed delivery must leave no session")
	}

	// Forgot-start stays uniform ({ok:true} semantics — no disclosure).
	delivery.codes = nil
	raw, err := svc.ForgotPasswordStart(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("forgot start with failing delivery: %v", err)
	}
	if raw == "" {
		t.Fatal("the reset transaction must still open (uniform response, retryable)")
	}
}

func TestContactChangeKeepsOldContactUntilProof(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	recentMFA := time.Now()

	// The test PROVES the email change by persisting a replacement — the
	// cleanup must restore the canonical fixture address (setFixtureState
	// anchors on it).
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET email = $2 WHERE id = $1`, userID, ownerEmail)
		setFixtureState(t, pool, false, false, "", "")
	})

	// ── Email change: the old verified email stays until the proof. ──────
	step, err := svc.StartEmailChange(ctx, userID, "replacement@fusionone.test", "9.9.9.9", "test", &recentMFA)
	if err != nil {
		t.Fatalf("email change start: %v", err)
	}
	if step.PreauthToken == "" {
		t.Fatal("the email-change preauth token must reach the cookie")
	}
	var emailNow string
	if err := pool.QueryRow(ctx, `SELECT email FROM public.users WHERE id = $1`, userID).Scan(&emailNow); err != nil {
		t.Fatalf("read email: %v", err)
	}
	if emailNow != ownerEmail {
		t.Fatal("the old verified email must remain until the new one is proven")
	}
	// The OTP went to the NEW address.
	if delivery.last().Destination != "replacement@fusionone.test" {
		t.Fatalf("the email-change OTP must go to the NEW address, got %s", delivery.last().Destination)
	}
	if err := svc.ConfirmEmailChange(ctx, step.PreauthToken, delivery.last().Code); err != nil {
		t.Fatalf("email change confirm: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT email FROM public.users WHERE id = $1`, userID).Scan(&emailNow); err != nil {
		t.Fatalf("read email: %v", err)
	}
	if emailNow != "replacement@fusionone.test" {
		t.Fatalf("the proven email must be persisted, got %s", emailNow)
	}
	// And it is VERIFIED.
	var verified bool
	if err := pool.QueryRow(ctx, `SELECT email_verified_at IS NOT NULL FROM public.users WHERE id = $1`, userID).Scan(&verified); err != nil || !verified {
		t.Fatalf("the replacement email must be verified: %v / %v", verified, err)
	}

	// ── Phone change: same semantics + duplicate rejection. ───────────────
	step2, err := svc.StartPhoneChange(ctx, userID, "+919999900004", "9.9.9.9", "test", &recentMFA)
	if err != nil {
		t.Fatalf("phone change start: %v", err)
	}
	var phoneNow *string
	if err := pool.QueryRow(ctx, `SELECT phone_number FROM public.users WHERE id = $1`, userID).Scan(&phoneNow); err != nil {
		t.Fatalf("read phone: %v", err)
	}
	if phoneNow != nil {
		t.Fatal("no phone existed; none may appear before the proof")
	}
	if err := svc.ConfirmPhoneChange(ctx, step2.PreauthToken, delivery.last().Code); err != nil {
		t.Fatalf("phone change confirm: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT phone_number FROM public.users WHERE id = $1`, userID).Scan(&phoneNow); err != nil {
		t.Fatalf("read phone: %v", err)
	}
	if phoneNow == nil || *phoneNow != "+919999900004" {
		t.Fatalf("the proven phone must be persisted, got %v", phoneNow)
	}
}

// TestRecentVerificationGate: sensitive operations require the session's
// recent proof of identity to be fresh (the ONE centralized window); a
// stale or missing proof returns the stable RECENT_VERIFICATION_REQUIRED
// condition — and the identity-verification flow refreshes the CURRENT
// session's window so the operation can resume.
func TestRecentVerificationGate(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// A STALE proof (outside the 15-minute window) is rejected.
	stale := time.Now().Add(-30 * time.Minute)
	if _, err := svc.StartEmailChange(ctx, userID, "x@fusionone.test", "9.9.9.9", "test", &stale); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("a stale proof must require identity verification, got %v", err)
	}
	// No proof at all: fail closed.
	if _, err := svc.StartEmailChange(ctx, userID, "x@fusionone.test", "9.9.9.9", "test", nil); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("a session without a proof timestamp must require identity verification, got %v", err)
	}
	if _, err := svc.StartPhoneChange(ctx, userID, "+919999900010", "9.9.9.9", "test", nil); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("phone change must require identity verification, got %v", err)
	}
	if err := svc.RemovePhone(ctx, userID, nil); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("phone removal must require identity verification, got %v", err)
	}
	if err := svc.ChangePassword(ctx, userID, "V2TestPass#2026", "BrandNew#2028", "session-x", nil); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("password change must require identity verification, got %v", err)
	}

	// ── The identity-verification flow: send through a verified transport,
	//    verify (channel-agnostic), the CURRENT session's window refreshes,
	//    and the sensitive operation then succeeds. ────────────────────────
	fresh := time.Now().Add(-1 * time.Minute) // fresh proof
	_ = fresh
	// Create a real session to refresh.
	rawSess, sessA, err := sessions.Create(ctx, userID, "1.1.1.1", "gate-test", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	// The session's recent proof starts fresh (login MFA initialized it).
	staleProof := time.Now().Add(-30 * time.Minute)
	if _, err := pool.Exec(ctx, `UPDATE public.app_sessions SET recent_verification_at = $2 WHERE id = $1`, sessA.ID, staleProof); err != nil {
		t.Fatalf("stale the proof: %v", err)
	}
	// Read it back through the middleware path (the trusted timestamp).
	_, _, prov, err := sessions.ValidateWithProvenance(ctx, rawSess)
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if prov.RecentVerificationAt == nil || time.Since(*prov.RecentVerificationAt) < -time.Hour {
		t.Fatal("the provenance must carry the recent-verification timestamp")
	}
	if _, err := svc.StartEmailChange(ctx, userID, "x@fusionone.test", "9.9.9.9", "test", prov.RecentVerificationAt); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("the stale session proof must still gate, got %v", err)
	}

	// The identity-verification flow refreshes the CURRENT session.
	step, err := svc.StartRecentVerification(ctx, userID, "", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("identity verification start: %v", err)
	}
	if step.PreauthToken == "" {
		t.Fatal("the step-up preauth token must reach the cookie")
	}
	if delivery.last().Channel != "email" {
		t.Fatalf("identity verification delivers through a VERIFIED transport, got %s", delivery.last().Channel)
	}
	if err := svc.CompleteRecentVerification(ctx, step.PreauthToken, delivery.last().Code, sessA.ID); err != nil {
		t.Fatalf("identity verification complete: %v", err)
	}
	// The session's proof is now fresh: the sensitive operation succeeds.
	_, _, prov2, err := sessions.ValidateWithProvenance(ctx, rawSess)
	if err != nil {
		t.Fatalf("re-validate: %v", err)
	}
	if prov2.RecentVerificationAt == nil || time.Since(*prov2.RecentVerificationAt) > time.Minute {
		t.Fatal("the identity verification must refresh the current session's proof")
	}
	if _, err := svc.StartEmailChange(ctx, userID, "x@fusionone.test", "9.9.9.9", "test", prov2.RecentVerificationAt); err != nil {
		t.Fatalf("a refreshed session must pass the gate: %v", err)
	}
	// A wrong identity-verification code is rejected and burns attempts.
	step2, err := svc.StartRecentVerification(ctx, userID, "", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("identity verification start 2: %v", err)
	}
	if err := svc.CompleteRecentVerification(ctx, step2.PreauthToken, "000000", sessA.ID); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("wrong identity-verification code must be OTP_INVALID, got %v", err)
	}
}

// TestPhoneRemovalResetsPreference: removing the verified phone resets a
// WhatsApp preference to email ATOMICALLY (never leaving a WhatsApp
// preference without a verified phone), and the DB constraint pins it.
func TestPhoneRemovalResetsPreference(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)

	setFixtureState(t, pool, true, true, "+919999900011", "V2TestPass#2026")
	if _, err := pool.Exec(ctx, `UPDATE public.users SET preferred_mfa_channel = 'whatsapp' WHERE id = $1`, userID); err != nil {
		t.Fatalf("set preference: %v", err)
	}
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	fresh := time.Now()
	if err := svc.RemovePhone(ctx, userID, &fresh); err != nil {
		t.Fatalf("phone removal: %v", err)
	}
	var phone *string
	var preferred *string
	if err := pool.QueryRow(ctx, `SELECT phone_number, preferred_mfa_channel FROM public.users WHERE id = $1`, userID).Scan(&phone, &preferred); err != nil {
		t.Fatalf("read state: %v", err)
	}
	if phone != nil {
		t.Fatal("the phone must be removed")
	}
	if preferred == nil || *preferred != "email" {
		t.Fatalf("a WhatsApp preference must atomically fall back to email, got %v", preferred)
	}
	// Removing again (no phone configured) → explicit conflict.
	if err := svc.RemovePhone(ctx, userID, &fresh); !apperrors.Is(err, "PHONE_NOT_CONFIGURED") {
		t.Fatalf("removing a non-configured phone must conflict, got %v", err)
	}
	// The DB constraint pins the invariant: a WhatsApp preference without a
	// verified phone can never be written.
	if _, err := pool.Exec(ctx, `UPDATE public.users SET preferred_mfa_channel = 'whatsapp' WHERE id = $1`, userID); err == nil {
		t.Fatal("the DB must reject a WhatsApp preference without a verified phone")
	}
}

// TestChangePasswordRecentVerification: the password change requires a
// fresh proof; with one, current + new password complete and the OTHER
// sessions are revoked.
func TestChangePasswordRecentVerification(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	rawCurrent, sessCurrent, err := sessions.Create(ctx, userID, "1.1.1.1", "current", "password_mfa", "email")
	if err != nil {
		t.Fatalf("current session: %v", err)
	}
	rawOther, _, err := sessions.Create(ctx, userID, "1.1.1.1", "other", "password_mfa", "email")
	if err != nil {
		t.Fatalf("other session: %v", err)
	}
	fresh := time.Now()
	if err := svc.ChangePassword(ctx, userID, "V2TestPass#2026", "BrandNew#2028", sessCurrent.ID, &fresh); err != nil {
		t.Fatalf("password change with a fresh proof: %v", err)
	}
	// The OTHER session is revoked; the current one survives.
	if _, _, err := sessions.Validate(ctx, rawOther); err == nil {
		t.Fatal("the other session must be revoked by the password change")
	}
	if _, _, err := sessions.Validate(ctx, rawCurrent); err != nil {
		t.Fatalf("the current session must survive: %v", err)
	}
	// The new password works.
	if _, err := svc.LoginMFA(ctx, ownerEmail, "BrandNew#2028", "9.9.9.9", "test"); err != nil {
		t.Fatalf("new password must work: %v", err)
	}
}

func TestSessionListingAndRevocation(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)

	// Two provenance-carrying sessions (every live session carries MFA
	// provenance; a provenance-less row is inserted directly to prove the
	// revocation surface handles historical rows too).
	rawA, _, err := sessions.Create(ctx, userID, "1.1.1.1", "a", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session a: %v", err)
	}
	rawB, _, err := sessions.Create(ctx, userID, "1.1.1.1", "b", "password_mfa", "whatsapp")
	if err != nil {
		t.Fatalf("session b: %v", err)
	}
	legacyRaw, legacyDigest := randomSessionToken(t)
	var legacyID string
	if err := pool.QueryRow(ctx, `
                INSERT INTO public.app_sessions (user_id, token_digest, created_at, expires_at, created_by_ip)
                VALUES ($1, $2, now(), now() + interval '1 day', '1.1.1.1')
                RETURNING id::text`, userID, legacyDigest).Scan(&legacyID); err != nil {
		t.Fatalf("provenance-less session insert: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.app_sessions WHERE id = $1`, legacyID)
	})
	var idA, idB string
	if err := pool.QueryRow(ctx, `SELECT id::text FROM public.app_sessions WHERE user_id = $1 AND auth_method = 'password_mfa' AND mfa_channel = 'email'`, userID).Scan(&idA); err != nil {
		t.Fatalf("session a id: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id::text FROM public.app_sessions WHERE user_id = $1 AND auth_method = 'password_mfa' AND mfa_channel = 'whatsapp'`, userID).Scan(&idB); err != nil {
		t.Fatalf("session b id: %v", err)
	}

	// Listing marks the current session and carries provenance.
	views, err := svc.ListSessions(ctx, userID, idA)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(views) != 3 {
		t.Fatalf("three sessions expected, got %d", len(views))
	}
	foundCurrent, foundOther, foundLegacy := false, false, false
	for _, v := range views {
		if v.ID == idA {
			foundCurrent = v.Current && v.AuthMethod != nil && *v.AuthMethod == "password_mfa"
		}
		if v.ID == idB {
			foundOther = !v.Current && v.MFAChannel != nil && *v.MFAChannel == "whatsapp"
		}
		if v.ID == legacyID {
			foundLegacy = !v.Current && v.AuthMethod == nil
		}
	}
	if !foundCurrent || !foundOther || !foundLegacy {
		t.Fatalf("session listing must mark current + provenance, got %+v", views)
	}

	// Revoking the other provenance session kills exactly that one; the
	// CURRENT session is never revocable here (sign-out owns it).
	if err := svc.RevokeSession(ctx, userID, idB, idA, "user_revoked"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if _, _, err := sessions.Validate(ctx, rawB); err == nil {
		t.Fatal("the revoked session must fail validation")
	}
	if _, _, err := sessions.Validate(ctx, rawA); err != nil {
		t.Fatalf("the current session must survive: %v", err)
	}
	// Targeting the CURRENT session → explicit conflict.
	if err := svc.RevokeSession(ctx, userID, idA, idA, "user_revoked"); !apperrors.Is(err, "SESSION_CURRENT_NOT_REVOKABLE") {
		t.Fatalf("the current session must not be revocable, got %v", err)
	}
	// A malformed id is rejected before any database round trip.
	if err := svc.RevokeSession(ctx, userID, "not-a-uuid", idA, "user_revoked"); !apperrors.Is(err, "SESSION_NOT_FOUND") {
		t.Fatalf("malformed session id must be SESSION_NOT_FOUND, got %v", err)
	}
	// Unknown target → not found.
	if err := svc.RevokeSession(ctx, userID, "00000000-0000-0000-0000-000000000000", idA, "user_revoked"); !apperrors.Is(err, "SESSION_NOT_FOUND") {
		t.Fatalf("unknown session must be SESSION_NOT_FOUND, got %v", err)
	}
	// A provenance-less row never validates (unconditional MFA provenance).
	if _, _, err := sessions.Validate(ctx, legacyRaw); err == nil {
		t.Fatal("a provenance-less session must never validate")
	}
}

func TestPreferredMFAChannel(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, true, "+919999900005", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// Without a preference: WhatsApp first (verified), email fallback.
	if _, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test"); err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	if delivery.last().Channel != "whatsapp" {
		t.Fatalf("default preference is the verified WhatsApp, got %s", delivery.last().Channel)
	}

	// Explicit email preference flips the order.
	if err := svc.SetPreferredMFAChannel(ctx, userID, "email"); err != nil {
		t.Fatalf("set preference: %v", err)
	}
	if _, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test"); err != nil {
		t.Fatalf("stage 1 (preferred): %v", err)
	}
	if delivery.last().Channel != "email" {
		t.Fatalf("the preference must be honored, got %s", delivery.last().Channel)
	}

	// An unverified channel can never be preferred.
	if err := svc.SetPreferredMFAChannel(ctx, userID, "whatsapp"); err != nil {
		t.Fatalf("whatsapp preference on verified phone: %v", err)
	}
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	if err := svc.SetPreferredMFAChannel(ctx, userID, "whatsapp"); !apperrors.Is(err, "OTP_CHANNEL_UNAVAILABLE") {
		t.Fatalf("preferring an unverified channel must fail, got %v", err)
	}
}

func TestDevCaptureProperties(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	// The dev capture records the SAME real generated code and expires with
	// the challenge; retrieval is by transaction id only.
	capture := NewDevOTPCapture()
	svc := NewService(pool, authorization.NewSessionService(pool.Pool),
		[]byte("test-otp-hmac-key-32-bytes-long!xy"), &recordingDelivery{}, capture, nil)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	code, channel := capture.Code(result.TransactionID)
	if code == "" || channel != "email" {
		t.Fatalf("the capture must hold the real delivered code, got %q/%q", code, channel)
	}
	// The captured code passes the NORMAL verification.
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("the captured code must verify normally: %v", err)
	}
	// A MODIFIED code fails.
	result2, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1 (2): %v", err)
	}
	code2, _ := capture.Code(result2.TransactionID)
	wrong := "000000"
	if wrong == code2 {
		wrong = "111111"
	}
	if _, _, err := svc.MFAVerify(ctx, result2.PreauthToken, wrong, "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("a modified code must fail, got %v", err)
	}
	// Arbitrary transaction ids see nothing.
	if c, _ := capture.Code("not-a-real-transaction"); c != "" {
		t.Fatal("arbitrary capture retrieval must be impossible")
	}
}

func TestProductionRouterOmitsDevCapture(t *testing.T) {
	pool := connectPool(t)
	// The dev OTP route must not be registered when devEnabled is false —
	// a request to it answers the router's 404, not a handler.
	delivery := &recordingDelivery{}
	svc := NewService(pool, authorization.NewSessionService(pool.Pool),
		[]byte("test-otp-hmac-key-32-bytes-long!xy"), delivery, nil, nil)
	handler := NewHandler(svc, CookieConfigFor(false, "lax"))
	router := httpapi.NewRouter()
	sessions := authorization.NewSessionService(pool.Pool)
	requireSession := func(next http.HandlerFunc) http.HandlerFunc {
		return authorization.RequireSession(sessions)(next)
	}
	optionalSession := func(next http.HandlerFunc) http.HandlerFunc {
		return authorization.OptionalSession(sessions)(next)
	}
	handler.RegisterRoutes(router, requireSession, optionalSession, nil, false)

	for _, path := range []string{"/api/auth/dev/otp", "/api/auth/v2/login", "/api/auth/password/reset", "/api/auth/activation/request"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, path, nil)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s must be unregistered (404), got %d", path, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/auth/dev/otp", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("the dev OTP endpoint must be unregistered (404) in production mode, got %d", rec.Code)
	}
}

func countSessions(t *testing.T, pool *database.Pool) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM public.app_sessions s JOIN public.users u ON u.id = s.user_id WHERE u.email = $1`,
		ownerEmail).Scan(&n); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	return n
}

func TestOnboardingUnknownIdentifierIsUniform(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// Unknown identifier → nil result (the handler sets a decoy cookie);
	// a READY account → nil too (they sign in normally).
	if r, err := svc.OnboardingStartByEmail(ctx, "ghost@nowhere.test", "9.9.9.9", "test"); err != nil || r != nil {
		t.Fatalf("unknown identifier must be uniform nil, got %v / %+v", err, r)
	}
	if r, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test"); err != nil || r != nil {
		t.Fatalf("a ready account must not open onboarding, got %v / %+v", err, r)
	}
	if delivery.count() != 0 {
		t.Fatal("no delivery may happen on uniform onboarding paths")
	}

	// An incomplete account opens onboarding by identifier (the contact
	// proof IS the identity — no password needed to START).
	setFixtureState(t, pool, false, false, "", "")
	started, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || started == nil {
		t.Fatalf("incomplete account must open onboarding, got %v / %+v", err, started)
	}
	if started.State != StateContactVerificationRequired {
		t.Fatalf("state expected contact_verification_required, got %s", started.State)
	}
	// The onboarding flow is resumable through the fresh preauth token.
	if _, err := svc.SendCurrentCode(ctx, started.PreauthToken, "email"); err != nil {
		t.Fatalf("onboarding send: %v", err)
	}
}

func TestOTPExpiry(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, false, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	// Force-expire the challenge row: the code must stop verifying.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenges SET expires_at = now() - interval '1 minute'
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("expire: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("an expired OTP must fail, got %v", err)
	}

	// Force-expire the transaction: the preauth cookie stops resolving.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_transactions SET expires_at = now() - interval '1 minute'
                 WHERE token_digest = $1`, preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("expire txn: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, "123456", "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("an expired preauth must fail closed, got %v", err)
	}
}

func TestDuplicatePhoneRejected(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	ctx := context.Background()
	userID := fixtureUserID(t, pool)

	// Configure a phone on the owner.
	setFixtureState(t, pool, true, true, "+919999900006", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	// The same phone on the STAFF fixture violates the unique index.
	if _, err := pool.Exec(ctx, `
                UPDATE public.users SET phone_number = $1 WHERE email = $2`,
		"+919999900006", staffEmail); err == nil {
		t.Fatal("a duplicate configured phone must be rejected by the database")
	} else if !strings.Contains(err.Error(), "duplicate key") {
		t.Fatalf("expected a unique violation, got %v", err)
	}
	_ = userID
}

// TestPurposeAwareDelivery: the OTP delivery rule is purpose-aware. A NEW-
// contact ownership proof (email change, phone change) is deliverable ONLY
// to the pending NEW contact being proven — a request for any other
// transport fails with the stable machine error OTP_CHANNEL_NOT_ALLOWED
// (the browser hides the button, but the backend owns the decision; a
// direct API request can never bypass it). Identity verification (login
// MFA) accepts any VERIFIED transport and the status reports both.
func TestPurposeAwareDelivery(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)

	// Verified email + verified phone: BOTH transports available for
	// identity verification; only the pending NEW contact for a change.
	setFixtureState(t, pool, true, true, "+919999900006", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, false, "", "") })

	recentMFA := time.Now()

	// Restore the canonical fixture email after the email-change proof
	// persists a replacement (setFixtureState anchors on it).
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET email = $2 WHERE id = $1`, userID, ownerEmail)
		setFixtureState(t, pool, false, false, "", "")
	})

	// ── Email change: ONLY email is allowed. ──────────────────────────
	emailStep, err := svc.StartEmailChange(ctx, userID, "replacement@fusionone.test", "9.9.9.9", "test", &recentMFA)
	if err != nil {
		t.Fatalf("email change start: %v", err)
	}
	// The OTP went to the NEW email (never the phone).
	if delivery.last().Channel != "email" || delivery.last().Destination != "replacement@fusionone.test" {
		t.Fatalf("email-change OTP must go to the NEW email, got %s/%s", delivery.last().Channel, delivery.last().Destination)
	}
	// Requesting WhatsApp for an email-change proof fails with the
	// stable machine error (never silently delivers to the phone). This
	// is a policy rejection — it happens BEFORE the cooldown/budget
	// checks, so no aging is needed.
	if _, err := svc.SendCurrentCode(ctx, emailStep.PreauthToken, "whatsapp"); !apperrors.Is(err, "OTP_CHANNEL_NOT_ALLOWED") {
		t.Fatalf("email-change send to whatsapp must fail with OTP_CHANNEL_NOT_ALLOWED, got %v", err)
	}
	// Age the delivery past the resend cooldown so the allowed-channel
	// resend succeeds.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '1 minute'
                 WHERE challenge_id IN (SELECT c.id FROM public.auth_challenges c
                                           JOIN public.auth_transactions t ON t.id = c.transaction_id
                                          WHERE t.token_digest = $1)`,
		preauthDigest(emailStep.PreauthToken)); err != nil {
		t.Fatalf("age email-change delivery: %v", err)
	}
	// Resend through the ALLOWED channel (email) succeeds and re-delivers
	// the SAME active code (no new challenge, no expiry reset).
	firstCode := delivery.last().Code
	status, err := svc.SendCurrentCode(ctx, emailStep.PreauthToken, "email")
	if err != nil {
		t.Fatalf("email-change resend through email: %v", err)
	}
	if delivery.last().Code != firstCode {
		t.Fatal("an email-change resend must re-deliver the SAME active code")
	}
	// The status reports ONLY the single allowed channel — no WhatsApp
	// offered (the browser renders no alternate-method button).
	if len(status.Channels) != 1 || status.Channels[0] != "email" {
		t.Fatalf("email-change status must offer only email, got %v", status.Channels)
	}

	// ── Phone change: ONLY WhatsApp is allowed. ────────────────────────
	phoneStep, err := svc.StartPhoneChange(ctx, userID, "+919999900004", "9.9.9.9", "test", &recentMFA)
	if err != nil {
		t.Fatalf("phone change start: %v", err)
	}
	if delivery.last().Channel != "whatsapp" || delivery.last().Destination != "+919999900004" {
		t.Fatalf("phone-change OTP must go to the NEW phone, got %s/%s", delivery.last().Channel, delivery.last().Destination)
	}
	// Requesting email for a phone-change proof fails with the stable
	// machine error (before any cooldown/budget check).
	if _, err := svc.SendCurrentCode(ctx, phoneStep.PreauthToken, "email"); !apperrors.Is(err, "OTP_CHANNEL_NOT_ALLOWED") {
		t.Fatalf("phone-change send to email must fail with OTP_CHANNEL_NOT_ALLOWED, got %v", err)
	}
	// Age the delivery past the resend cooldown.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '1 minute'
                 WHERE challenge_id IN (SELECT c.id FROM public.auth_challenges c
                                           JOIN public.auth_transactions t ON t.id = c.transaction_id
                                          WHERE t.token_digest = $1)`,
		preauthDigest(phoneStep.PreauthToken)); err != nil {
		t.Fatalf("age phone-change delivery: %v", err)
	}
	// Resend through the ALLOWED channel (whatsapp) succeeds.
	phoneFirstCode := delivery.last().Code
	phoneStatus, err := svc.SendCurrentCode(ctx, phoneStep.PreauthToken, "whatsapp")
	if err != nil {
		t.Fatalf("phone-change resend through whatsapp: %v", err)
	}
	if delivery.last().Code != phoneFirstCode {
		t.Fatal("a phone-change resend must re-deliver the SAME active code")
	}
	if len(phoneStatus.Channels) != 1 || phoneStatus.Channels[0] != "whatsapp" {
		t.Fatalf("phone-change status must offer only whatsapp, got %v", phoneStatus.Channels)
	}

	// ── Identity verification (login MFA): both verified transports. ───
	loginResult, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login stage 1: %v", err)
	}
	// The login-MFA status reports BOTH verified transports — the user
	// may click "Send code to email/WhatsApp" and re-deliver the SAME
	// active code (the multi-transport identity-verification behavior).
	if len(loginResult.Status.Channels) != 2 {
		t.Fatalf("login-MFA status must offer both verified transports, got %v", loginResult.Status.Channels)
	}
	// Switching transport re-delivers the SAME active code (regression
	// guard for the multi-transport identity-verification behavior).
	loginFirstCode := delivery.last().Code
	// Age the delivery past the resend cooldown.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '1 minute'
                 WHERE challenge_id IN (SELECT c.id FROM public.auth_challenges c
                                           JOIN public.auth_transactions t ON t.id = c.transaction_id
                                          WHERE t.token_digest = $1)`,
		preauthDigest(loginResult.PreauthToken)); err != nil {
		t.Fatalf("age delivery: %v", err)
	}
	if _, err := svc.SendCurrentCode(ctx, loginResult.PreauthToken, "whatsapp"); err != nil {
		t.Fatalf("login-MFA transport switch: %v", err)
	}
	if delivery.last().Code != loginFirstCode {
		t.Fatal("a login-MFA transport switch must re-deliver the SAME active code")
	}
	if delivery.last().Channel != "whatsapp" {
		t.Fatalf("the re-delivery must go through whatsapp, got %s", delivery.last().Channel)
	}
}
