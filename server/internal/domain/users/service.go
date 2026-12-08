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
	pool *database.Pool
	mail email.Sender
}

// NewService creates the user management service (the canonical email
// sender; no application origin — the link-free template contracts
// carry no URLs anywhere).
func NewService(pool *database.Pool, mail email.Sender) *Service {
	return &Service{pool: pool, mail: mail}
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
                       u.phone_number, u.created_at,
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
			&u.HasPassword, &u.EmailVerified, &u.PhoneNumber,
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
		// The blocked account's outstanding authentication transactions
		// are cancelled in the SAME transaction — no in-flight OTP proof
		// (login, recovery, onboarding continuation) outlives the block.
		_, err = tx.Exec(ctx, `
                        UPDATE public.auth_transactions
                           SET cancelled_at = now(), completion_reason = 'account_blocked', updated_at = now()
                         WHERE user_id = $1 AND completed_at IS NULL AND cancelled_at IS NULL`, targetID)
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
	// identity — never a retry of an earlier send). The link-free
	// published template owns the presentation.
	intent, intentErr := email.NewPasswordResetNotification(emailAddr, s.newDeliveryIdentity())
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
// email verification; the notification email tells the recipient an
// account was created and to open FUSION ONE to complete verification
// and password setup (the link-free template owns the wording). One
// account per email: duplicates get a clear conflict, never a silent
// re-provision (a lost notification is recoverable through resend).
// The optional phone number is ORDINARY PROFILE TEXT: no normalization
// pipeline, no uniqueness, duplicates across accounts allowed.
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
	phone, err := normalizeProfilePhone(rawPhone)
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
// pending account: a managed user whose account is NOT READY — no
// verified email or no password yet (the ACTUAL readiness gate, including
// legacy accounts with a password but an unverified email). No tokens
// are involved; the link-free template carries the instructions.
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
		if target.EmailVerified && target.PasswordSet {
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
	ID            string
	Email         string
	EmailVerified bool
	PasswordSet   bool
}

// loadManagedUser resolves the target of a provisioning-lifecycle action.
// Only managed users (user_type 'user') can ever be targeted: the owner
// account manages, it is never managed (the reference contract); NULL-role
// or missing rows are not provisioned users and fail closed.
func loadManagedUser(tx pgx.Tx, ctx context.Context, targetID string) (*managedUser, error) {
	var u managedUser
	var role *string
	err := tx.QueryRow(ctx, `
                SELECT id::text, email, user_type, (email_verified_at IS NOT NULL), (password_hash IS NOT NULL)
                  FROM public.users
                 WHERE id = $1`, targetID).
		Scan(&u.ID, &u.Email, &role, &u.EmailVerified, &u.PasswordSet)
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

// sendAccountSetupNotification delivers the account-setup pointer through
// the published link-free account-setup / account-setup-reminder templates
// (no URLs, no tokens — the published template carries the instruction to
// open FUSION ONE and complete email verification and password setup).
// Delivery failures surface to the operator; the committed user mutation
// is NEVER falsely implied to have rolled back.
func (s *Service) sendAccountSetupNotification(ctx context.Context, emailAddr string, reminder bool) error {
	var (
		intent email.Delivery
		err    error
	)
	if reminder {
		intent, err = email.NewAccountSetupReminder(emailAddr, s.newDeliveryIdentity())
	} else {
		intent, err = email.NewAccountSetup(emailAddr, s.newDeliveryIdentity())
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

// normalizeProfilePhone validates an OPTIONAL ordinary profile phone
// value: plain text, at most 32 characters, no control characters, empty
// stays empty (phone is optional; duplicates across accounts are
// allowed — there is no uniqueness semantic).
func normalizeProfilePhone(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	if len(value) > 32 {
		return "", apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"Phone numbers are limited to 32 characters.")
	}
	if strings.IndexFunc(value, func(r rune) bool { return r < 0x20 || r == 0x7f }) != -1 {
		return "", apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation,
			"Phone numbers cannot contain control characters.")
	}
	return value, nil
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
