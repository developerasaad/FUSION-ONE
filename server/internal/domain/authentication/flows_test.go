// Copyright (c) 2026 developerasaad
// All rights reserved.

// Authentication flow integration tests for the EMAIL-ONLY model (0073):
// the login-MFA state machine, OTP policy enforcement (per-challenge,
// per-transaction send budget, aggregate attempt budget, cooldowns from
// delivery timing), the onboarding caller-bound email-ownership proof, the
// OTP password reset, recent identity verification bound to the initiating
// session, email replacement, and the dev-capture properties. These run
// against the isolated TEST database using the REAL service stack
// (Argon2id, digests, HMAC challenges) — the delivery boundary is a
// recording fake so no provider is contacted; the same real codes the
// production flow generates are captured and replayed through the normal
// verification path (there is NO bypass anywhere).
package authentication

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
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

// recordedCode is one captured delivery (email-only: no channel concept).
type recordedCode struct {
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

func (d *recordingDelivery) Deliver(_ context.Context, destination, code, purposeLabel string, expiryMinutes int, deliveryID string) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.fail {
		return "", apperrors.New("OTP_DELIVERY_UNAVAILABLE", 503, apperrors.CategoryDependency, "delivery forced failure")
	}
	d.codes = append(d.codes, recordedCode{Destination: destination, Code: code, Purpose: purposeLabel,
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
// Phone is ORDINARY PROFILE TEXT (no verification state); emailVerified is
// the only verification lever there is.
func setFixtureState(t *testing.T, pool *database.Pool, emailVerified bool, phone string, password string) {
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
                       password_hash = $4::text,
                       password_algo = CASE WHEN $4::text IS NULL THEN NULL ELSE 'argon2id' END,
                       password_updated_at = CASE WHEN $4::text IS NULL THEN NULL ELSE now() END
                 WHERE email = $1`, ownerEmail, emailVerified, phoneVal, pw)
	if err != nil {
		t.Fatalf("set fixture state: %v", err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatal("fixture row not updated")
	}
	// Clean slate for auth rows + sessions (challenges/deliveries cascade).
	_, _ = pool.Exec(ctx, `DELETE FROM public.auth_transactions WHERE user_id IN (SELECT id FROM public.users WHERE email = $1)`, ownerEmail)
	_, _ = pool.Exec(ctx, `DELETE FROM public.app_sessions WHERE user_id IN (SELECT id FROM public.users WHERE email = $1)`, ownerEmail)
}

// ageUserDeliveries rewinds every delivery-attempt timestamp of the user's
// deliveries past BOTH cooldown scopes (transaction and cross-transaction
// user cadence) so consecutive sends in one test stay deterministic.
func ageUserDeliveries(t *testing.T, pool *database.Pool, emailAddr string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `
                UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minutes'
                 WHERE challenge_id IN (
                   SELECT c.id FROM public.auth_challenges c
                     JOIN public.auth_transactions tx ON tx.id = c.transaction_id
                     JOIN public.users u ON u.id = tx.user_id
                    WHERE u.email = $1)`, emailAddr); err != nil {
		t.Fatalf("age deliveries: %v", err)
	}
}

// wrongOTPCode picks a deterministic wrong six-digit code distinct from the
// supplied real one.
func wrongOTPCode(real string) string {
	for _, candidate := range []string{"000000", "111111", "222222", "333333"} {
		if candidate != real {
			return candidate
		}
	}
	return "999999"
}

// ── Login: email + password → mandatory email OTP ───────────────────────────

func TestLoginMFAStateMachine(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// A READY account: verified email + password.
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// ── Wrong password: NO challenge, NO delivery, uniform error. ─────────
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
	if result.Status == nil {
		t.Fatal("stage 1 must return the challenge status")
	}
	if result.PreauthToken == "" {
		t.Fatal("stage 1 must return the preauth token for the cookie")
	}
	if result.Status.DestinationMask == "" {
		t.Fatal("the status must carry the masked email destination")
	}
	if result.Status.ChallengeExpiresAt == nil || result.Status.TransactionExpiresAt.IsZero() {
		t.Fatal("the status must carry the challenge + transaction expiries")
	}
	if result.Status.ResendAvailableAt == nil {
		t.Fatal("a delivery just happened: the resend availability must be advertised")
	}
	if delivery.count() != 1 {
		t.Fatalf("stage 1 must deliver exactly one code, got %d", delivery.count())
	}
	if delivery.last().Destination != ownerEmail {
		t.Fatalf("the code must go to the account's exact verified email, got %s", delivery.last().Destination)
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatalf("a correct password alone must create NO session, got %d", sess)
	}

	// The preauth token cannot authenticate a business request: resolving it
	// as a session fails closed.
	if _, _, err := svc.sessions.Validate(ctx, result.PreauthToken); err == nil {
		t.Fatal("the preauth token must never validate as an app session")
	}

	// ── Wrong OTP: no session; the attempt burn COMMITS. ──────────────────
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, wrongOTPCode(delivery.last().Code), "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("wrong OTP must be OTP_INVALID, got %v", err)
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatal("a wrong OTP must create no session")
	}
	var attempts int
	if err := pool.QueryRow(ctx, `SELECT attempts FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&attempts); err != nil {
		t.Fatalf("read attempts: %v", err)
	}
	if attempts != 1 {
		t.Fatalf("a rejected verification must COMMIT the attempt burn, got %d attempts", attempts)
	}
	// An EMPTY submission burns nothing (rejected before any database work).
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, "", "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("an empty OTP must be OTP_INVALID, got %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT attempts FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&attempts); err != nil {
		t.Fatalf("re-read attempts: %v", err)
	}
	if attempts != 1 {
		t.Fatalf("an empty submission must burn nothing, got %d attempts", attempts)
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
		t.Fatalf("a completed transaction must fail closed, got %v", err)
	}
	if sess := countSessions(t, pool); sess != 1 {
		t.Fatal("no second session may be minted from a completed transaction")
	}

	// The DB stores only the keyed MAC + the exact destination binding —
	// never the raw code, never a channel choice.
	var macRows int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.auth_challenges WHERE otp_mac = $1`, delivery.last().Code).Scan(&macRows); err != nil {
		t.Fatalf("mac scan: %v", err)
	}
	if macRows != 0 {
		t.Fatal("the raw OTP must never be stored (only the keyed MAC)")
	}
	var boundDestination *string
	if err := pool.QueryRow(ctx, `SELECT destination FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&boundDestination); err != nil {
		t.Fatalf("destination scan: %v", err)
	}
	if boundDestination == nil || *boundDestination != ownerEmail {
		t.Fatalf("the challenge must be bound to the exact email, got %v", boundDestination)
	}
}

func TestLoginMFAConcurrentVerifySingleSession(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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

// TestCancelledTransactionRejected: a live transaction superseded by a
// fresh one of the same purpose is cancelled — its token fails closed.
func TestCancelledTransactionRejected(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	first, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	ageUserDeliveries(t, pool, ownerEmail)
	second, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("fresh stage 1: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, first.PreauthToken, wrongOTPCode(delivery.last().Code), "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("a cancelled transaction must fail closed, got %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, second.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("the surviving transaction must verify: %v", err)
	}
}

// ── OTP engine: budgets, cooldowns, same-code resend ────────────────────────

func TestOTPPolicyEnforcement(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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
		if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, wrongOTPCode(delivery.last().Code), "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
			t.Fatalf("attempt %d must be OTP_INVALID, got %v", i+1, err)
		}
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("exhausted challenge must reject even the correct code, got %v", err)
	}

	// A fresh transaction + code works again (the retry path — after the
	// cross-transaction user cooldown window).
	ageUserDeliveries(t, pool, ownerEmail)
	result2, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("fresh stage 1: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result2.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("fresh code verify: %v", err)
	}
}

// TestSameCodeResend: a resend while the challenge is still usable
// re-delivers the SAME code — no new code, no expiry extension, no attempt
// reset, exactly one active challenge.
func TestSameCodeResend(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	firstCode := delivery.last().Code
	var expiresBefore, createdBefore time.Time
	if err := pool.QueryRow(ctx, `SELECT expires_at, created_at FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&expiresBefore, &createdBefore); err != nil {
		t.Fatalf("read expiry: %v", err)
	}
	firstIntent := delivery.last().Intent

	ageUserDeliveries(t, pool, ownerEmail)
	status, err := svc.SendCurrentCode(ctx, result.PreauthToken, "email")
	if err != nil {
		t.Fatalf("resend: %v", err)
	}
	if status.DestinationMask == "" {
		t.Fatal("the resend status must carry the masked destination")
	}
	if delivery.last().Code != firstCode {
		t.Fatal("a resend while the challenge is usable must re-deliver the SAME code")
	}
	if delivery.last().Intent == firstIntent {
		t.Fatal("an intentional new delivery must use a NEW send intent")
	}
	var expiresAfter time.Time
	if err := pool.QueryRow(ctx, `SELECT expires_at FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)).Scan(&expiresAfter); err != nil {
		t.Fatalf("read expiry after: %v", err)
	}
	if !expiresAfter.Equal(expiresBefore) {
		t.Fatal("a resend must never extend the code expiry")
	}
	var active, attempts int
	if err := pool.QueryRow(ctx, `SELECT count(*), coalesce(sum(attempts), 0) FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)
                   AND consumed_at IS NULL AND superseded_at IS NULL`,
		preauthDigest(result.PreauthToken)).Scan(&active, &attempts); err != nil {
		t.Fatalf("count active: %v", err)
	}
	if active != 1 || attempts != 0 {
		t.Fatalf("resend must keep exactly ONE active challenge with attempts reset nowhere, got %d active / %d attempts", active, attempts)
	}
	// The SAME (still-active) code verifies.
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, firstCode, "9.9.9.9", "test"); err != nil {
		t.Fatalf("the re-delivered same code must verify: %v", err)
	}
}

// TestCrossTransactionUserCooldown: the delivery cadence is per USER —
// opening a brand-new transaction within the cooldown window of a previous
// delivery still answers OTP_RESEND_COOLDOWN (a restart is not a pace
// reset).
func TestCrossTransactionUserCooldown(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	if _, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test"); err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	// A FRESH login transaction right after the first delivery: the
	// cross-transaction user cooldown must refuse the new delivery.
	if _, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "OTP_RESEND_COOLDOWN") {
		t.Fatalf("a new transaction within the user cooldown must be refused, got %v", err)
	}
	if delivery.count() != 1 {
		t.Fatalf("the burst loser must not send another email, got %d deliveries", delivery.count())
	}
	// After the window the fresh transaction delivers again.
	ageUserDeliveries(t, pool, ownerEmail)
	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1 after the window: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("verify after the window: %v", err)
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
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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
	ageUserDeliveries(t, pool, ownerEmail)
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

// TestAggregateAttemptBudgetAtVerification: the TEN-attempt transaction
// budget is enforced AT VERIFICATION — a still-usable challenge (attempts
// below its own five) inside a transaction whose attempts sum has reached
// the aggregate budget answers OTP_ATTEMPT_LIMIT even for the CORRECT code.
func TestAggregateAttemptBudgetAtVerification(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}

	// Exhaust the first challenge (5 attempts burned) through real burns.
	for i := 0; i < 5; i++ {
		if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, wrongOTPCode(delivery.last().Code), "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
			t.Fatalf("attempt %d must burn, got %v", i+1, err)
		}
	}
	// Mint the second challenge (aggregate at delivery: 5 < 10 allowed).
	ageUserDeliveries(t, pool, ownerEmail)
	if _, err := svc.SendCurrentCode(ctx, result.PreauthToken, ""); err != nil {
		t.Fatalf("second code: %v", err)
	}
	// Burn four attempts on it: per-challenge usable, aggregate 9.
	for i := 0; i < 4; i++ {
		if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, wrongOTPCode(delivery.last().Code), "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
			t.Fatalf("second-challenge attempt %d must burn, got %v", i+1, err)
		}
	}
	// Push the aggregate to the 10 budget with one extra burned attempt on
	// the superseded row — the LIVE challenge keeps attempts < 5.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenges SET attempts = attempts + 1
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)
                   AND superseded_at IS NOT NULL`,
		preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("bump aggregate: %v", err)
	}
	var liveAttempts, total int
	if err := pool.QueryRow(ctx, `SELECT c.attempts, coalesce((SELECT sum(attempts) FROM public.auth_challenges WHERE transaction_id = c.transaction_id), 0)
                 FROM public.auth_challenges c
                 WHERE c.transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)
                   AND c.consumed_at IS NULL AND c.superseded_at IS NULL`,
		preauthDigest(result.PreauthToken)).Scan(&liveAttempts, &total); err != nil {
		t.Fatalf("read live attempts: %v", err)
	}
	if liveAttempts >= svc.otp.MaxAttempts || total < svc.otp.MaxAttemptsPerTxn {
		t.Fatalf("fixture must hold a per-challenge-usable challenge inside an exhausted aggregate, got live=%d total=%d", liveAttempts, total)
	}
	// Even the CORRECT code is refused by the aggregate budget.
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "OTP_ATTEMPT_LIMIT") {
		t.Fatalf("the aggregate attempt budget must be enforced at verification, got %v", err)
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatal("no session may be minted from an exhausted transaction budget")
	}
}

// TestChallengeExpiryCappedByTransaction: a newly minted challenge never
// outlives its transaction — the challenge expiry is capped by the
// transaction's remaining lifetime.
func TestChallengeExpiryCappedByTransaction(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	// Shrink the transaction to two minutes of remaining lifetime, kill the
	// live challenge, and age the cooldown: the regenerated challenge must
	// be capped by the transaction, not the five-minute code lifetime.
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_transactions SET expires_at = now() + interval '2 minutes'
                 WHERE token_digest = $1`, preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("shrink txn: %v", err)
	}
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_challenges SET expires_at = now() - interval '1 minute'
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(result.PreauthToken)); err != nil {
		t.Fatalf("expire challenge: %v", err)
	}
	ageUserDeliveries(t, pool, ownerEmail)
	status, err := svc.SendCurrentCode(ctx, result.PreauthToken, "")
	if err != nil {
		t.Fatalf("capped regeneration: %v", err)
	}
	var txnExpiry, chExpiry time.Time
	if err := pool.QueryRow(ctx, `SELECT t.expires_at, c.expires_at
                 FROM public.auth_transactions t
                 JOIN public.auth_challenges c ON c.transaction_id = t.id
                  WHERE t.token_digest = $1 AND c.consumed_at IS NULL AND c.superseded_at IS NULL`,
		preauthDigest(result.PreauthToken)).Scan(&txnExpiry, &chExpiry); err != nil {
		t.Fatalf("read expiries: %v", err)
	}
	if chExpiry.After(txnExpiry) {
		t.Fatalf("the challenge expiry must be capped by the transaction (challenge %v > txn %v)", chExpiry, txnExpiry)
	}
	if remaining := time.Until(chExpiry); remaining > 3*time.Minute {
		t.Fatalf("the capped challenge must carry ~2 minutes, got %v", remaining)
	}
	if status.ChallengeExpiresAt == nil || !status.ChallengeExpiresAt.Equal(chExpiry) {
		t.Fatalf("the advertised expiry must be the actual capped one, got %v", status.ChallengeExpiresAt)
	}
}

func TestOTPExpiry(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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

// TestSendCurrentCodeChannelPolicy: email is the ONLY transport. A request
// that selects any other transport is rejected explicitly with
// OTP_CHANNEL_NOT_ALLOWED — never silently reinterpreted as an email
// request (the rejection precedes any cooldown/budget check).
func TestSendCurrentCodeChannelPolicy(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	if _, err := svc.SendCurrentCode(ctx, result.PreauthToken, "whatsapp"); !apperrors.Is(err, "OTP_CHANNEL_NOT_ALLOWED") {
		t.Fatalf("an obsolete transport selection must fail with OTP_CHANNEL_NOT_ALLOWED, got %v", err)
	}
	_, sess, err := sessions.Create(ctx, userID, "1.1.1.1", "policy-test", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	if _, err := svc.StartRecentVerification(ctx, userID, sess.ID, "whatsapp", "9.9.9.9", "test"); !apperrors.Is(err, "OTP_CHANNEL_NOT_ALLOWED") {
		t.Fatalf("identity verification on an obsolete transport must fail with OTP_CHANNEL_NOT_ALLOWED, got %v", err)
	}
	// The allowed selections ("" and "email") re-deliver the same code.
	ageUserDeliveries(t, pool, ownerEmail)
	if _, err := svc.SendCurrentCode(ctx, result.PreauthToken, "email"); err != nil {
		t.Fatalf("email resend: %v", err)
	}
	if delivery.last().Code != delivery.last().Code || delivery.count() != 2 {
		t.Fatalf("email resend must succeed, got %d deliveries", delivery.count())
	}
}

// TestPhoneIsNeverALoginIdentity: a phone number — however configured — is
// NEVER an account/login identity (it is ordinary profile text). Supplying
// one as the login identifier is rejected as malformed input (uniform, no
// disclosure).
func TestPhoneIsNeverALoginIdentity(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// Email verified, phone configured as ordinary profile text, password.
	setFixtureState(t, pool, true, "+919999900001", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	if _, err := svc.LoginMFA(ctx, "+919999900001", "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("a phone number must never act as a login identifier, got %v", err)
	}
	if delivery.count() != 0 {
		t.Fatal("a phone-identifier login must never trigger a delivery")
	}

	// The verified EMAIL identity works; the code goes to the exact email.
	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("verified email identifier must work: %v", err)
	}
	if delivery.last().Destination != ownerEmail {
		t.Fatalf("the only transport is the account email, got %s", delivery.last().Destination)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("email-delivered code must verify: %v", err)
	}
}

// ── Onboarding: the caller-bound email-ownership proof ──────────────────────

func TestOnboardingGating(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// ── No email verified: password creation is forbidden. ──────────────
	setFixtureState(t, pool, false, "", "")
	started, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || started == nil {
		t.Fatalf("onboarding start for an unverified account: %v / %+v", err, started)
	}
	if started.State != StateEmailVerificationRequired || started.NextStep != "verify_email" {
		t.Fatalf("the incomplete account must report verify_email, got %s / %s", started.State, started.NextStep)
	}
	if _, err := svc.OnboardingSetPassword(ctx, started.PreauthToken, "NewPassword#1"); !apperrors.Is(err, "EMAIL_VERIFICATION_REQUIRED") {
		t.Fatalf("password before the email-ownership proof must be rejected, got %v", err)
	}

	// ── Verify the email through the OTP; the proof is recorded ON THE SAME
	//    transaction (interrupted onboarding resumes on it).
	if _, err := svc.SendCurrentCode(ctx, started.PreauthToken, "email"); err != nil {
		t.Fatalf("onboarding send: %v", err)
	}
	if delivery.last().Destination != ownerEmail {
		t.Fatalf("the onboarding code goes to the configured email, got %s", delivery.last().Destination)
	}
	verified, err := svc.OnboardingVerify(ctx, started.PreauthToken, delivery.last().Code)
	if err != nil {
		t.Fatalf("onboarding verify: %v", err)
	}
	if verified.PreauthToken != started.PreauthToken {
		t.Fatal("verification must continue the SAME transaction (no relaunch)")
	}
	if verified.Status.NextStep != "create_password" {
		t.Fatalf("after email verification the next step is the password, got %s", verified.Status.NextStep)
	}
	var verifiedDest *string
	var verifiedAt, completedAt sql.NullTime
	if err := pool.QueryRow(ctx, `SELECT verified_destination, verified_at, completed_at
                FROM public.auth_transactions WHERE token_digest = $1`,
		preauthDigest(started.PreauthToken)).Scan(&verifiedDest, &verifiedAt, &completedAt); err != nil {
		t.Fatalf("read proof: %v", err)
	}
	if verifiedDest == nil || *verifiedDest != ownerEmail || !verifiedAt.Valid || completedAt.Valid {
		t.Fatalf("the proof must be recorded on the still-open transaction, got %v / %v / completed=%v", verifiedDest, verifiedAt.Valid, completedAt.Valid)
	}
	pw, err := svc.OnboardingSetPassword(ctx, verified.PreauthToken, "NewPassword#1")
	if err != nil {
		t.Fatalf("password after verification: %v", err)
	}
	if pw.Status.NextStep != "complete" {
		t.Fatalf("email-first onboarding completes after the password, got %s", pw.Status.NextStep)
	}

	// READY now: a normal MFA login issues a session.
	ageUserDeliveries(t, pool, ownerEmail)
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

// TestOnboardingPasswordRequiresCallerBoundProof: first-password creation
// is authorized ONLY by the proof carried INSIDE the transaction:
//   - a fresh relaunch transaction carries no proof → rejected;
//   - a PREVIOUSLY verified account email never authorizes a fresh
//     transaction;
//   - a recorded proof dies with its expired transaction.
func TestOnboardingPasswordRequiresCallerBoundProof(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)

	// ── A fresh relaunch transaction (status-only) carries NO proof. ─────
	setFixtureState(t, pool, false, "", "")
	relaunched, err := svc.OnboardingRelaunch(ctx, userID)
	if err != nil {
		t.Fatalf("relaunch: %v", err)
	}
	if _, err := svc.OnboardingSetPassword(ctx, relaunched.PreauthToken, "NewPassword#1"); !apperrors.Is(err, "EMAIL_VERIFICATION_REQUIRED") {
		t.Fatalf("a fresh relaunch transaction must not authorize the password, got %v", err)
	}

	// ── A previously verified account email never authorizes a FRESH
	//    transaction (the proof is transaction-scoped, never inherited).
	setFixtureState(t, pool, true, "", "") // verified email, NO password
	started, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || started == nil {
		t.Fatalf("onboarding start (password_setup_required): %v / %+v", err, started)
	}
	if started.State != StatePasswordSetupRequired {
		t.Fatalf("a verified password-less account is password_setup_required, got %s", started.State)
	}
	if _, err := svc.OnboardingSetPassword(ctx, started.PreauthToken, "NewPassword#1"); !apperrors.Is(err, "EMAIL_VERIFICATION_REQUIRED") {
		t.Fatalf("the account-level verified email must NOT authorize the password step, got %v", err)
	}

	// ── A recorded proof bounded by its transaction: force-expire the
	//    carrying transaction → re-verification is required.
	setFixtureState(t, pool, false, "", "")
	fresh, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("onboarding start (expired-proof case): %v", err)
	}
	if _, err := svc.SendCurrentCode(ctx, fresh.PreauthToken, "email"); err != nil {
		t.Fatalf("send: %v", err)
	}
	if _, err := svc.OnboardingVerify(ctx, fresh.PreauthToken, delivery.last().Code); err != nil {
		t.Fatalf("verify: %v", err)
	}
	if _, err := pool.Exec(ctx, `
                UPDATE public.auth_transactions SET expires_at = now() - interval '1 minute'
                 WHERE token_digest = $1`, preauthDigest(fresh.PreauthToken)); err != nil {
		t.Fatalf("expire: %v", err)
	}
	if _, err := svc.OnboardingSetPassword(ctx, fresh.PreauthToken, "NewPassword#1"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("an expired proof must require re-verification, got %v", err)
	}
}

// TestOnboardingSetPasswordConcurrentSingleWinner: two concurrent
// first-password creations against one proof — exactly ONE succeeds; the
// password is created once and the transaction completes once.
func TestOnboardingSetPasswordConcurrentSingleWinner(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, false, "", "")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	started, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("onboarding start: %v", err)
	}
	if _, err := svc.SendCurrentCode(ctx, started.PreauthToken, "email"); err != nil {
		t.Fatalf("send: %v", err)
	}
	if _, err := svc.OnboardingVerify(ctx, started.PreauthToken, delivery.last().Code); err != nil {
		t.Fatalf("verify: %v", err)
	}

	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := svc.OnboardingSetPassword(ctx, started.PreauthToken, "ConcurrentPassword#1")
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	successes := 0
	for err := range errs {
		if err == nil {
			successes++
			continue
		}
		if !apperrors.Is(err, "PASSWORD_ALREADY_SET") && !apperrors.Is(err, "PREAUTH_INVALID") {
			t.Fatalf("the losing concurrent creation must fail with PASSWORD_ALREADY_SET or PREAUTH_INVALID, got %v", err)
		}
	}
	if successes != 1 {
		t.Fatalf("exactly ONE concurrent first-password creation must succeed, got %d", successes)
	}
	var hasPassword bool
	if err := pool.QueryRow(ctx,
		`SELECT password_hash IS NOT NULL FROM public.users WHERE email = $1`, ownerEmail).Scan(&hasPassword); err != nil {
		t.Fatalf("read password: %v", err)
	}
	if !hasPassword {
		t.Fatal("the winning creation must have created the password")
	}
	var completed bool
	if err := pool.QueryRow(ctx, `SELECT completed_at IS NOT NULL FROM public.auth_transactions WHERE token_digest = $1`,
		preauthDigest(started.PreauthToken)).Scan(&completed); err != nil {
		t.Fatalf("read txn: %v", err)
	}
	if !completed {
		t.Fatal("the transaction must be completed exactly with the password creation")
	}
}

// TestLegacyIncompleteAccountCompletesSetup: a legacy account that already
// carries a password but an UNVERIFIED email completes the remaining email
// verification through onboarding (its existing password survives; the next
// step is completion, not another password).
func TestLegacyIncompleteAccountCompletesSetup(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, false, "", "LegacyPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	started, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || started == nil {
		t.Fatalf("legacy incomplete account must open onboarding: %v / %+v", err, started)
	}
	if started.State != StateEmailVerificationRequired {
		t.Fatalf("the legacy account must report email verification first, got %s", started.State)
	}
	if _, err := svc.SendCurrentCode(ctx, started.PreauthToken, "email"); err != nil {
		t.Fatalf("send: %v", err)
	}
	verified, err := svc.OnboardingVerify(ctx, started.PreauthToken, delivery.last().Code)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if verified.Status.NextStep != "complete" {
		t.Fatalf("an existing password means completion, not create_password, got %s", verified.Status.NextStep)
	}
	// The legacy password is untouched and now signs in through MFA.
	ageUserDeliveries(t, pool, ownerEmail)
	result, err := svc.LoginMFA(ctx, ownerEmail, "LegacyPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login with the legacy password: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("verify with the legacy password: %v", err)
	}
}

func TestOnboardingUnknownIdentifierIsUniform(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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

	// An incomplete account opens onboarding by identifier (the email
	// proof IS the identity — no password needed to START).
	setFixtureState(t, pool, false, "", "")
	started, err := svc.OnboardingStartByEmail(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || started == nil {
		t.Fatalf("incomplete account must open onboarding, got %v / %+v", err, started)
	}
	if started.State != StateEmailVerificationRequired {
		t.Fatalf("state expected email_verification_required, got %s", started.State)
	}
	// The onboarding flow is resumable through the fresh preauth token.
	if _, err := svc.SendCurrentCode(ctx, started.PreauthToken, "email"); err != nil {
		t.Fatalf("onboarding send: %v", err)
	}
}

func TestMandatoryEmailBlocksSession(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// Password set + a configured phone, but the mandatory email UNVERIFIED:
	// onboarding-only — no application session, no OTP.
	setFixtureState(t, pool, false, "+919999900003", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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
	ageUserDeliveries(t, pool, ownerEmail)
	login, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login after email verification: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, login.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("verify after email verification: %v", err)
	}
	if sess := countSessions(t, pool); sess != 1 {
		t.Fatalf("the readied account must hold exactly one session, got %d", sess)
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

	// Blocked: the explicit terminal ACCOUNT_BLOCKED (the login page
	// routes to /blocked) — never a challenge, never a delivery, never a
	// session.
	if _, err := pool.Exec(ctx, `UPDATE public.users SET status = 'blocked' WHERE id = $1`, staffID); err != nil {
		t.Fatalf("block: %v", err)
	}
	if _, err := svc.LoginMFA(ctx, staffEmail, "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "ACCOUNT_BLOCKED") {
		t.Fatalf("blocked account with correct password must answer ACCOUNT_BLOCKED, got %v", err)
	}
	if delivery.count() != 0 {
		t.Fatal("a blocked account must receive no delivery")
	}
	if _, err := pool.Exec(ctx, `UPDATE public.users SET status = 'active' WHERE id = $1`, staffID); err != nil {
		t.Fatalf("unblock: %v", err)
	}

	// No role: APP_ACCESS_REQUIRED — the explicit no-access response, never
	// an onboarding detour, never misreported as awaiting email verification.
	if _, err := pool.Exec(ctx, `UPDATE public.users SET user_type = NULL WHERE id = $1`, staffID); err != nil {
		t.Fatalf("clear role: %v", err)
	}
	if _, err := svc.LoginMFA(ctx, staffEmail, "V2TestPass#2026", "9.9.9.9", "test"); !apperrors.Is(err, "APP_ACCESS_REQUIRED") {
		t.Fatalf("a role-less account must answer APP_ACCESS_REQUIRED, got %v", err)
	}
	if delivery.count() != 0 {
		t.Fatal("a role-less account must receive no delivery")
	}
	// Onboarding never opens for blocked/role-less accounts (uniform nil).
	if r, err := svc.OnboardingStartByEmail(ctx, staffEmail, "9.9.9.9", "test"); err != nil || r != nil {
		t.Fatalf("a role-less account must not open onboarding, got %v / %+v", err, r)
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

// ── Password recovery via OTP (no links) ─────────────────────────────────────

func TestPasswordResetViaOTP(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "OldPassword#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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
	code := delivery.last().Code

	// ── A policy-INVALID password proposal never consumes the recovery
	//    proof: the code stays usable and the attempt accounting untouched.
	if err := svc.ResetPasswordWithOTP(ctx, raw, code, "short"); !apperrors.Is(err, "PASSWORD_TOO_SHORT") {
		t.Fatalf("an invalid password proposal must fail on policy, got %v", err)
	}
	var attempts int
	if err := pool.QueryRow(ctx, `SELECT attempts FROM public.auth_challenges
                 WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(raw)).Scan(&attempts); err != nil {
		t.Fatalf("read attempts: %v", err)
	}
	if attempts != 0 {
		t.Fatalf("an invalid password proposal must not touch the challenge, got %d attempts", attempts)
	}

	// ── Wrong code rejected (burning one attempt); the correct code then
	//    resets + revokes everything atomically.
	if err := svc.ResetPasswordWithOTP(ctx, raw, wrongOTPCode(code), "NewPassword#2027"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("wrong reset code must be OTP_INVALID, got %v", err)
	}
	if err := svc.ResetPasswordWithOTP(ctx, raw, code, "NewPassword#2027"); err != nil {
		t.Fatalf("reset: %v", err)
	}
	if _, _, err := sessions.Validate(ctx, s1); err == nil {
		t.Fatal("the reset must revoke ALL existing sessions")
	}
	if _, _, err := sessions.Validate(ctx, s2); err == nil {
		t.Fatal("the reset must revoke ALL existing sessions")
	}
	// The consumed proof is single-use: the same token can never reset again.
	if err := svc.ResetPasswordWithOTP(ctx, raw, code, "AnotherPassword#9"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("a completed reset transaction must fail closed, got %v", err)
	}
	// The new password works; the old one does not.
	if _, err := svc.LoginMFA(ctx, ownerEmail, "OldPassword#2026", "9.9.9.9", "test"); !apperrors.Is(err, "INVALID_CREDENTIALS") {
		t.Fatalf("old password must fail after the reset, got %v", err)
	}
	ageUserDeliveries(t, pool, ownerEmail)
	if _, err := svc.LoginMFA(ctx, ownerEmail, "NewPassword#2027", "9.9.9.9", "test"); err != nil {
		t.Fatalf("new password must work: %v", err)
	}
}

// TestForgotPasswordRequiresVerifiedEmail: ONLY the verified email of a
// resolved eligible account authorizes recovery — an unverified (or
// unknown) identifier opens NO transaction and triggers NO delivery, with
// the same uniform response.
func TestForgotPasswordRequiresVerifiedEmail(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// Unverified email (password + role present): no transaction, uniform.
	setFixtureState(t, pool, false, "", "OldPassword#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })
	if raw, err := svc.ForgotPasswordStart(ctx, ownerEmail, "9.9.9.9", "test"); err != nil || raw != "" {
		t.Fatalf("an unverified email must open NO recovery transaction (uniform), got %q / %v", raw, err)
	}
	if raw, err := svc.ForgotPasswordStart(ctx, "ghost@nowhere.test", "9.9.9.9", "test"); err != nil || raw != "" {
		t.Fatalf("an unknown identifier must be uniform, got %q / %v", raw, err)
	}
	if delivery.count() != 0 {
		t.Fatal("no delivery may happen for ineligible recovery identifiers")
	}
	// A decoy (empty) token can never reset anything.
	if err := svc.ResetPasswordWithOTP(ctx, "", "123456", "NewPassword#2026"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("a decoy token must fail closed, got %v", err)
	}

	// The verified email opens the recovery transaction and the code flows
	// to exactly that address.
	setFixtureState(t, pool, true, "", "OldPassword#2026")
	raw, err := svc.ForgotPasswordStart(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || raw == "" {
		t.Fatalf("verified email must open recovery, got %q / %v", raw, err)
	}
	if delivery.count() != 1 || delivery.last().Destination != ownerEmail {
		t.Fatalf("the recovery code must go to the verified email, got %+v", delivery.last())
	}
}

// TestPasswordResetInvalidatesOutstandingProofs: completing a reset
// cancels every OTHER live authentication transaction of the user — the
// superseded login proof AND the superseded recovery proof (a newer reset
// start supersedes the older one's token).
func TestPasswordResetInvalidatesOutstandingProofs(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "OldPassword#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// An outstanding LOGIN proof (stage 1 completed, OTP pending).
	login, err := svc.LoginMFA(ctx, ownerEmail, "OldPassword#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login stage 1: %v", err)
	}
	// An older recovery token superseded by a newer start.
	ageUserDeliveries(t, pool, ownerEmail)
	staleReset, err := svc.ForgotPasswordStart(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || staleReset == "" {
		t.Fatalf("stale reset start: %q / %v", staleReset, err)
	}
	ageUserDeliveries(t, pool, ownerEmail)
	freshReset, err := svc.ForgotPasswordStart(ctx, ownerEmail, "9.9.9.9", "test")
	if err != nil || freshReset == "" {
		t.Fatalf("fresh reset start: %q / %v", freshReset, err)
	}
	// The superseded recovery token is dead.
	if err := svc.ResetPasswordWithOTP(ctx, staleReset, delivery.last().Code, "NewPassword#2027"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("the superseded recovery token must fail closed, got %v", err)
	}
	// Completing the fresh reset invalidates the outstanding login proof.
	if err := svc.ResetPasswordWithOTP(ctx, freshReset, delivery.last().Code, "NewPassword#2027"); err != nil {
		t.Fatalf("reset: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, login.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("the superseded login proof must be invalidated by the reset, got %v", err)
	}
	var reason string
	if err := pool.QueryRow(ctx, `
                SELECT coalesce(completion_reason, '') FROM public.auth_transactions
                 WHERE token_digest = $1`, preauthDigest(login.PreauthToken)).Scan(&reason); err != nil {
		t.Fatalf("read login txn: %v", err)
	}
	if reason != "password_superseded" {
		t.Fatalf("the login transaction must be cancelled as superseded, got %q", reason)
	}
	// The new password now works.
	ageUserDeliveries(t, pool, ownerEmail)
	if _, err := svc.LoginMFA(ctx, ownerEmail, "NewPassword#2027", "9.9.9.9", "test"); err != nil {
		t.Fatalf("new password must work: %v", err)
	}
}

// TestPasswordChangeInvalidatesLoginProof: a password CHANGE after login
// stage 1 invalidates the superseded login authorization two ways: the
// transaction is cancelled by the change, and the credential freshness
// check (password updated after the proof was recorded) fails closed even
// on a still-live transaction.
func TestPasswordChangeInvalidatesLoginProof(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// (a) The change cancels the outstanding login transaction.
	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	fresh := time.Now()
	// A syntactically valid (nonexistent) session id: the change revokes
	// every OTHER session — none exists for it to touch.
	if err := svc.ChangePassword(ctx, userID, "V2TestPass#2026", "BrandNew#2028", "00000000-0000-0000-0000-000000000000", &fresh); err != nil {
		t.Fatalf("password change: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("a superseded login proof must fail closed, got %v", err)
	}

	// (b) The freshness check alone: the transaction stays live, but a
	//     password updated AFTER the proof was recorded fails verification.
	ageUserDeliveries(t, pool, ownerEmail)
	result2, err := svc.LoginMFA(ctx, ownerEmail, "BrandNew#2028", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1 (freshness case): %v", err)
	}
	if _, err := pool.Exec(ctx, `
                UPDATE public.users SET password_updated_at = now() + interval '5 minutes'
                 WHERE id = $1`, userID); err != nil {
		t.Fatalf("bump password_updated_at: %v", err)
	}
	if _, _, err := svc.MFAVerify(ctx, result2.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("a login proof superseded by a newer credential must fail closed, got %v", err)
	}
}

// TestEmailChangeInvalidatesOldDestinationProofs: an OTP proof is bound to
// the EXACT email destination of its challenge — once the account's email
// is another one, the old-destination proof fails closed (the binding
// mismatch is indistinguishable from any other invalid proof).
func TestEmailChangeInvalidatesOldDestinationProofs(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	// The account's email becomes a NEW address (the completed replacement);
	// the outstanding login challenge is still bound to the old one.
	if _, err := pool.Exec(ctx, `UPDATE public.users SET email = 'moved@fusionone.test' WHERE id = $1`, userID); err != nil {
		t.Fatalf("move email: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET email = $2 WHERE id = $1`, userID, ownerEmail)
	})
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("an old-destination proof must fail closed after the email changed, got %v", err)
	}
	if sess := countSessions(t, pool); sess != 0 {
		t.Fatal("no session may be minted from an old-destination proof")
	}
}

// ── Recent verification (the reusable step-up dialog) ────────────────────────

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
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// A STALE proof (outside the 15-minute window) is rejected.
	stale := time.Now().Add(-30 * time.Minute)
	if _, err := svc.StartEmailChange(ctx, userID, "session-x", "x@fusionone.test", "9.9.9.9", "test", &stale); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("a stale proof must require identity verification, got %v", err)
	}
	// No proof at all: fail closed.
	if _, err := svc.StartEmailChange(ctx, userID, "session-x", "x@fusionone.test", "9.9.9.9", "test", nil); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("a session without a proof timestamp must require identity verification, got %v", err)
	}
	if err := svc.ChangePassword(ctx, userID, "V2TestPass#2026", "BrandNew#2028", "session-x", nil); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("password change must require identity verification, got %v", err)
	}

	// Create a real session; stale its proof, then read it back through the
	// middleware path (the trusted timestamp).
	rawSess, sessA, err := sessions.Create(ctx, userID, "1.1.1.1", "gate-test", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	staleProof := time.Now().Add(-30 * time.Minute)
	if _, err := pool.Exec(ctx, `UPDATE public.app_sessions SET recent_verification_at = $2 WHERE id = $1`, sessA.ID, staleProof); err != nil {
		t.Fatalf("stale the proof: %v", err)
	}
	_, _, prov, err := sessions.ValidateWithProvenance(ctx, rawSess)
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if prov.RecentVerificationAt == nil {
		t.Fatal("the provenance must carry the recent-verification timestamp")
	}
	if _, err := svc.StartEmailChange(ctx, userID, sessA.ID, "x@fusionone.test", "9.9.9.9", "test", prov.RecentVerificationAt); !apperrors.Is(err, "RECENT_VERIFICATION_REQUIRED") {
		t.Fatalf("the stale session proof must still gate, got %v", err)
	}

	// The identity-verification flow refreshes the CURRENT session.
	step, err := svc.StartRecentVerification(ctx, userID, sessA.ID, "", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("identity verification start: %v", err)
	}
	if step.PreauthToken == "" {
		t.Fatal("the step-up preauth token must reach the cookie")
	}
	if delivery.last().Destination != ownerEmail {
		t.Fatalf("identity verification delivers to the verified email, got %s", delivery.last().Destination)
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
	ageUserDeliveries(t, pool, ownerEmail)
	if _, err := svc.StartEmailChange(ctx, userID, sessA.ID, "x@fusionone.test", "9.9.9.9", "test", prov2.RecentVerificationAt); err != nil {
		t.Fatalf("a refreshed session must pass the gate: %v", err)
	}
	// A wrong identity-verification code is rejected and burns attempts.
	ageUserDeliveries(t, pool, ownerEmail)
	step2, err := svc.StartRecentVerification(ctx, userID, sessA.ID, "", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("identity verification start 2: %v", err)
	}
	if err := svc.CompleteRecentVerification(ctx, step2.PreauthToken, wrongOTPCode(delivery.last().Code), sessA.ID); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("wrong identity-verification code must be OTP_INVALID, got %v", err)
	}
}

// TestRecentVerificationBoundToInitiatingSession: the step-up proof is
// bound to the initiating session — ANOTHER session of the same user can
// never complete it, and the proof lands on exactly the initiating one.
func TestRecentVerificationBoundToInitiatingSession(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	rawA, sessA, err := sessions.Create(ctx, userID, "1.1.1.1", "a", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session a: %v", err)
	}
	rawB, sessB, err := sessions.Create(ctx, userID, "1.1.1.1", "b", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session b: %v", err)
	}

	step, err := svc.StartRecentVerification(ctx, userID, sessA.ID, "", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	// The transaction is bound to the initiating session.
	var initiating *string
	if err := pool.QueryRow(ctx, `SELECT initiating_session_id FROM public.auth_transactions WHERE token_digest = $1`,
		preauthDigest(step.PreauthToken)).Scan(&initiating); err != nil {
		t.Fatalf("read binding: %v", err)
	}
	if initiating == nil || *initiating != sessA.ID {
		t.Fatalf("the step-up transaction must be bound to the initiating session, got %v", initiating)
	}
	// Session B of the SAME user cannot complete the proof.
	if err := svc.CompleteRecentVerification(ctx, step.PreauthToken, delivery.last().Code, sessB.ID); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("another session must not complete the initiating session's proof, got %v", err)
	}
	// The initiating session completes it.
	if err := svc.CompleteRecentVerification(ctx, step.PreauthToken, delivery.last().Code, sessA.ID); err != nil {
		t.Fatalf("the initiating session must complete the proof: %v", err)
	}
	// The proof landed on exactly the initiating session: A refreshed, B untouched.
	var proofA, proofB time.Time
	if err := pool.QueryRow(ctx, `SELECT recent_verification_at FROM public.app_sessions WHERE id = $1`, sessA.ID).Scan(&proofA); err != nil {
		t.Fatalf("read proof a: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT recent_verification_at FROM public.app_sessions WHERE id = $1`, sessB.ID).Scan(&proofB); err != nil {
		t.Fatalf("read proof b: %v", err)
	}
	if !proofA.After(proofB) {
		t.Fatalf("the initiating session's proof must be the refreshed one (A %v vs B %v)", proofA, proofB)
	}
	if _, _, err := sessions.Validate(ctx, rawA); err != nil {
		t.Fatalf("session a must stay valid: %v", err)
	}
	if _, _, err := sessions.Validate(ctx, rawB); err != nil {
		t.Fatalf("session b must stay valid: %v", err)
	}
}

// TestRecentVerificationExpiredOrRevokedSessionRejected: completing the
// step-up requires the initiating session to still be live for the user —
// a revoked or expired initiating session is rejected fail-closed.
func TestRecentVerificationExpiredOrRevokedSessionRejected(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// Revoked initiating session.
	_, sessA, err := sessions.Create(ctx, userID, "1.1.1.1", "a", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session a: %v", err)
	}
	step, err := svc.StartRecentVerification(ctx, userID, sessA.ID, "", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("start (revoked case): %v", err)
	}
	if err := sessions.Revoke(ctx, sessA.ID, "test_revoked"); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if err := svc.CompleteRecentVerification(ctx, step.PreauthToken, delivery.last().Code, sessA.ID); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("a revoked initiating session must be rejected, got %v", err)
	}

	// Expired initiating session: the row's expiry must stay after its
	// creation (the DB shape contract), so the session is given one second
	// of life and the test simply lets it lapse.
	ageUserDeliveries(t, pool, ownerEmail)
	_, sessB, err := sessions.Create(ctx, userID, "1.1.1.1", "b", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session b: %v", err)
	}
	step2, err := svc.StartRecentVerification(ctx, userID, sessB.ID, "", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("start (expired case): %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE public.app_sessions SET expires_at = created_at + interval '1 second' WHERE id = $1`, sessB.ID); err != nil {
		t.Fatalf("expire session: %v", err)
	}
	time.Sleep(1500 * time.Millisecond) // let the one-second session lapse
	if err := svc.CompleteRecentVerification(ctx, step2.PreauthToken, delivery.last().Code, sessB.ID); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("an expired initiating session must be rejected, got %v", err)
	}
}

// ── Email replacement ────────────────────────────────────────────────────────

// TestEmailChangeKeepsOldEmailUntilProof: the pending replacement is
// delivered the code; the account's trusted email stays untouched until
// the proof lands.
func TestEmailChangeKeepsOldEmailUntilProof(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// Restore the canonical fixture email after a completed replacement
	// (setFixtureState anchors on it).
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET email = $2 WHERE id = $1`, userID, ownerEmail)
		setFixtureState(t, pool, false, "", "")
	})

	_, sess, err := sessions.Create(ctx, userID, "1.1.1.1", "change-test", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	fresh := time.Now()
	step, err := svc.StartEmailChange(ctx, userID, sess.ID, "replacement@fusionone.test", "9.9.9.9", "test", &fresh)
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
	// The OTP went to the exact NEW address (pending destination binding).
	if delivery.last().Destination != "replacement@fusionone.test" {
		t.Fatalf("the email-change OTP must go to the NEW address, got %s", delivery.last().Destination)
	}
	if err := svc.ConfirmEmailChange(ctx, step.PreauthToken, delivery.last().Code, sess.ID); err != nil {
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
}

// TestEmailChangeAtomicity: the confirmation is ONE atomic mutation —
// proof consumption + email replacement + other-session revocation +
// initiating-session proof clear + old-proof invalidation + completion.
func TestEmailChangeAtomicity(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET email = $2 WHERE id = $1`, userID, ownerEmail)
		setFixtureState(t, pool, false, "", "")
	})

	// The initiating session plus two OTHER sessions to be revoked.
	rawCur, sessCur, err := sessions.Create(ctx, userID, "1.1.1.1", "current", "password_mfa", "email")
	if err != nil {
		t.Fatalf("current session: %v", err)
	}
	rawOther, _, err := sessions.Create(ctx, userID, "1.1.1.1", "other", "password_mfa", "email")
	if err != nil {
		t.Fatalf("other session: %v", err)
	}
	rawThird, _, err := sessions.Create(ctx, userID, "1.1.1.1", "third", "password_mfa", "email")
	if err != nil {
		t.Fatalf("third session: %v", err)
	}

	// An outstanding login proof of the OLD identity.
	login, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login stage 1: %v", err)
	}
	ageUserDeliveries(t, pool, ownerEmail)
	fresh := time.Now()
	step, err := svc.StartEmailChange(ctx, userID, sessCur.ID, "replacement@fusionone.test", "9.9.9.9", "test", &fresh)
	if err != nil {
		t.Fatalf("email change start: %v", err)
	}
	var pending *string
	var initiating *string
	if err := pool.QueryRow(ctx, `SELECT pending_destination, initiating_session_id FROM public.auth_transactions WHERE token_digest = $1`,
		preauthDigest(step.PreauthToken)).Scan(&pending, &initiating); err != nil {
		t.Fatalf("read txn bindings: %v", err)
	}
	if pending == nil || *pending != "replacement@fusionone.test" || initiating == nil || *initiating != sessCur.ID {
		t.Fatalf("the transaction must carry the pending destination and the initiating session, got %v / %v", pending, initiating)
	}
	if err := svc.ConfirmEmailChange(ctx, step.PreauthToken, delivery.last().Code, sessCur.ID); err != nil {
		t.Fatalf("email change confirm: %v", err)
	}

	// The replacement landed (verified).
	var emailNow string
	var verified bool
	if err := pool.QueryRow(ctx, `SELECT email, email_verified_at IS NOT NULL FROM public.users WHERE id = $1`, userID).
		Scan(&emailNow, &verified); err != nil {
		t.Fatalf("read user: %v", err)
	}
	if emailNow != "replacement@fusionone.test" || !verified {
		t.Fatalf("the replacement must be persisted and verified, got %s / %v", emailNow, verified)
	}
	// The proof was consumed and the transaction completed.
	var consumed, completed bool
	if err := pool.QueryRow(ctx, `SELECT consumed_at IS NOT NULL FROM public.auth_challenges WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(step.PreauthToken)).Scan(&consumed); err != nil {
		t.Fatalf("read challenge: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT completed_at IS NOT NULL FROM public.auth_transactions WHERE token_digest = $1`,
		preauthDigest(step.PreauthToken)).Scan(&completed); err != nil {
		t.Fatalf("read txn: %v", err)
	}
	if !consumed || !completed {
		t.Fatalf("the proof consumption and completion must be atomic, got consumed=%v completed=%v", consumed, completed)
	}
	// Every OTHER session is revoked; the initiating session survives with
	// its recent-verification proof CLEARED.
	var revokedOthers int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM public.app_sessions WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
		userID, sessCur.ID).Scan(&revokedOthers); err != nil {
		t.Fatalf("count revoked: %v", err)
	}
	if revokedOthers != 0 {
		t.Fatalf("every other session must be revoked, got %d live others", revokedOthers)
	}
	if _, _, err := sessions.Validate(ctx, rawOther); err == nil {
		t.Fatal("an other session must be revoked by the replacement")
	}
	if _, _, err := sessions.Validate(ctx, rawThird); err == nil {
		t.Fatal("an other session must be revoked by the replacement")
	}
	if _, _, err := sessions.Validate(ctx, rawCur); err != nil {
		t.Fatalf("the initiating session must survive: %v", err)
	}
	var curProof *time.Time
	if err := pool.QueryRow(ctx, `SELECT recent_verification_at FROM public.app_sessions WHERE id = $1`, sessCur.ID).Scan(&curProof); err != nil {
		t.Fatalf("read current proof: %v", err)
	}
	if curProof != nil {
		t.Fatal("the initiating session's previous recent verification must be cleared")
	}
	// The old-identity proofs are invalidated.
	var loginCancelled bool
	if err := pool.QueryRow(ctx, `SELECT cancelled_at IS NOT NULL FROM public.auth_transactions WHERE token_digest = $1`,
		preauthDigest(login.PreauthToken)).Scan(&loginCancelled); err != nil {
		t.Fatalf("read login txn: %v", err)
	}
	if !loginCancelled {
		t.Fatal("the outstanding login proof must be cancelled with the replacement")
	}
	if _, _, err := svc.MFAVerify(ctx, login.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("the old-identity proof must fail closed, got %v", err)
	}
}

// TestEmailChangeConflictRollsBack: a uniqueness conflict during the
// confirmation rolls the WHOLE operation back — the OTP stays unconsumed
// and the transaction stays usable (the atomicity proof).
func TestEmailChangeConflictRollsBack(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	// The rival claim happens BETWEEN the start and the confirm: the
	// friendly pre-check passed at start; the hard conflict surfaces
	// atomically at confirmation. The cleanup restores the staff fixture
	// email (the owner keeps its own cleanup below).
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`UPDATE public.users SET email = $2 WHERE email = 'replacement@fusionone.test' AND id <> $1`, userID, staffEmail)
	})

	rawCur, sessCur, err := sessions.Create(ctx, userID, "1.1.1.1", "current", "password_mfa", "email")
	if err != nil {
		t.Fatalf("current session: %v", err)
	}
	rawOther, _, err := sessions.Create(ctx, userID, "1.1.1.1", "other", "password_mfa", "email")
	if err != nil {
		t.Fatalf("other session: %v", err)
	}
	fresh := time.Now()
	step, err := svc.StartEmailChange(ctx, userID, sessCur.ID, "replacement@fusionone.test", "9.9.9.9", "test", &fresh)
	if err != nil {
		t.Fatalf("email change start: %v", err)
	}
	// The rival claims the address AFTER the start (the pre-check passed).
	if _, err := pool.Exec(ctx, `UPDATE public.users SET email = 'replacement@fusionone.test' WHERE email = $1`, staffEmail); err != nil {
		t.Fatalf("rival claim: %v", err)
	}
	if err := svc.ConfirmEmailChange(ctx, step.PreauthToken, delivery.last().Code, sessCur.ID); !apperrors.Is(err, "EMAIL_ALREADY_IN_USE") {
		t.Fatalf("the conflicting confirmation must answer EMAIL_ALREADY_IN_USE, got %v", err)
	}

	// Everything rolled back: the challenge unconsumed, the transaction
	// still live, the account's email unchanged, no revocations, the
	// initiating session's proof untouched.
	var consumed, completed, cancelled bool
	if err := pool.QueryRow(ctx, `SELECT consumed_at IS NOT NULL FROM public.auth_challenges WHERE transaction_id = (SELECT id FROM public.auth_transactions WHERE token_digest = $1)`,
		preauthDigest(step.PreauthToken)).Scan(&consumed); err != nil {
		t.Fatalf("read challenge: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT completed_at IS NOT NULL, cancelled_at IS NOT NULL FROM public.auth_transactions WHERE token_digest = $1`,
		preauthDigest(step.PreauthToken)).Scan(&completed, &cancelled); err != nil {
		t.Fatalf("read txn: %v", err)
	}
	if consumed || completed || cancelled {
		t.Fatalf("the rollback must leave the OTP unconsumed and the transaction usable, got consumed=%v completed=%v cancelled=%v", consumed, completed, cancelled)
	}
	var emailNow string
	if err := pool.QueryRow(ctx, `SELECT email FROM public.users WHERE id = $1`, userID).Scan(&emailNow); err != nil {
		t.Fatalf("read email: %v", err)
	}
	if emailNow != ownerEmail {
		t.Fatalf("the account email must be unchanged by the rolled-back confirm, got %s", emailNow)
	}
	if _, _, err := sessions.Validate(ctx, rawOther); err != nil {
		t.Fatalf("the other session must NOT be revoked by a rolled-back confirm: %v", err)
	}
	if _, _, err := sessions.Validate(ctx, rawCur); err != nil {
		t.Fatalf("the initiating session must stay live: %v", err)
	}
	var curProof *time.Time
	if err := pool.QueryRow(ctx, `SELECT recent_verification_at FROM public.app_sessions WHERE id = $1`, sessCur.ID).Scan(&curProof); err != nil {
		t.Fatalf("read current proof: %v", err)
	}
	if curProof == nil {
		t.Fatal("the initiating session's recent verification must be untouched by the rollback")
	}
	// The transaction is still usable: the preauth status resolves it.
	if _, err := svc.PreauthStatus(ctx, step.PreauthToken); err != nil {
		t.Fatalf("the conflict must leave the transaction usable (status resolves), got %v", err)
	}
}

// ── Profile contacts + sessions ──────────────────────────────────────────────

// TestContactsSnapshot: the contacts surface is the caller's own email +
// ordinary phone text + the centralized recent-verification window state —
// nothing more (no phone verification, no preferred channel).
func TestContactsSnapshot(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "+91 98765 43210", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	stale := time.Now().Add(-30 * time.Minute)
	state, err := svc.Contacts(userID, &stale)
	if err != nil {
		t.Fatalf("contacts (stale): %v", err)
	}
	if state.Email != ownerEmail || !state.EmailVerified {
		t.Fatalf("the contact email must be the verified account email, got %+v", state)
	}
	if state.PhoneNumber == nil || *state.PhoneNumber != "+91 98765 43210" {
		t.Fatalf("the phone is ordinary text, got %+v", state.PhoneNumber)
	}
	if state.VerificationFresh || state.VerificationWindowEndsAt != nil {
		t.Fatalf("a stale proof must not report freshness, got %+v", state)
	}
	fresh := time.Now()
	state, err = svc.Contacts(userID, &fresh)
	if err != nil {
		t.Fatalf("contacts (fresh): %v", err)
	}
	if !state.VerificationFresh || state.VerificationWindowEndsAt == nil {
		t.Fatalf("a fresh proof must report the window, got %+v", state)
	}
	if window := state.VerificationWindowEndsAt.Sub(fresh); window < 14*time.Minute || window > 16*time.Minute {
		t.Fatalf("the window must be the centralized 15 minutes, got %v", window)
	}
}

// TestChangePasswordRecentVerification: the password change requires a
// fresh proof; with one, current + new password complete, the OTHER
// sessions are revoked, and every outstanding auth transaction is
// cancelled in the same transaction.
func TestChangePasswordRecentVerification(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, sessions := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	rawCurrent, sessCurrent, err := sessions.Create(ctx, userID, "1.1.1.1", "current", "password_mfa", "email")
	if err != nil {
		t.Fatalf("current session: %v", err)
	}
	rawOther, _, err := sessions.Create(ctx, userID, "1.1.1.1", "other", "password_mfa", "email")
	if err != nil {
		t.Fatalf("other session: %v", err)
	}
	// An outstanding login transaction dies with the change.
	login, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("login stage 1: %v", err)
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
	// The outstanding login proof is cancelled with the change.
	if _, _, err := svc.MFAVerify(ctx, login.PreauthToken, delivery.last().Code, "9.9.9.9", "test"); !apperrors.Is(err, "PREAUTH_INVALID") {
		t.Fatalf("the password change must invalidate the outstanding login proof, got %v", err)
	}
	// The new password works.
	ageUserDeliveries(t, pool, ownerEmail)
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

	// Two provenance-carrying email-MFA sessions (every live session is
	// email-only); a provenance-less row is inserted directly to prove the
	// revocation surface handles historical rows too.
	rawA, _, err := sessions.Create(ctx, userID, "1.1.1.1", "a", "password_mfa", "email")
	if err != nil {
		t.Fatalf("session a: %v", err)
	}
	rawB, _, err := sessions.Create(ctx, userID, "1.1.1.1", "b", "password_mfa", "email")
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
	if err := pool.QueryRow(ctx, `SELECT id::text FROM public.app_sessions WHERE user_id = $1 AND user_agent = 'a'`, userID).Scan(&idA); err != nil {
		t.Fatalf("session a id: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT id::text FROM public.app_sessions WHERE user_id = $1 AND user_agent = 'b'`, userID).Scan(&idB); err != nil {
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
			foundCurrent = v.Current && v.AuthMethod != nil && *v.AuthMethod == "password_mfa" && v.MFAChannel != nil && *v.MFAChannel == "email"
		}
		if v.ID == idB {
			foundOther = !v.Current && v.MFAChannel != nil && *v.MFAChannel == "email"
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
	// A live whatsapp-MFA row is structurally impossible; the historical
	// value only ever appears on revoked evidence rows.
	var revokedID string
	if err := pool.QueryRow(ctx, `
                INSERT INTO public.app_sessions (user_id, token_digest, created_at, expires_at, created_by_ip, auth_method, mfa_channel, revoked_at, revoked_reason)
                VALUES ($1, $2, now(), now() + interval '1 day', '1.1.1.1', 'password_mfa', 'whatsapp', now(), 'evidence')
                RETURNING id::text`, userID, randomSessionTokenDigest(t)).Scan(&revokedID); err != nil {
		t.Fatalf("revoked historical whatsapp row must be insertable as evidence: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.app_sessions WHERE id = $1`, revokedID)
	})
	if _, err := pool.Exec(ctx, `
                INSERT INTO public.app_sessions (user_id, token_digest, created_at, expires_at, created_by_ip, auth_method, mfa_channel)
                VALUES ($1, $2, now(), now() + interval '1 day', '1.1.1.1', 'password_mfa', 'whatsapp')`,
		userID, randomSessionTokenDigest(t)); err == nil {
		t.Fatal("a LIVE whatsapp-MFA session must be structurally impossible")
	}
}

// randomSessionTokenDigest mints a fresh opaque digest for direct session
// row inserts.
func randomSessionTokenDigest(t *testing.T) string {
	t.Helper()
	_, digest := randomSessionToken(t)
	return digest
}

// ── Provider failure + dev capture + router omission ────────────────────────

func TestProviderSendFailureIsUniform(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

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
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	code := capture.Code(result.TransactionID)
	if code == "" {
		t.Fatal("the capture must hold the real delivered code")
	}
	// The captured code passes the NORMAL verification.
	if _, _, err := svc.MFAVerify(ctx, result.PreauthToken, code, "9.9.9.9", "test"); err != nil {
		t.Fatalf("the captured code must verify normally: %v", err)
	}
	// A MODIFIED code fails.
	ageUserDeliveries(t, pool, ownerEmail)
	result2, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1 (2): %v", err)
	}
	code2 := capture.Code(result2.TransactionID)
	wrong := wrongOTPCode(code2)
	if _, _, err := svc.MFAVerify(ctx, result2.PreauthToken, wrong, "9.9.9.9", "test"); !apperrors.Is(err, "OTP_INVALID") {
		t.Fatalf("a modified code must fail, got %v", err)
	}
	// Arbitrary transaction ids see nothing.
	if c := capture.Code("not-a-real-transaction"); c != "" {
		t.Fatal("arbitrary capture retrieval must be impossible")
	}
}

func TestProductionRouterOmitsDevCapture(t *testing.T) {
	pool := connectPool(t)
	// The dev OTP route must not be registered when devEnabled is false —
	// a request to it answers the router's 404, not a handler. The removed
	// routes of the email-only cutover are equally absent.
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

	for _, path := range []string{
		"/api/auth/dev/otp",
		"/api/auth/v2/login",
		"/api/auth/password/reset",
		"/api/auth/activation/request",
		"/api/auth/mfa/preference",
		"/api/auth/contacts/phone",
		"/api/auth/contacts/phone/confirm",
		"/api/auth/contacts/phone/remove",
	} {
		for _, method := range []string{http.MethodPost, http.MethodGet} {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(method, path, nil)
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusNotFound {
				t.Fatalf("%s %s must be unregistered (404), got %d", method, path, rec.Code)
			}
		}
	}
	// The email-change confirmation and the own-profile endpoint exist but
	// are SESSION-WRAPPED: an unauthenticated request answers 401, never a
	// mutation.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/auth/contacts/email/confirm", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("POST /api/auth/contacts/email/confirm must require a session (401), got %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPut, "/api/auth/profile", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("PUT /api/auth/profile must require a session (401), got %d", rec.Code)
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
