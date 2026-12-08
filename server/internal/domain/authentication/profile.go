// Copyright (c) 2026 developerasaad
// All rights reserved.

// Self-service profile — the signed-in user's ORDINARY profile fields:
// display name and the optional phone number (plain text, no verification
// semantics, no OTP requirements). Editing ordinary profile information
// requires a valid authenticated session — never a recent-verification
// OTP (sensitive operations like email replacement or password change
// keep their own step-up gates). The own-row scope is anchored to the
// transaction-local identity (app.user_id), never to a caller-supplied
// id — a second-line guard against wrong-row mutations. Email identity,
// verification state, password, role and account status are not
// parameters of this capability at all.
package authentication

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// displayNameMaxLength mirrors the users display_name contract.
const displayNameMaxLength = 80

// phoneNumberMaxLength is the ordinary profile phone contract (mirrors
// the users_phone_profile_shape database constraint).
const phoneNumberMaxLength = 32

// noControlChars rejects control characters in ordinary profile text.
func noControlChars(v string) bool {
	return strings.IndexFunc(v, func(r rune) bool {
		return r < 0x20 || r == 0x7f
	}) == -1
}

// normalizeProfilePhone validates an ordinary profile phone value:
// optional plain text, at most 32 characters, no control characters.
// An empty/whitespace-only value means CLEAR (stored as NULL); a
// non-empty value is trimmed and stored as text. Duplicates across
// accounts are allowed — phone numbers have no uniqueness semantics.
func normalizeProfilePhone(raw string) (value *string, err error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil // explicit clear → NULL
	}
	if len(trimmed) > phoneNumberMaxLength {
		return nil, apperrors.RequestInvalid().WithMessage("Phone numbers are limited to 32 characters.")
	}
	if !noControlChars(trimmed) {
		return nil, apperrors.RequestInvalid().WithMessage("Phone numbers cannot contain control characters.")
	}
	return &trimmed, nil
}

// UpdateOwnProfile edits the caller's ordinary profile fields. An OMITTED
// field (nil pointer) keeps its stored value — a display-name update
// never erases the phone number; an explicit empty phone clears it to
// NULL. The refreshed principal is returned.
func (s *Service) UpdateOwnProfile(ctx context.Context, userID string, displayName *string, phoneNumber *string) (*Principal, error) {
	var name string
	if displayName != nil {
		name = strings.TrimSpace(*displayName)
		if name == "" {
			return nil, apperrors.RequestInvalid().WithMessage("Please enter your name.")
		}
		if len(name) > displayNameMaxLength {
			return nil, apperrors.RequestInvalid().WithMessage("Names are limited to 80 characters.")
		}
	}
	var phone *string
	if phoneNumber != nil {
		var err error
		phone, err = normalizeProfilePhone(*phoneNumber)
		if err != nil {
			return nil, err
		}
	}

	err := s.pool.WithUserTransaction(ctx, userID, func(tx pgx.Tx) error {
		if displayName != nil && phoneNumber != nil {
			_, err := tx.Exec(ctx, `
				UPDATE public.users SET display_name = $1, phone_number = $2
				 WHERE id = current_setting('app.user_id')::uuid`, name, phone)
			return err
		}
		if displayName != nil {
			_, err := tx.Exec(ctx, `
				UPDATE public.users SET display_name = $1
				 WHERE id = current_setting('app.user_id')::uuid`, name)
			return err
		}
		_, err := tx.Exec(ctx, `
			UPDATE public.users SET phone_number = $1
			 WHERE id = current_setting('app.user_id')::uuid`, phone)
		return err
	})
	if err != nil {
		if apperrors.As(err) != nil {
			return nil, err
		}
		return nil, apperrors.InternalError().WithCause(err).WithMessage("Your account could not be updated.")
	}

	user, err := s.loadUserByID(ctx, userID)
	if err != nil {
		return nil, err
	}
	if user == nil {
		return nil, invalidCredentials()
	}
	role := ""
	if user.Role != nil {
		role = *user.Role
	}
	return &Principal{ID: user.ID, Email: user.Email, DisplayName: user.DisplayName, Role: role}, nil
}
