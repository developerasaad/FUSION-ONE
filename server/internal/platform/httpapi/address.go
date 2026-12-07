// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"fmt"

	"fusionone.com/server/internal/platform/config"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// httpAddr renders the bind address.
func httpAddr(cfg *config.Config) string {
	return fmt.Sprintf("%s:%d", cfg.HTTPHost, cfg.HTTPPort)
}

// notFoundAPI is the API-surface not-found error.
func notFoundAPI() *apperrors.Error {
	return apperrors.NotFound().WithMessage("The requested API resource was not found.")
}
