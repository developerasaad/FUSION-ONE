// Copyright (c) 2026 developerasaad
// All rights reserved.

package users

import (
	"context"
	"strings"
	"testing"
	"time"

	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

const (
	ownerEmail = "owner.e2e@fusionone.test"
	staffEmail = "staff.e2e@fusionone.test"
)

// captureMailer records sent messages.
type captureMailer struct {
	Deliveries []email.Delivery
}

func (m *captureMailer) Send(_ context.Context, delivery email.Delivery) (string, error) {
	m.Deliveries = append(m.Deliveries, delivery)
	return "test-acceptance", nil
}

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

func userIDByEmail(t *testing.T, pool *database.Pool, emailAddr string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE email = $1`, emailAddr).Scan(&id); err != nil {
		t.Fatalf("load user %s: %v", emailAddr, err)
	}
	return id
}

// roleHasPermission resolves the role→permission question directly from
// the database (the same query shape the authorization middleware uses).
func roleHasPermission(t *testing.T, pool *database.Pool, userID, permission string) bool {
	t.Helper()
	var exists bool
	err := pool.QueryRow(context.Background(), `
                SELECT EXISTS (
                        SELECT 1
                          FROM public.users u
                          JOIN public.role_permissions rp ON rp.role_key = u.user_type
                          JOIN public.permissions p ON p.key = rp.permission_key
                         WHERE u.id = $1 AND u.status = 'active' AND p.key = $2
                )`, userID, permission).Scan(&exists)
	if err != nil {
		t.Fatalf("permission query: %v", err)
	}
	return exists
}

func TestUserManagementFlows(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	mailer := &captureMailer{}
	service := NewService(pool, mailer, "http://localhost:3000")

	ownerID := userIDByEmail(t, pool, ownerEmail)
	staffID := userIDByEmail(t, pool, staffEmail)

	// Fixture: staff active on the 'user' role.
	if _, err := pool.Exec(ctx, `UPDATE public.users SET status = 'active', user_type = 'user' WHERE id = $1`, staffID); err != nil {
		t.Fatalf("fixture: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE public.users SET status = 'active', user_type = 'user' WHERE id = $1`, staffID)
	})

	// 1. List returns both fixture users.
	users, err := service.List(ctx, ownerID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(users) < 2 {
		t.Fatalf("expected both fixture users, got %d", len(users))
	}

	// 2. A staff actor is denied by the PostgreSQL second challenge
	// (require_app_permission inside the transaction).
	err = service.Disable(ctx, staffID, ownerID)
	if !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("staff disabling the owner must hit the permission guard, got %v", err)
	}

	// 3. Self-actions are rejected before any database write.
	if err := service.Disable(ctx, ownerID, ownerID); !apperrors.Is(err, "USER_ACTION_INVALID") {
		t.Fatalf("self-disable must be rejected, got %v", err)
	}
	if err := service.ChangeRole(ctx, ownerID, ownerID, "user"); !apperrors.Is(err, "USER_ACTION_INVALID") {
		t.Fatalf("self role change must be rejected, got %v", err)
	}

	// 4. Role changes take effect for permission resolution immediately.
	if err := service.ChangeRole(ctx, ownerID, staffID, "owner"); err != nil {
		t.Fatalf("promote staff: %v", err)
	}
	if !roleHasPermission(t, pool, staffID, "users.read") {
		t.Fatal("promoted staff must carry users.read")
	}
	if err := service.ChangeRole(ctx, ownerID, staffID, "user"); err != nil {
		t.Fatalf("demote staff: %v", err)
	}
	if roleHasPermission(t, pool, staffID, "users.read") {
		t.Fatal("demoted staff must lose users.read immediately")
	}

	// 5. With two owners, one owner may demote the other; the never-zero
	// trigger then protects the remaining one (verified directly).
	if err := service.ChangeRole(ctx, ownerID, staffID, "owner"); err != nil {
		t.Fatalf("promote staff (two owners): %v", err)
	}
	// Restore the single-owner state first so the cleanup is simple.
	if err := service.ChangeRole(ctx, ownerID, staffID, "user"); err != nil {
		t.Fatalf("restore single owner: %v", err)
	}
	// The never-zero trigger protects the LAST active owner. Other active
	// owners (the operator's real dev account may exist alongside the
	// fixture) are temporarily set aside so the fixture owner is the sole
	// one for this assertion — restored by the cleanup.
	var otherOwnerIDs []string
	rows, rerr := pool.Query(ctx, `
		SELECT id::text FROM public.users
		 WHERE user_type = 'owner' AND status = 'active' AND id <> $1`, ownerID)
	if rerr != nil {
		t.Fatalf("list other owners: %v", rerr)
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatalf("scan owner: %v", err)
		}
		otherOwnerIDs = append(otherOwnerIDs, id)
	}
	rows.Close()
	t.Cleanup(func() {
		for _, id := range otherOwnerIDs {
			_, _ = pool.Exec(context.Background(),
				`UPDATE public.users SET user_type = 'owner' WHERE id = $1`, id)
		}
	})
	for _, id := range otherOwnerIDs {
		if _, err := pool.Exec(ctx, `UPDATE public.users SET user_type = 'user' WHERE id = $1`, id); err != nil {
			t.Fatalf("set aside other owner: %v", err)
		}
	}
	// Direct write attempt on the sole owner must be rejected by the
	// never-zero-active-owners trigger (database invariant, independent
	// of the Go guards).
	_, err = pool.Exec(ctx, `UPDATE public.users SET user_type = 'user' WHERE id = $1`, ownerID)
	if err == nil || !strings.Contains(err.Error(), "at least one active owner") {
		t.Fatalf("last-owner demotion must be rejected by the database trigger, got %v", err)
	}

	// 6. Administrative password reset sends exactly one reset email to
	// the target user.
	mailer.Deliveries = nil
	if err := service.RequestPasswordReset(ctx, ownerID, staffID); err != nil {
		t.Fatalf("administrative reset: %v", err)
	}
	if len(mailer.Deliveries) != 1 {
		t.Fatalf("expected exactly one reset email, got %d", len(mailer.Deliveries))
	}
	if mailer.Deliveries[0].To != staffEmail {
		t.Fatalf("reset email went to %s", mailer.Deliveries[0].To)
	}

	// 7. The audit trail recorded the administrative actions.
	var auditCount int
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.audit_events
                 WHERE action IN ('user.role_changed', 'user.password_reset_requested')
                   AND actor_user_id = $1`, ownerID).Scan(&auditCount); err != nil {
		t.Fatalf("audit query: %v", err)
	}
	if auditCount < 4 {
		t.Fatalf("expected at least 4 audit events from this flow, got %d", auditCount)
	}

	// 8. Unknown targets are 404s.
	err = service.Disable(ctx, ownerID, "00000000-0000-0000-0000-000000000000")
	if !apperrors.Is(err, "USER_NOT_FOUND") {
		t.Fatalf("unknown target should be USER_NOT_FOUND, got %v", err)
	}
}

// requireSetupURL asserts that a notification email points at the STATIC
// account-setup route and carries NO token/query secret of any kind.
func requireSetupURL(t *testing.T, delivery email.Delivery) {
	t.Helper()
	// The account-setup pointers ride the APP_URL template variable —
	// the STATIC /account-setup route, never a tokenized URL.
	appURL, _ := delivery.Variables["APP_URL"].(string)
	if !strings.Contains(appURL, "/account-setup") {
		t.Fatalf("notification email must point at /account-setup, got %q", appURL)
	}
	if strings.Contains(appURL, "token=") || strings.Contains(appURL, "?") {
		t.Fatalf("notification email must carry no URL secret, got %q", appURL)
	}
	if delivery.Template != email.TemplateAccountSetup && delivery.Template != email.TemplateAccountSetupReminder &&
		delivery.Template != email.TemplatePasswordResetNotification {
		t.Fatalf("unexpected notification template %q", delivery.Template)
	}
}

func TestListCarriesLastSignInAt(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, "")
	ctx := context.Background()

	ownerID := userIDByEmail(t, pool, ownerEmail)

	// Plant one unrevoked session (the derivation's source) and one
	// revoked older session (must be ignored).
	revokedAt := time.Now().Add(-time.Hour)
	if _, err := pool.Exec(ctx, `
                INSERT INTO public.app_sessions (id, user_id, token_digest, expires_at, revoked_at, revoked_reason)
                VALUES (gen_random_uuid(), $1, 'cutover-test-revoked-digest', now() + interval '1 day', $2, 'test')`,
		ownerID, revokedAt); err != nil {
		t.Fatalf("revoked session insert: %v", err)
	}
	if _, err := pool.Exec(ctx, `
                INSERT INTO public.app_sessions (id, user_id, token_digest, expires_at)
                VALUES (gen_random_uuid(), $1, 'cutover-test-active-digest', now() + interval '1 day')`,
		ownerID); err != nil {
		t.Fatalf("active session insert: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`DELETE FROM public.app_sessions WHERE user_id = $1 AND token_digest IN ('cutover-test-revoked-digest', 'cutover-test-active-digest')`, ownerID)
	})

	records, err := svc.List(ctx, ownerID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	for _, record := range records {
		if record.ID != ownerID {
			continue
		}
		if record.LastSignInAt == nil {
			t.Fatal("owner's lastSignInAt must derive from the active session")
		}
		if record.LastSignInAt.Before(time.Now().Add(-time.Hour)) {
			t.Fatalf("lastSignInAt must reflect the NEWEST unrevoked session, got %v", record.LastSignInAt)
		}
		return
	}
	t.Fatal("owner missing from the list")
}

// TestInviteResendRemoveLifecycle covers the Auth V2 provisioning surface
// end to end (admin-only creation, static account-setup notification,
// resend, removal).
func TestInviteResendRemoveLifecycle(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	mailer := &captureMailer{}
	service := NewService(pool, mailer, "http://localhost:3000")

	ownerID := userIDByEmail(t, pool, ownerEmail)
	staffID := userIDByEmail(t, pool, staffEmail)

	const inviteeEmail = "invitee.e2e@fusionone.test"

	// Deterministic fixtures: remove any earlier invitee rows first
	// (through the service itself, so the cleanup doubles as a
	// remove-verification).
	removeInvitee := func() {
		var id string
		err := pool.QueryRow(ctx,
			`SELECT id FROM public.users WHERE email = $1`, inviteeEmail).Scan(&id)
		if err != nil {
			return // absent — already clean
		}
		if err := service.Remove(ctx, ownerID, id); err != nil {
			t.Fatalf("fixture cleanup (remove invitee): %v", err)
		}
	}
	removeInvitee()
	t.Cleanup(removeInvitee)

	// 1. Provision creates the managed user (passwordless, unverified)
	//    and sends the account-setup notification to the canonical
	//    address — a static route, no token.
	mailer.Deliveries = nil
	if err := service.Provision(ctx, ownerID, "  Invitee.E2E@FusionOne.test  ", "", "", ""); err != nil {
		t.Fatalf("provision: %v", err)
	}
	if len(mailer.Deliveries) != 1 || mailer.Deliveries[0].To != inviteeEmail {
		t.Fatalf("provision email must go to the canonical address, got %+v", mailer.Deliveries)
	}
	requireSetupURL(t, mailer.Deliveries[0])
	inviteeID := userIDByEmail(t, pool, inviteeEmail)

	users, err := service.List(ctx, ownerID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	inviteeListed := false
	for _, u := range users {
		if u.ID == inviteeID {
			inviteeListed = true
			if u.Role == nil || *u.Role != "user" || u.HasPassword {
				t.Fatalf("invitee must list as a passwordless 'user', got %+v", u)
			}
		}
	}
	if !inviteeListed {
		t.Fatal("invitee missing from the user list")
	}

	// 2. One account per email — duplicates get a clear conflict.
	if err := service.Provision(ctx, ownerID, inviteeEmail, "", "", ""); !apperrors.Is(err, "USER_ALREADY_EXISTS") {
		t.Fatalf("duplicate invite must be USER_ALREADY_EXISTS, got %v", err)
	}

	// 3. Invalid input is rejected before any database write.
	if err := service.Provision(ctx, ownerID, "not-an-email", "", "", ""); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("invalid invite email must be API_REQUEST_INVALID, got %v", err)
	}

	// 4. A staff actor is denied by the PostgreSQL second challenge.
	if err := service.Provision(ctx, staffID, "someone.e2e@fusionone.test", "", "", ""); !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("staff invite must hit the permission guard, got %v", err)
	}
	if err := service.Remove(ctx, staffID, inviteeID); !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("staff remove must hit the permission guard, got %v", err)
	}

	// 5. The owner account is never a managed target, and self-removal
	//    is rejected before any database write.
	if err := service.ResendInvite(ctx, ownerID, ownerID); !apperrors.Is(err, "USER_ACTION_INVALID") {
		t.Fatalf("owner resend target must be rejected, got %v", err)
	}
	if err := service.Remove(ctx, ownerID, ownerID); !apperrors.Is(err, "USER_ACTION_INVALID") {
		t.Fatalf("self removal must be rejected, got %v", err)
	}
	if err := service.Remove(ctx, ownerID, "not-a-uuid"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("malformed id must be API_REQUEST_INVALID, got %v", err)
	}
	if err := service.Remove(ctx, ownerID, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "USER_NOT_FOUND") {
		t.Fatalf("unknown target must be USER_NOT_FOUND, got %v", err)
	}

	// 6. Resend on an activated user is rejected — the staff fixture
	//    carries a (fixture-planted) password here, restored after.
	if _, err := pool.Exec(ctx, `
                UPDATE public.users
                   SET password_hash = 'argon2id$v=19$m=65536,t=2,p=2$0123456789abcdef$0123456789abcdef',
                       password_algo = 'argon2id', password_updated_at = now()
                 WHERE id = $1`, staffID); err != nil {
		t.Fatalf("plant staff password: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `
                        UPDATE public.users
                           SET password_hash = NULL, password_algo = NULL, password_updated_at = NULL
                         WHERE id = $1`, staffID)
	})
	if err := service.ResendInvite(ctx, ownerID, staffID); !apperrors.Is(err, "USER_ACTION_INVALID") {
		t.Fatalf("activated resend must be rejected, got %v", err)
	}

	// 7. Resend on the pending invitee re-sends the account-setup
	//    notification (static route, no token — nothing to supersede).
	mailer.Deliveries = nil
	if err := service.ResendInvite(ctx, ownerID, inviteeID); err != nil {
		t.Fatalf("resend: %v", err)
	}
	if len(mailer.Deliveries) != 1 || mailer.Deliveries[0].To != inviteeEmail {
		t.Fatalf("resend email must go to the invitee, got %+v", mailer.Deliveries)
	}
	requireSetupURL(t, mailer.Deliveries[0])

	// 8. Removal deletes the account; sessions and tokens cascade.
	if _, err := pool.Exec(ctx, `
                INSERT INTO public.app_sessions (id, user_id, token_digest, expires_at)
                VALUES (gen_random_uuid(), $1, 'invitee-session-digest', now() + interval '1 day')`,
		inviteeID); err != nil {
		t.Fatalf("plant invitee session: %v", err)
	}
	if err := service.Remove(ctx, ownerID, inviteeID); err != nil {
		t.Fatalf("remove: %v", err)
	}
	var remaining int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.users WHERE id = $1`, inviteeID).Scan(&remaining); err != nil {
		t.Fatalf("count removed: %v", err)
	}
	if remaining != 0 {
		t.Fatal("removed user must be gone")
	}
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.app_sessions WHERE token_digest = 'invitee-session-digest'`).Scan(&remaining); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	if remaining != 0 {
		t.Fatal("sessions must cascade with the removed user")
	}
	// 9. The invitation lifecycle left its audit trail.
	var auditCount int
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.audit_events
                 WHERE action IN ('user.provisioned', 'user.invitation_resent', 'user.removed')
                   AND actor_user_id = $1`, ownerID).Scan(&auditCount); err != nil {
		t.Fatalf("audit query: %v", err)
	}
	if auditCount < 3 {
		t.Fatalf("expected the invitation lifecycle audit trail, got %d events", auditCount)
	}
}
