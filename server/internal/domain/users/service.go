// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package users owns user management: listing, blocking, role changes,
// administrative password-reset notifications, and the provisioning
// lifecycle (provision, resend, remove). Authorization is enforced twice —
// by the Go permission middleware (first challenge) and by
// private.require_app_permission inside the same transaction, resolving
// the actor from the transaction-local app.user_id (second challenge).
// This package is the ONLY authority that inserts public.users rows:
// authentication activates existing provisioned users and never creates
// accounts.
package users

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/domain/alerts"
	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/platform/audit"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// Service implements user management.
type Service struct {
	pool      *database.Pool
	mail      email.Sender
	appOrigin string
}

// NewService creates the user management service.
func NewService(pool *database.Pool, mail email.Sender, appOrigin string) *Service {
	return &Service{pool: pool, mail: mail, appOrigin: appOrigin}
}

// Record is the user list item.
type Record struct {
	ID            string     `json:"id"`
	Email         string     `json:"email"`
	DisplayName   *string    `json:"displayName"`
	Role          *string    `json:"role"`
	Status        string     `json:"status"`
	HasPassword   bool       `json:"hasPassword"`
	EmailVerified bool       `json:"emailVerified"`
	PhoneNumber   *string    `json:"phoneNumber"`
	PhoneVerified bool       `json:"phoneVerified"`
	CreatedAt     time.Time  `json:"createdAt"`
	LastSignInAt  *time.Time `json:"lastSignInAt"`
}

// List returns every user, oldest first. lastSignInAt is the newest
// unrevoked session's creation time (the closest equivalent of the
// reference's auth.users last_sign_in_at).
func (s *Service) List(ctx context.Context, actorID string) ([]Record, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT u.id, u.email, u.display_name, u.user_type, u.status,
                       (u.password_hash IS NOT NULL),
                       (u.email_verified_at IS NOT NULL),
                       u.phone_number, (u.phone_verified_at IS NOT NULL),
                       u.created_at,
                       (SELECT max(a.created_at) FROM public.app_sessions a
                         WHERE a.user_id = u.id AND a.revoked_at IS NULL)
                  FROM public.users u
                 ORDER BY u.created_at, u.email`)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	users := make([]Record, 0)
	for rows.Next() {
		var u Record
		if err := rows.Scan(&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.Status,
			&u.HasPassword, &u.EmailVerified, &u.PhoneNumber, &u.PhoneVerified,
			&u.CreatedAt, &u.LastSignInAt); err != nil {
			return nil, internal(err)
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

// Disable blocks a user. Owners can never be blocked (database CHECK is the
// hard guard; the friendly error mirrors it).
func (s *Service) Disable(ctx context.Context, actorID, targetID string) error {
	if actorID == targetID {
		return actionInvalid("You cannot block your own account.")
	}
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "users.disable"); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.users SET status = 'blocked'
                         WHERE id = $1 AND status = 'active'`, targetID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return notFound()
		}
		// Live lockout: revoke every active session immediately.
		_, err = tx.Exec(ctx, `
                        UPDATE public.app_sessions SET revoked_at = now(), revoked_reason = 'user_disabled'
                         WHERE user_id = $1 AND revoked_at IS NULL`, targetID)
		if err != nil {
			return err
		}
		// Alert maintenance (0067): the blocked user's alert conditions
		// recompute -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, targetID); err != nil {
			return err
		}
		return audit.Record(tx, ctx, actorID, "user.disabled", "user", targetID, nil)
	})
	return mapDatabaseError(err, "This account cannot be blocked.")
}

// Enable unblocks a blocked user.
func (s *Service) Enable(ctx context.Context, actorID, targetID string) error {
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "users.disable"); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.users SET status = 'active'
                         WHERE id = $1 AND status = 'blocked'`, targetID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return notFound()
		}
		// Alert maintenance (0067): the reactivated user's alert
		// conditions recompute -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, targetID); err != nil {
			return err
		}
		return audit.Record(tx, ctx, actorID, "user.enabled", "user", targetID, nil)
	})
	return mapDatabaseError(err, "This account cannot be unblocked.")
}

// ChangeRole assigns a new role. The never-zero-active-owners invariant is
// enforced by the database trigger; the friendly error mirrors it.
func (s *Service) ChangeRole(ctx context.Context, actorID, targetID, role string) error {
	if role != "owner" && role != "user" {
		return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"Role must be 'owner' or 'user'.")
	}
	if actorID == targetID {
		return actionInvalid("You cannot change your own role.")
	}
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "users.assign_role"); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.users SET user_type = $2
                         WHERE id = $1 AND user_type IS DISTINCT FROM $2`, targetID, role)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return notFound()
		}
		// Alert maintenance (0067): granting owner access is a sensitive
		// administrative change -- the oversight alert opens for a new
		// owner and resolves when the role leaves owner (critical,
		// owner-only visibility, administrator email on the new
		// occurrence) -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, targetID); err != nil {
			return err
		}
		if role == "owner" {
			if err := alerts.EnqueueOwnerGrantEmail(ctx, tx, targetID); err != nil {
				return err
			}
		}
		return audit.Record(tx, ctx, actorID, "user.role_changed", "user", targetID,
			map[string]string{"role": role})
	})
	return mapDatabaseError(err, "This role change is not allowed.")
}

// RequestPasswordReset notifies the target user that an administrator
// requested a password reset — the user completes it themselves through
// the OTP forgot-password flow (no token, no link secret).
func (s *Service) RequestPasswordReset(ctx context.Context, actorID, targetID string) error {
	var emailAddr string
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "users.update"); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
                        SELECT email FROM public.users WHERE id = $1 AND status = 'active'`,
			targetID).Scan(&emailAddr)
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound()
		}
		if err != nil {
			return err
		}
		return audit.Record(tx, ctx, actorID, "user.password_reset_requested", "user", targetID, nil)
	})
	if err != nil {
		return err
	}

	// Each notification is an INTENTIONAL new email (a fresh delivery
	// identity — never a retry of an earlier send).
	intent, intentErr := email.NewPasswordResetNotification(emailAddr, s.setupURL(), s.newDeliveryIdentity())
	if intentErr != nil {
		return intentErr
	}
	if _, err := s.mail.Send(ctx, intent); err != nil {
		// The audit trail already records the administrative intent; the
		// delivery failure is surfaced to the operator.
		return apperrors.New("EMAIL_DELIVERY_FAILED", 502, apperrors.CategoryDependency,
			"The notification email could not be sent.")
	}
	return nil
}

// requirePermission runs the PostgreSQL-side permission guard (second
// challenge) inside the transaction.
func requirePermission(tx pgx.Tx, ctx context.Context, permission string) error {
	_, err := tx.Exec(ctx, "SELECT private.require_app_permission($1)", permission)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "42501" {
			return apperrors.New("API_PERMISSION_DENIED", 403, apperrors.CategoryAuthorization,
				"You do not have permission to perform this action.")
		}
		return internal(err)
	}
	return nil
}

// ═══ Provisioning lifecycle ═════════════════════════════════════════════════

var (
	emailPattern = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	uuidPattern  = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

// Provision creates a managed user for onboarding — one system, no URL
// tokens of any kind. The user is created WITHOUT a password and WITHOUT
// email/phone verification timestamps; the notification email points at
// the STATIC /account-setup route where the user identifies themselves
// and proves their contact through the OTP flow. One account per email:
// duplicates get a clear conflict, never a silent re-provision (a lost
// notification is recoverable through resend).
//
// Database state and delivery are deliberately NOT one distributed
// transaction: the user + audit rows commit first, then the notification
// is attempted; a delivery failure surfaces to the operator while the
// provisioned account remains (fail-closed: no password, no session).
func (s *Service) Provision(ctx context.Context, actorID, rawEmail, rawPhone, role, displayName string) error {
	emailAddr, err := normalizeInviteEmail(rawEmail)
	if err != nil {
		return err
	}
	if role == "" {
		role = "user"
	}
	if role != "owner" && role != "user" {
		return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"Role must be 'owner' or 'user'.")
	}
	phone, err := normalizeProvisionPhone(rawPhone)
	if err != nil {
		return err
	}
	name := strings.TrimSpace(displayName)
	if len(name) > 120 {
		return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"Display name must be at most 120 characters.")
	}

	var userID string
	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "users.create"); err != nil {
			return err
		}
		var exists bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.users WHERE email = $1)`,
			emailAddr).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return alreadyExists()
		}
		if phone != "" {
			if err := tx.QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM public.users WHERE phone_number = $1)`,
				phone).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return phoneInUse()
			}
		}
		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.users (id, email, phone_number, display_name, user_type, status)
                        VALUES (gen_random_uuid(), $1, NULLIF($2, ''), NULLIF($3, ''), $4, 'active')
                        RETURNING id`, emailAddr, phone, name, role).Scan(&userID); err != nil {
			return mapDatabaseError(err, "This account cannot be created.")
		}
		details := map[string]string{"email": emailAddr, "role": role}
		if phone != "" {
			details["phone"] = phone
		}
		// Alert maintenance (0067): the provisioned account's
		// setup-pending eligibility registers (visible from provisioning
		// + 7 days; the administrator email is enqueued by the outbox's
		// due-work sweep when it becomes visible) -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, userID); err != nil {
			return err
		}
		return audit.Record(tx, ctx, actorID, "user.provisioned", "user", userID, details)
	})
	if err != nil {
		return err
	}

	// The notification email lives outside the audited transaction
	// (delivery is not transactional). A delivery failure is surfaced so
	// the operator can resend — the account exists and stays fail-closed
	// without a password.
	return s.sendAccountSetupNotification(ctx, emailAddr, false)
}

// ResendInvite re-sends the account-setup notification for a genuinely
// pending provisioning: a managed user who has not yet created a
// password. No tokens are involved — the notification points at the
// static account-setup route.
func (s *Service) ResendInvite(ctx context.Context, actorID, targetID string) error {
	if err := requireTargetID(targetID); err != nil {
		return err
	}

	var emailAddr string
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "users.update"); err != nil {
			return err
		}
		target, err := loadManagedUser(tx, ctx, targetID)
		if err != nil {
			return err
		}
		if target.PasswordSet {
			return actionInvalid("This user has already set up their account.")
		}
		emailAddr = target.Email
		return audit.Record(tx, ctx, actorID, "user.invitation_resent", "user", target.ID,
			map[string]string{"email": emailAddr})
	})
	if err != nil {
		return err
	}

	// The reminder is an INTENTIONAL new email (a fresh identity).
	return s.sendAccountSetupNotification(ctx, emailAddr, true)
}

// Remove permanently deletes a managed user's account. Shared business
// data is never tied to user lifecycle: sessions and tokens cascade with
// the row (immediate lockout), and closing-record authorship references
// null — managed users cannot close years (the owner-only operation).
func (s *Service) Remove(ctx context.Context, actorID, targetID string) error {
	if err := requireTargetID(targetID); err != nil {
		return err
	}
	if actorID == targetID {
		return actionInvalid("You cannot remove your own account.")
	}
	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "users.remove"); err != nil {
			return err
		}
		target, err := loadManagedUser(tx, ctx, targetID)
		if err != nil {
			return err
		}
		// The audit row is written first, inside the same
		// transaction (actor ≠ target, so the cascade below
		// cannot null it).
		if err := audit.Record(tx, ctx, actorID, "user.removed", "user", target.ID,
			map[string]string{"email": target.Email}); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM public.users WHERE id = $1`, targetID)
		if err != nil {
			return mapDatabaseError(err, "This user cannot be removed.")
		}
		if tag.RowsAffected() == 0 {
			return notFound()
		}

		// Alert maintenance (0067): the removed user's alert conditions
		// resolve (source deleted) -- same transaction. The user-state
		// rows cascade with the alert rows (FK ON DELETE CASCADE); the
		// delivery rows keep their audit trail (alert_id SET NULL).
		if _, err := tx.Exec(ctx, `SELECT private.maintain_user_alerts($1)`, targetID); err != nil {
			return err
		}
		return nil
	})
}

// managedUser is the resolved target of a provisioning-lifecycle action.
type managedUser struct {
	ID          string
	Email       string
	PasswordSet bool
}

// loadManagedUser resolves the target of a provisioning-lifecycle action.
// Only managed users (user_type 'user') can ever be targeted: the owner
// account manages, it is never managed (the reference contract); NULL-role
// or missing rows are not provisioned users and fail closed.
func loadManagedUser(tx pgx.Tx, ctx context.Context, targetID string) (*managedUser, error) {
	var u managedUser
	var role *string
	err := tx.QueryRow(ctx, `
                SELECT id::text, email, user_type, (password_hash IS NOT NULL)
                  FROM public.users
                 WHERE id = $1`, targetID).
		Scan(&u.ID, &u.Email, &role, &u.PasswordSet)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound()
	}
	if err != nil {
		return nil, err
	}
	if role != nil && *role == "owner" {
		return nil, actionInvalid("The owner account cannot be managed this way.")
	}
	if role == nil {
		return nil, notInvited()
	}
	return &u, nil
}

// sendAccountSetupNotification delivers the account-setup pointer (a
// STATIC route — no token, no secret in any URL) through the published
// account-setup / account-setup-reminder templates. Delivery failures
// surface to the operator; the committed user mutation is NEVER falsely
// implied to have rolled back.
func (s *Service) sendAccountSetupNotification(ctx context.Context, emailAddr string, reminder bool) error {
	var (
		intent email.Delivery
		err    error
	)
	if reminder {
		intent, err = email.NewAccountSetupReminder(emailAddr, s.setupURL(), s.newDeliveryIdentity())
	} else {
		intent, err = email.NewAccountSetup(emailAddr, s.setupURL(), s.newDeliveryIdentity())
	}
	if err != nil {
		return err
	}
	if _, err := s.mail.Send(ctx, intent); err != nil {
		return apperrors.New("EMAIL_DELIVERY_FAILED", 502, apperrors.CategoryDependency,
			"The notification email could not be sent.")
	}
	return nil
}

// setupURL is the STATIC /account-setup route on the configured
// application origin (never a tokenized URL).
func (s *Service) setupURL() string {
	base := s.appOrigin
	if base == "" {
		base = "http://localhost:3000"
	}
	return strings.TrimRight(base, "/") + "/account-setup"
}

// newDeliveryIdentity mints one fresh identity for an intentional new
// synchronous email (users-domain notifications are never automated
// retries of an earlier send).
func (s *Service) newDeliveryIdentity() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		// Degenerate randomness is a startup-class failure; the intent
		// validation path surfaces it to the operator.
		return ""
	}
	return "notify:" + hex.EncodeToString(buf)
}

// normalizeInviteEmail canonicalizes and validates a provisioning address
// (lower-trimmed, the same shape contract as the authentication flows).
func normalizeInviteEmail(raw string) (string, error) {
	emailAddr := strings.ToLower(strings.TrimSpace(raw))
	if emailAddr == "" || !emailPattern.MatchString(emailAddr) || len(emailAddr) > 320 {
		return "", apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"A valid email address is required.")
	}
	return emailAddr, nil
}

// requireTargetID rejects malformed ids before any database round trip.
func requireTargetID(raw string) error {
	if !uuidPattern.MatchString(raw) {
		return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"A valid user id is required.")
	}
	return nil
}

func notFound() error {
	return apperrors.New("USER_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This user does not exist.")
}

func actionInvalid(message string) error {
	return apperrors.New("USER_ACTION_INVALID", 409, apperrors.CategoryConflict, message)
}

func alreadyExists() error {
	return apperrors.New("USER_ALREADY_EXISTS", 409, apperrors.CategoryConflict,
		"An account with this email already exists.")
}

func phoneInUse() error {
	return apperrors.New("USER_PHONE_IN_USE", 409, apperrors.CategoryConflict,
		"An account with this phone number already exists.")
}

// normalizeProvisionPhone canonicalizes an optional provisioning phone to
// E.164 (10-digit Indian numbers gain the +91 market context, mirroring
// the authentication identifier rules). Empty stays empty (phone is
// optional).
func normalizeProvisionPhone(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	digits := digitsOf(value)
	switch {
	case strings.HasPrefix(value, "+") && len(digits) >= 8 && len(digits) <= 15:
		return "+" + digits, nil
	case len(digits) == 10:
		return "+91" + digits, nil
	default:
		return "", apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"Enter a valid phone number in international format (for example +919876543210).")
	}
}

func digitsOf(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func notInvited() error {
	return apperrors.New("USER_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This account has not been invited to FUSION ONE.")
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// mapDatabaseError converts constraint/trigger outcomes from the
// user-invariant guards into friendly errors.
func mapDatabaseError(err error, fallback string) error {
	if err == nil {
		return nil
	}
	if apperrors.Is(err, "API_PERMISSION_DENIED") || apperrors.Is(err, "USER_NOT_FOUND") ||
		apperrors.Is(err, "USER_ACTION_INVALID") || apperrors.Is(err, "API_REQUEST_INVALID") ||
		apperrors.Is(err, "USER_ALREADY_EXISTS") || apperrors.Is(err, "EMAIL_DELIVERY_FAILED") {
		return err
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23505": // unique violation — the uq_users_email race
			// (two concurrent invitations for one address)
			// collapses to the friendly conflict.
			return alreadyExists()
		case "23514": // CHECK violation — owner-never-blocked
			return actionInvalid(fallback)
		case "P0001": // RAISE from the never-zero-owners trigger
			if strings.Contains(pgErr.Message, "owner") {
				return actionInvalid("At least one active owner must remain.")
			}
			// Removing a user who once closed a financial year:
			// the closing rows' closed_by SET NULL update is
			// rejected by the immutable-closing write guard
			// (the same protection the reference had via the
			// FK cascade failing) — fail closed, friendly.
			if strings.Contains(pgErr.Message, "immutable") {
				return actionInvalid("This account closed a financial year — the closing audit trail requires it. Demote or block the account instead.")
			}
		}
	}
	return internal(err)
}
