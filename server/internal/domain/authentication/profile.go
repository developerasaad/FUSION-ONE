// Copyright (c) 2026 developerasaad
// All rights reserved.

// Self-service profile — the signed-in user's display name. The reference
// browser wrote its own users.display_name row directly (own-row RLS);
// the cutover frontend uses this session-gated endpoint. The own-row scope
// is anchored to the transaction-local identity (app.user_id), never to a
// caller-supplied id.
package authentication

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// displayNameMaxLength mirrors the users display_name contract.
const displayNameMaxLength = 80

// UpdateDisplayName trims and stores the caller's display name, returning
// the refreshed principal.
func (s *Service) UpdateDisplayName(ctx context.Context, userID, rawName string) (*Principal, error) {
	name := strings.TrimSpace(rawName)
	if name == "" {
		return nil, apperrors.RequestInvalid().WithMessage("Please enter your name.")
	}
	if len(name) > displayNameMaxLength {
		return nil, apperrors.RequestInvalid().WithMessage("Names are limited to 80 characters.")
	}

	err := s.pool.WithUserTransaction(ctx, userID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE public.users SET display_name = $1
			 WHERE id = current_setting('app.user_id')::uuid`, name)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return apperrors.InternalError().WithMessage("Your account could not be updated.")
		}
		return nil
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
