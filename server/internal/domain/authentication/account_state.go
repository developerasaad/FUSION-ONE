// Copyright (c) 2026 developerasaad
// All rights reserved.

// Centralized account access state: the ONE backend-derived readiness
// model every authentication surface (login routing, onboarding, preauth
// status, admin provisioning display) consumes. The rules are NEVER
// duplicated in handlers or React pages.
//
// Invariants (mandate):
//   - Email is mandatory; phone is optional.
//   - A full application session requires: password + VERIFIED email +
//     active status + a valid role. Phone verification is optional.
//   - The first password may be created only after at least one
//     configured contact is verified.
//   - A verified phone alone (email unverified) leaves the account
//     onboarding-only: no application session, no business data.
package authentication

// AccountAccessState is the backend-derived account readiness class.
type AccountAccessState string

const (
	// StateContactVerificationRequired: no configured contact is verified
	// yet (onboarding start — the user must verify a contact first;
	// password creation is forbidden).
	StateContactVerificationRequired AccountAccessState = "contact_verification_required"

	// StatePasswordSetupRequired: at least one contact verified, but no
	// password exists yet.
	StatePasswordSetupRequired AccountAccessState = "password_setup_required"

	// StateEmailVerificationRequired: password exists and at least one
	// contact is verified, but the MANDATORY email is not verified →
	// onboarding-only (no application session).
	StateEmailVerificationRequired AccountAccessState = "email_verification_required"

	// StateReady: password + verified email + active + role.
	StateReady AccountAccessState = "ready"

	// StateBlocked: the account is blocked (terminal).
	StateBlocked AccountAccessState = "blocked"
)

// AccountIdentity is the verified-state snapshot the access state derives
// from (one read of the user row).
type AccountIdentity struct {
	Email         string
	EmailVerified bool
	HasPassword   bool
	PhoneNumber   string // canonical E.164 or ""
	PhoneVerified bool
	Status        string // active | blocked
	Role          string // "" when unprovisioned
	PreferredMFA  string // "" | email | whatsapp
}

// DeriveAccountState computes the account access state. The rules live
// HERE only.
func DeriveAccountState(id AccountIdentity) AccountAccessState {
	anyContactVerified := id.EmailVerified || (id.PhoneNumber != "" && id.PhoneVerified)
	switch {
	case id.Status != "active":
		return StateBlocked
	case !anyContactVerified:
		// Onboarding start: verify a contact before anything else. Note
		// the mandatory-email rule below still governs sessions.
		return StateContactVerificationRequired
	case !id.HasPassword:
		return StatePasswordSetupRequired
	case !id.EmailVerified:
		// Password exists + a contact is verified (phone-first
		// onboarding) but the MANDATORY email is unverified → the user
		// may postpone, but receives no application session.
		return StateEmailVerificationRequired
	case id.Role == "":
		// Verified email + password + active, but no role: no application
		// access (the pre-Auth-V2 APP_ACCESS_REQUIRED case).
		return StateEmailVerificationRequired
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

// MayCreatePassword reports whether initial password creation is allowed
// (requires at least one VERIFIED contact — enforced here, not in React).
func MayCreatePassword(id AccountIdentity) bool {
	return id.EmailVerified || (id.PhoneNumber != "" && id.PhoneVerified)
}

// OnboardingNextStep names the next onboarding action for the state.
func OnboardingNextStep(state AccountAccessState) string {
	switch state {
	case StateContactVerificationRequired:
		return "verify_contact"
	case StatePasswordSetupRequired:
		return "create_password"
	case StateEmailVerificationRequired:
		return "verify_email"
	default:
		return "complete"
	}
}

// MFAChannels lists the VERIFIED channels an account may be challenged
// on, in preference order (the user's valid preference first, then
// verified WhatsApp, then verified email — a ready account always has the
// email fallback).
func MFAChannels(id AccountIdentity) []string {
	channels := make([]string, 0, 2)
	add := func(c string) {
		for _, existing := range channels {
			if existing == c {
				return
			}
		}
		channels = append(channels, c)
	}
	whatsapp := id.PhoneNumber != "" && id.PhoneVerified
	switch id.PreferredMFA {
	case "whatsapp":
		if whatsapp {
			add("whatsapp")
		}
		add("email")
	case "email":
		add("email")
		if whatsapp {
			add("whatsapp")
		}
	default:
		if whatsapp {
			add("whatsapp")
		}
		add("email")
	}
	return channels
}
