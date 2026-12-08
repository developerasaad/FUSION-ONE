// Copyright (c) 2026 developerasaad
// All rights reserved.

// Centralized account access state: the ONE backend-derived readiness
// model every authentication surface (login routing, onboarding, preauth
// status, admin provisioning display) consumes. The rules are NEVER
// duplicated in handlers or React pages.
//
// Invariants (the email-only mandate):
//   - Email is the ONLY identity and the ONLY verification authority.
//   - A full application session requires: password + VERIFIED email +
//     active status + a valid application role. Phone numbers are
//     ordinary profile text — they never participate in readiness,
//     verification, recovery, or authorization.
//   - A ready account is one the caller proved ownership of the exact
//     email for (a previously verified email never authorizes an
//     unrelated caller — the transaction-scoped proof governs onboarding).
package authentication

import "time"

// AccountAccessState is the backend-derived account readiness class.
type AccountAccessState string

const (
	// StateEmailVerificationRequired: the account's email is not verified
	// yet — the mandatory identity proof is missing (no application
	// session, regardless of any other state).
	StateEmailVerificationRequired AccountAccessState = "email_verification_required"

	// StatePasswordSetupRequired: the email is verified, but no password
	// exists yet — the first password may be created only through a
	// transaction that carries a caller-bound email-ownership proof.
	StatePasswordSetupRequired AccountAccessState = "password_setup_required"

	// StateAppAccessRequired: verified email + password + active, but the
	// account has no valid application role — never misreported as merely
	// awaiting email verification.
	StateAppAccessRequired AccountAccessState = "app_access_required"

	// StateReady: password + verified email + active + role.
	StateReady AccountAccessState = "ready"

	// StateBlocked: the account is blocked (terminal).
	StateBlocked AccountAccessState = "blocked"
)

// AccountIdentity is the verified-state snapshot the access state derives
// from (one read of the user row). PasswordUpdatedAt is credential
// lifecycle evidence (login-proof freshness revalidation) — it never
// participates in the access-state derivation.
type AccountIdentity struct {
	Email             string
	EmailVerified     bool
	HasPassword       bool
	Status            string // active | blocked
	Role              string // "" when unprovisioned
	PasswordUpdatedAt *time.Time
}

// DeriveAccountState computes the account access state. The rules live
// HERE only. A role-less (unprovisioned) account is reported as
// app-access-required — never as "awaiting email verification" — and a
// password-less account with an unverified email reports email
// verification first (the proof comes before the password step).
func DeriveAccountState(id AccountIdentity) AccountAccessState {
	switch {
	case id.Status != "active":
		return StateBlocked
	case id.Role == "":
		return StateAppAccessRequired
	case !id.EmailVerified:
		return StateEmailVerificationRequired
	case !id.HasPassword:
		return StatePasswordSetupRequired
	default:
		return StateReady
	}
}

// CanSignInMFA reports whether the account may start the login-MFA flow
// (ready accounts only; other states route into onboarding or terminal
// pages).
func CanSignInMFA(state AccountAccessState) bool {
	return state == StateReady
}

// OnboardingNextStep names the next onboarding action for the state.
func OnboardingNextStep(state AccountAccessState) string {
	switch state {
	case StateEmailVerificationRequired:
		return "verify_email"
	case StatePasswordSetupRequired:
		return "create_password"
	case StateAppAccessRequired:
		return "no_access"
	case StateReady:
		return "complete"
	default:
		return "" // blocked and unknown: no next step
	}
}
