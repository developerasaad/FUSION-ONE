// Copyright (c) 2026 developerasaad
// All rights reserved.

// The OTP delivery COORDINATION contract tests: the durable three-phase
// reservation plus the one-live-per-(user, purpose) transaction index. These
// pin the defects the reservation exists to close:
//
//   - CONCURRENT FRESH-CODE REQUESTS: exactly ONE provider send may occur;
//     the loser is stopped by the cooldown DURING ITS RESERVATION — before
//     any email leaves the machine — so a user can never receive a code
//     that cannot subsequently verify.
//   - CONCURRENT TRANSACTION CREATION: the auth_transactions_one_live
//     partial unique index is the authority — exactly one live transaction
//     per (user, purpose) survives a burst, whatever the interleaving.
//   - The send budget is consumed by the reservation and can never be
//     bypassed by concurrency.
//   - A failed delivery leaves the transaction USABLE (the challenge
//     stays active and re-deliverable after the cooldown).
//   - The provider acceptance id is propagated and PERSISTED in the
//     delivery records (never the OTP itself).
//   - The template expiry reflects the ACTUAL remaining validity — never
//     a fresh five-minute lifetime for a re-delivered aging code.
//   - Every individual send intent has its own durable identity (the
//     idempotency key base); a challenge id alone is NOT the identity.
package authentication

import (
	"context"
	"sync"
	"testing"

	apperrors "fusionone.com/server/internal/platform/errors"
)

func TestConcurrentFreshCodeRequestsSendExactlyOneCode(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// Stage 1 once to open the transaction.
	result, stageErr := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if stageErr != nil {
		t.Fatalf("stage 1: %v", stageErr)
	}
	if delivery.count() != 1 {
		t.Fatalf("stage 1 deliveries = %d, want 1", delivery.count())
	}

	// Force the challenge EXPIRED so every concurrent request mints a
	// FRESH code (the worst competing-coordination case), and elapse the
	// stage-1 cooldown so the burst competes for the reservation itself.
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenges SET expires_at = now() - interval '1 minute'
		 WHERE transaction_id IN (
		   SELECT t.id FROM public.auth_transactions t
		     JOIN public.users u ON u.id = t.user_id
		    WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL)`,
		ownerEmail); err != nil {
		t.Fatalf("expire challenge: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minutes'
		 WHERE challenge_id IN (
		   SELECT c.id FROM public.auth_challenges c
		    WHERE c.transaction_id IN (
		      SELECT t.id FROM public.auth_transactions t
		        JOIN public.users u ON u.id = t.user_id
		       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`,
		ownerEmail); err != nil {
		t.Fatalf("elapse cooldown: %v", err)
	}

	// Concurrent fresh-code requests: the reserve-then-send order means
	// exactly ONE send wins the cooldown; the others fail with
	// OTP_RESEND_COOLDOWN BEFORE any provider call.
	const concurrency = 4
	results := make([]error, concurrency)
	var wg sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			// Each goroutine drives the resend-code path directly.
			results[i] = sendCodeErr(svc, ctx, result.PreauthToken)
		}(i)
	}
	wg.Wait()

	cooldowns, others := 0, 0
	for _, err := range results {
		if err == nil {
			continue
		}
		if apperrors.Is(err, "OTP_RESEND_COOLDOWN") || apperrors.Is(err, "OTP_SEND_LIMIT") {
			cooldowns++
		} else {
			others++
		}
	}
	if others > 0 {
		t.Fatalf("unexpected errors: %d non-cooldown failures", others)
	}
	if delivery.count() != 2 {
		t.Fatalf("provider sends = %d, want exactly 2 (stage 1 + ONE fresh winner)", delivery.count())
	}
	if cooldowns != concurrency-1 {
		t.Fatalf("cooldown rejections = %d, want %d", cooldowns, concurrency-1)
	}

	// The ONE delivered code is the code the surviving challenge derives:
	// exactly one active challenge row exists and its id maps the delivery.
	var active int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM public.auth_challenges c
		 WHERE c.consumed_at IS NULL AND c.superseded_at IS NULL
		   AND c.transaction_id IN (
		     SELECT t.id FROM public.auth_transactions t
		       JOIN public.users u ON u.id = t.user_id
		      WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL)`,
		ownerEmail).Scan(&active); err != nil {
		t.Fatal(err)
	}
	if active != 1 {
		t.Fatalf("active challenges = %d, want 1 (the loser must not leave a second live code)", active)
	}

	// The ONE code delivered by the burst's winner is the code the
	// surviving challenge derives — it can verify. (The stage-1 code was
	// deliberately expired by the fixture; it is honestly dead, not
	// un-coordinated.) The winner is the LAST recorded delivery.
	var liveID, liveMAC string
	if err := pool.QueryRow(ctx, `
		SELECT c.id::text, c.otp_mac
		  FROM public.auth_challenges c
		 WHERE c.consumed_at IS NULL AND c.superseded_at IS NULL
		   AND c.transaction_id IN (
		     SELECT t.id FROM public.auth_transactions t
		       JOIN public.users u ON u.id = t.user_id
		      WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL)`,
		ownerEmail).Scan(&liveID, &liveMAC); err != nil {
		t.Fatal(err)
	}
	winnerCode := delivery.last().Code
	if !svc.mac.Equal(liveID, winnerCode, liveMAC) {
		t.Fatal("the delivered winning code must verify against the surviving challenge")
	}
	// Exactly ONE code was delivered by the burst itself (stage 1 + 1).
	if got := delivery.count(); got != 2 {
		t.Fatalf("provider sends = %d, want 2 (stage 1 + ONE fresh winner)", got)
	}
}

// TestConcurrentTransactionCreationSingleLive: a burst of concurrent
// transaction creations for one (user, purpose) is arbitrated by the
// auth_transactions_one_live partial unique index — exactly ONE live
// transaction survives; the losers either lose the index race cleanly
// (OTP_TXN_CONFLICT) or supersede the rival through the bounded retry.
func TestConcurrentTransactionCreationSingleLive(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()
	userID := fixtureUserID(t, pool)

	const concurrency = 8
	results := make([]error, concurrency)
	var wg sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, _, err := svc.createPreauthTxn(ctx, userID, "login_mfa", "9.9.9.9", "test", "")
			results[i] = err
		}(i)
	}
	wg.Wait()

	conflicts, others := 0, 0
	for _, err := range results {
		if err == nil {
			continue
		}
		if apperrors.Is(err, "OTP_TXN_CONFLICT") {
			conflicts++
		} else {
			others++
		}
	}
	if others > 0 {
		t.Fatalf("unexpected concurrent-creation failures: %d non-conflict errors", others)
	}
	var live int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM public.auth_transactions
		 WHERE user_id = $1 AND purpose = 'login_mfa'
		   AND completed_at IS NULL AND cancelled_at IS NULL`, userID).Scan(&live); err != nil {
		t.Fatal(err)
	}
	if live != 1 {
		t.Fatalf("exactly ONE live (user, purpose) transaction may survive a concurrent burst, got %d", live)
	}
	if conflicts == 0 {
		t.Logf("note: all %d concurrent creates serialized through the cancel-then-insert retry (no sustained conflict)", concurrency)
	}
}

func TestSendBudgetIsReservedNotBypassed(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	// sends_used = 1 now; the budget is 5 total sends. Drive the cooldown
	// to zero between requests (deterministic test) while letting the
	// budget accumulate naturally: 4 more sends fit, the 6th is refused.
	for i := 0; i < 4; i++ {
		if _, err := pool.Exec(ctx, `
			UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minutes'
			 WHERE challenge_id IN (
			   SELECT c.id FROM public.auth_challenges c
			    WHERE c.transaction_id IN (
			      SELECT t.id FROM public.auth_transactions t
			        JOIN public.users u ON u.id = t.user_id
			       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`,
			ownerEmail); err != nil {
			t.Fatal(err)
		}
		if err := sendCodeErr(svc, ctx, result.PreauthToken); err != nil {
			t.Fatalf("resend %d: %v", i, err)
		}
	}
	// The budget is spent (5 sends used): the next request must hit
	// OTP_SEND_LIMIT — concurrency can never bypass the reservation count.
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minutes'
		 WHERE challenge_id IN (
		   SELECT c.id FROM public.auth_challenges c
		    WHERE c.transaction_id IN (
		      SELECT t.id FROM public.auth_transactions t
		        JOIN public.users u ON u.id = t.user_id
		       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`,
		ownerEmail); err != nil {
		t.Fatal(err)
	}
	if err := sendCodeErr(svc, ctx, result.PreauthToken); !apperrors.Is(err, "OTP_SEND_LIMIT") {
		t.Fatalf("exhausted budget must be OTP_SEND_LIMIT, got %v", err)
	}
	var sends int
	if err := pool.QueryRow(ctx, `
		SELECT sends_used FROM public.auth_transactions t
		 JOIN public.users u ON u.id = t.user_id
		 WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL`,
		ownerEmail).Scan(&sends); err != nil {
		t.Fatal(err)
	}
	if sends != 5 {
		t.Fatalf("sends_used = %d, want exactly the reserved 5", sends)
	}
}

func TestFailedDeliveryLeavesTransactionUsable(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	// A successful stage 1 opens the transaction; the provider THEN fails
	// for the user's next send request.
	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minutes'
		 WHERE challenge_id IN (
		   SELECT c.id FROM public.auth_challenges c
		    WHERE c.transaction_id IN (
		      SELECT t.id FROM public.auth_transactions t
		        JOIN public.users u ON u.id = t.user_id
		       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`,
		ownerEmail); err != nil {
		t.Fatal(err)
	}
	delivery.fail = true
	if sendErr := sendCodeErr(svc, ctx, result.PreauthToken); sendErr == nil {
		t.Fatal("a failing provider must fail the resend")
	}
	var deliveryRows, failedRows int
	if err := pool.QueryRow(ctx, `
		SELECT count(*),
		       count(*) FILTER (WHERE d.status = 'failed' AND d.failure IS NOT NULL)
		  FROM public.auth_challenge_deliveries d
		  JOIN public.auth_challenges c ON c.id = d.challenge_id
		  JOIN public.auth_transactions t ON t.id = c.transaction_id
		  JOIN public.users u ON u.id = t.user_id
		 WHERE u.email = $1`, ownerEmail).Scan(&deliveryRows, &failedRows); err != nil {
		t.Fatal(err)
	}
	if deliveryRows != 2 || failedRows != 1 {
		t.Fatalf("delivery rows = %d (failed %d), want 2 total with 1 failed", deliveryRows, failedRows)
	}
	var liveTxn int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM public.auth_transactions t
		 JOIN public.users u ON u.id = t.user_id
		 WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL`,
		ownerEmail).Scan(&liveTxn); err != nil {
		t.Fatal(err)
	}
	if liveTxn != 1 {
		t.Fatal("the transaction must remain usable after a delivery failure")
	}

	// After the cooldown the SAME code re-delivers successfully.
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minutes'
		 WHERE challenge_id IN (
		   SELECT c.id FROM public.auth_challenges c
		    WHERE c.transaction_id IN (
		      SELECT t.id FROM public.auth_transactions t
		        JOIN public.users u ON u.id = t.user_id
		       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`,
		ownerEmail); err != nil {
		t.Fatal(err)
	}
	delivery.fail = false
	if err := sendCodeErr(svc, ctx, result.PreauthToken); err != nil {
		t.Fatalf("recovery resend after failure: %v", err)
	}
	if delivery.count() != 2 {
		t.Fatalf("recovery deliveries = %d, want 2 (stage 1 + the recovered send)", delivery.count())
	}
}

func TestProviderAcceptanceIdIsPersisted(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	if _, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test"); err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	// The provider acceptance id and the per-intent identity are persisted
	// on BOTH the delivery row and the challenge — never the OTP.
	var deliveryID, providerID, challengeProvider, challengeStatus string
	if err := pool.QueryRow(ctx, `
		SELECT d.id::text, d.provider_message_id, c.provider_message_id, c.delivery_status
		  FROM public.auth_challenge_deliveries d
		  JOIN public.auth_challenges c ON c.id = d.challenge_id
		  JOIN public.auth_transactions t ON t.id = c.transaction_id
		  JOIN public.users u ON u.id = t.user_id
		 WHERE u.email = $1
		 ORDER BY d.attempted_at DESC LIMIT 1`, ownerEmail).
		Scan(&deliveryID, &providerID, &challengeProvider, &challengeStatus); err != nil {
		t.Fatal(err)
	}
	if providerID != "test-message-id" || challengeProvider != "test-message-id" {
		t.Fatalf("provider acceptance id not persisted: %q / %q", providerID, challengeProvider)
	}
	if challengeStatus != "sent" {
		t.Fatalf("challenge delivery status = %q, want sent", challengeStatus)
	}
	if deliveryID == "" {
		t.Fatal("the delivery intent identity must be persisted")
	}
	// The recorded intent identities are DISTINCT per individual send —
	// a challenge id alone is not the idempotency identity.
	var intents int
	if err := pool.QueryRow(ctx, `
		SELECT count(DISTINCT d.id::text) FROM public.auth_challenge_deliveries d
		 JOIN public.auth_challenges c ON c.id = d.challenge_id
		 JOIN public.auth_transactions t ON t.id = c.transaction_id
		 JOIN public.users u ON u.id = t.user_id
		 WHERE u.email = $1`, ownerEmail).Scan(&intents); err != nil {
		t.Fatal(err)
	}
	if intents != 1 {
		t.Fatalf("distinct send intents = %d, want 1", intents)
	}
}

func TestExpiryAdvertisesActualRemainingValidity(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}
	first := delivery.last()
	if first.ExpiryMinutes != 5 {
		t.Fatalf("fresh code expiry = %d, want the full 5 minutes", first.ExpiryMinutes)
	}

	// Age the challenge: 3 minutes left. The same-code redelivery must
	// advertise 3 minutes — NEVER a fresh five-minute lifetime.
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenges
		   SET expires_at = now() + interval '3 minutes'
		 WHERE transaction_id IN (
		   SELECT t.id FROM public.auth_transactions t
		     JOIN public.users u ON u.id = t.user_id
		    WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL)`,
		ownerEmail); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '2 minutes'
		 WHERE challenge_id IN (
		   SELECT c.id FROM public.auth_challenges c
		    WHERE c.transaction_id IN (
		      SELECT t.id FROM public.auth_transactions t
		        JOIN public.users u ON u.id = t.user_id
		       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`,
		ownerEmail); err != nil {
		t.Fatal(err)
	}
	if err := sendCodeErr(svc, ctx, result.PreauthToken); err != nil {
		t.Fatalf("redelivery: %v", err)
	}
	second := delivery.last()
	if second.ExpiryMinutes < 2 || second.ExpiryMinutes > 3 {
		t.Fatalf("aging code expiry = %d, want the actual remaining 2-3 minutes", second.ExpiryMinutes)
	}
	if second.Code != first.Code {
		t.Fatalf("same-code redelivery changed the code: %q vs %q", second.Code, first.Code)
	}
	if second.Intent == first.Intent {
		t.Fatal("an intentional new delivery must use a NEW send intent (a challenge id is not the idempotency identity)")
	}
}

func TestReservationCrashRecoverySweep(t *testing.T) {
	pool := connectPool(t)
	resetUserState(t, pool)
	t.Cleanup(func() { resetUserState(t, pool) })
	setFixtureState(t, pool, true, "", "V2TestPass#2026")
	t.Cleanup(func() { setFixtureState(t, pool, false, "", "") })

	delivery := &recordingDelivery{}
	svc, _ := newAuthTestService(t, pool, delivery)
	ctx := context.Background()

	result, err := svc.LoginMFA(ctx, ownerEmail, "V2TestPass#2026", "9.9.9.9", "test")
	if err != nil {
		t.Fatalf("stage 1: %v", err)
	}

	// Simulate a crashed send: the delivery row stays 'sending' past the
	// send-timeout bound. The next reservation sweeps it to 'failed'
	// telemetry; the cooldown already held through attempted_at.
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenge_deliveries
		   SET status = 'sending', attempted_at = now() - interval '10 minutes'
		 WHERE challenge_id IN (
		   SELECT c.id FROM public.auth_challenges c
		    WHERE c.transaction_id IN (
		      SELECT t.id FROM public.auth_transactions t
		        JOIN public.users u ON u.id = t.user_id
		       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`,
		ownerEmail); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenges SET delivery_status = 'sending'
		 WHERE transaction_id IN (
		   SELECT t.id FROM public.auth_transactions t
		     JOIN public.users u ON u.id = t.user_id
		    WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL)`, ownerEmail); err != nil {
		t.Fatal(err)
	}

	// Cooldown elapsed: a new reservation sweeps and succeeds.
	if _, err := pool.Exec(ctx, `
		UPDATE public.auth_challenge_deliveries SET attempted_at = now() - interval '10 minutes'
		 WHERE challenge_id IN (
		   SELECT c.id FROM public.auth_challenges c
		    WHERE c.transaction_id IN (
		      SELECT t.id FROM public.auth_transactions t
		        JOIN public.users u ON u.id = t.user_id
		       WHERE u.email = $1 AND t.completed_at IS NULL AND t.cancelled_at IS NULL))`, ownerEmail); err != nil {
		t.Fatal(err)
	}
	if err := sendCodeErr(svc, ctx, result.PreauthToken); err != nil {
		t.Fatalf("post-crash resend: %v", err)
	}
	var swept int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM public.auth_challenge_deliveries d
		 JOIN public.auth_challenges c ON c.id = d.challenge_id
		 JOIN public.auth_transactions t ON t.id = c.transaction_id
		 JOIN public.users u ON u.id = t.user_id
		 WHERE u.email = $1 AND d.status = 'failed' AND d.failure = 'send_unresolved'`,
		ownerEmail).Scan(&swept); err != nil {
		t.Fatal(err)
	}
	if swept != 1 {
		t.Fatalf("swept unresolved rows = %d, want 1", swept)
	}
}

// sendCodeErr drives the authenticated resend-code path and returns only
// its error (the concurrent-coordination tests care about the outcome).
func sendCodeErr(svc *Service, ctx context.Context, preauthToken string) error {
	_, err := svc.SendCurrentCode(ctx, preauthToken, "email")
	return err
}
