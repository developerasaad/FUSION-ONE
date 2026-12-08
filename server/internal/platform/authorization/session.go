// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package authorization owns server-side session authentication and the
// permission model. Sessions are opaque cryptographically random tokens;
// only their SHA-256 digest is stored. Every authenticated request
// re-resolves the session, the user, and any required permission live from
// PostgreSQL in ONE round trip, so revoked, expired, disabled, or
// deprovisioned users lose access immediately even with a still-valid
// cookie — nothing is ever cached across requests.
//
// A valid interactive application session was created through password +
// OTP MFA. MFA provenance (auth method, channel, verification time) is an
// unconditional part of session validity: a row without provenance never
// validates — there is no mode in which a password-only session exists.
package authorization

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// SessionLifetime is how long a session stays valid from creation.
const SessionLifetime = 30 * 24 * time.Hour

// Session is a validated session with its owning user.
type Session struct {
	ID        string
	UserID    string
	ExpiresAt time.Time
}

// User is the authenticated application user resolved live per request.
type User struct {
	ID          string
	Email       string
	DisplayName *string
	Role        string // 'owner' | 'user' (never NULL for an authenticated user)
}

// SessionService creates and validates sessions against PostgreSQL.
type SessionService struct {
	pool Pool
	now  func() time.Time
}

// Pool is the database surface the service needs (satisfied by
// *pgxpool.Pool).
type Pool interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// NewSessionService creates the session service.
func NewSessionService(pool Pool) *SessionService {
	return &SessionService{pool: pool, now: time.Now}
}

// Provenance is a session's authentication provenance: every live session
// was created through password + OTP MFA. RecentVerificationAt is the
// server-authoritative proof-of-identity timestamp — login MFA
// initializes it and a later identity verification refreshes it; the
// centralized recent-verification window governs sensitive security
// operations (never the browser).
type Provenance struct {
	AuthMethod           string     // "password_mfa"
	MFAChannel           string     // "email" | "whatsapp" (diagnostics/audit only — authorization never depends on it)
	MFAVerifiedAt        *time.Time // when the login OTP was verified
	RecentVerificationAt *time.Time // the most recent proof of identity (login MFA or later identity verification)
}

// generateSessionToken returns (rawToken, digest). The raw token exists
// only in the browser cookie; the digest is the only stored form.
func generateSessionToken() (string, string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	raw := hex.EncodeToString(buf)
	return raw, digest(raw), nil
}

func digest(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}

// Create starts a new session for the user, carrying the session's
// authentication provenance (the password + OTP MFA method and channel
// that minted it), and returns the raw cookie token. Provenance is not
// optional: there is no session-creation path without it.
func (s *SessionService) Create(ctx context.Context, userID, ip, userAgent, authMethod, mfaChannel string) (string, *Session, error) {
	if authMethod == "" || mfaChannel == "" {
		return "", nil, apperrors.InternalError().WithDetail("reason", "session provenance is required")
	}
	raw, dig, err := generateSessionToken()
	if err != nil {
		return "", nil, apperrors.InternalError().WithCause(err)
	}
	now := s.now()
	expires := now.Add(SessionLifetime)

	var sessionID string
	err = s.pool.QueryRow(ctx, `
                INSERT INTO public.app_sessions (user_id, token_digest, expires_at, created_by_ip, user_agent, auth_method, mfa_channel, mfa_verified_at, recent_verification_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
                RETURNING id`,
		userID, dig, expires, ip, userAgent, authMethod, mfaChannel).Scan(&sessionID)
	if err != nil {
		return "", nil, apperrors.InternalError().WithCause(err)
	}
	return raw, &Session{ID: sessionID, UserID: userID, ExpiresAt: expires}, nil
}

// CreateTx is the transaction-aware creation: the session row is inserted
// INSIDE the caller's open database transaction so the proof consumption
// that authorizes the session and the session creation commit atomically
// (the caller rolls both back or commits both). The same provenance
// contract as Create applies.
func (s *SessionService) CreateTx(ctx context.Context, tx pgx.Tx, userID, ip, userAgent, authMethod, mfaChannel string) (raw string, sessionID string, err error) {
	if authMethod == "" || mfaChannel == "" {
		return "", "", apperrors.InternalError().WithDetail("reason", "session provenance is required")
	}
	raw, dig, err := generateSessionToken()
	if err != nil {
		return "", "", apperrors.InternalError().WithCause(err)
	}
	expires := s.now().Add(SessionLifetime)
	if err := tx.QueryRow(ctx, `
                INSERT INTO public.app_sessions (user_id, token_digest, expires_at, created_by_ip, user_agent, auth_method, mfa_channel, mfa_verified_at, recent_verification_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
                RETURNING id`,
		userID, dig, expires, ip, userAgent, authMethod, mfaChannel).Scan(&sessionID); err != nil {
		return "", "", apperrors.InternalError().WithCause(err)
	}
	return raw, sessionID, nil
}

// Validate resolves a raw session token to a live session and user in a
// single database round trip (session validation plus the throttled
// last_seen_at activity write, folded into one statement). A revoked,
// expired, disabled, deprovisioned, or provenance-less session fails
// closed with a uniform 401.
func (s *SessionService) Validate(ctx context.Context, rawToken string) (*Session, *User, error) {
	sess, user, _, err := s.resolve(ctx, rawToken, "")
	return sess, user, err
}

// ValidateWithProvenance is Validate plus the session's authentication
// provenance (step-up and Security Center surfaces).
func (s *SessionService) ValidateWithProvenance(ctx context.Context, rawToken string) (*Session, *User, *Provenance, error) {
	return s.resolve(ctx, rawToken, "")
}

// ValidateWithPermission is Validate plus live permission resolution from
// role_permissions, still in the same single round trip. It fails with
// ErrPermissionDenied when the user's role does not carry the permission.
// The permission is resolved from PostgreSQL on every call, never cached.
func (s *SessionService) ValidateWithPermission(ctx context.Context, rawToken, permission string) (*Session, *User, error) {
	sess, user, _, err := s.resolve(ctx, rawToken, permission)
	return sess, user, err
}

// resolve is the auth fast path: ONE statement performs everything an
// authenticated request needs.
//
//   - the main query joins the session row (by token digest) with its user
//     and rejects revoked, expired, disabled, and unprovisioned (role-less)
//     states — live, per request;
//   - the session's MFA provenance is part of validity: a row without
//     provenance (never produced by the runtime; at most a historical
//     pre-cutover row) fails closed like any other invalid session;
//   - the permission EXISTS resolves from role_permissions in the same
//     snapshot (a NULL parameter matches no permission key);
//   - the activity CTE advances last_seen_at — at most once a minute, as
//     before — only for sessions that validate, folded onto the same
//     connection and committed atomically with the read.
//
// All security semantics are unchanged: every value is re-resolved from
// PostgreSQL on every request.
func (s *SessionService) resolve(ctx context.Context, rawToken, permission string) (*Session, *User, *Provenance, error) {
	if rawToken == "" {
		return nil, nil, nil, ErrUnauthenticated()
	}
	var perm any // NULL when no permission is requested: matches no key
	if permission != "" {
		perm = permission
	}

	var (
		sess           Session
		user           User
		allowed        bool
		authMethod     *string
		mfaChannel     *string
		mfaVerified    *time.Time
		recentVerified *time.Time
	)
	err := s.pool.QueryRow(ctx, `
                WITH activity AS (
                        UPDATE public.app_sessions AS s
                           SET last_seen_at = now()
                          FROM public.users AS u
                         WHERE s.token_digest = $1
                           AND u.id = s.user_id
                           AND u.status = 'active'
                           AND u.user_type IS NOT NULL
                           AND s.revoked_at IS NULL
                           AND s.expires_at > now()
                           AND s.auth_method IS NOT NULL
                           AND s.last_seen_at < now() - interval '1 minute'
                        RETURNING s.id
                )
                SELECT s.id, s.expires_at,
                       u.id, u.email, u.display_name, u.user_type,
                       s.auth_method, s.mfa_channel, s.mfa_verified_at, s.recent_verification_at,
                       EXISTS (
                               SELECT 1
                                 FROM public.role_permissions rp
                                 JOIN public.permissions p ON p.key = rp.permission_key
                                WHERE rp.role_key = u.user_type
                                  AND p.key = $2
                       ) AS allowed
                  FROM public.app_sessions s
                  JOIN public.users u ON u.id = s.user_id
                 WHERE s.token_digest = $1
                   AND s.revoked_at IS NULL
                   AND s.expires_at > now()
                   AND s.auth_method IS NOT NULL
                   AND s.mfa_channel IS NOT NULL
                   AND u.status = 'active'
                   AND u.user_type IS NOT NULL`,
		digest(rawToken), perm).Scan(
		&sess.ID, &sess.ExpiresAt,
		&user.ID, &user.Email, &user.DisplayName, &user.Role,
		&authMethod, &mfaChannel, &mfaVerified, &recentVerified,
		&allowed)
	if errors.Is(err, pgx.ErrNoRows) {
		// Unknown token, or revoked/expired/disabled/unprovisioned/
		// provenance-less state: every rejection is the same uniform
		// fail-closed 401.
		return nil, nil, nil, ErrUnauthenticated()
	}
	if err != nil {
		return nil, nil, nil, apperrors.InternalError().WithCause(err)
	}
	if authMethod == nil || mfaChannel == nil {
		// Unreachable (the WHERE clause requires both); kept as a
		// fail-closed backstop rather than a silent pass.
		return nil, nil, nil, ErrUnauthenticated()
	}
	provenance := &Provenance{
		AuthMethod:           *authMethod,
		MFAChannel:           *mfaChannel,
		MFAVerifiedAt:        mfaVerified,
		RecentVerificationAt: recentVerified,
	}
	if permission != "" && !allowed {
		return nil, nil, nil, ErrPermissionDenied()
	}
	return &sess, &user, provenance, nil
}

// Revoke terminates one session by its id (idempotent).
func (s *SessionService) Revoke(ctx context.Context, sessionID, reason string) error {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.app_sessions
                   SET revoked_at = now(), revoked_reason = $2
                 WHERE id = $1 AND revoked_at IS NULL`,
		sessionID, reason)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	return nil
}

// MarkRecentVerification refreshes a live session's proof of identity
// (the recent-verification window's trusted timestamp). The refresh is
// scoped to the one session that completed the identity verification —
// a verification in one session never refreshes another session's
// window.
func (s *SessionService) MarkRecentVerification(ctx context.Context, sessionID string) error {
	tag, err := s.pool.Exec(ctx, `
                UPDATE public.app_sessions
                   SET recent_verification_at = now()
                 WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()`,
		sessionID)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	if tag.RowsAffected() != 1 {
		return apperrors.InternalError().WithDetail("reason", "session row not updated")
	}
	return nil
}

// RevokeAllForUser terminates every active session of the user.
func (s *SessionService) RevokeAllForUser(ctx context.Context, userID, reason string) error {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.app_sessions
                   SET revoked_at = now(), revoked_reason = $2
                 WHERE user_id = $1 AND revoked_at IS NULL`,
		userID, reason)
	if err != nil {
		return apperrors.InternalError().WithCause(err)
	}
	return nil
}

// ErrUnauthenticated is the canonical 401 for missing/invalid sessions.
func ErrUnauthenticated() *apperrors.Error {
	return apperrors.New("API_AUTH_REQUIRED", 401, apperrors.CategoryAuthentication,
		"Sign in to continue.")
}

// ErrPermissionDenied is the canonical 403 for a valid session whose role
// does not carry the required permission.
func ErrPermissionDenied() *apperrors.Error {
	return apperrors.New("API_PERMISSION_DENIED", 403, apperrors.CategoryAuthorization,
		"You do not have permission to perform this action.")
}
