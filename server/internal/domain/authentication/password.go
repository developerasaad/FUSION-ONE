// Copyright (c) 2026 developerasaad
// All rights reserved.

package authentication

import (
	"crypto/rand"
	"crypto/subtle"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// Argon2id parameters tuned for the small-VM production target.
// Benchmarked on the build sandbox (2026-10-30): 64 MiB / t=2 / p=2 ≈ 44 ms
// per hash on this host; a small shared-vCPU VM lands roughly 3–5× slower
// (~150–250 ms) — strong KDF cost with acceptable interactive login UX.
// Memory is kept at 64 MiB so a few concurrent verifications cannot
// exhaust the VM; hashingConcurrency additionally bounds them.
const (
	argon2Time    = 2
	argon2Memory  = 64 * 1024 // KiB → 64 MiB
	argon2Threads = 2
	argon2KeyLen  = 32
	argon2SaltLen = 16

	// hashingConcurrency caps simultaneous Argon2id derivations (each
	// peaks at ~64 MiB); queued callers wait briefly rather than exhausting
	// the VM under a login stampede.
	hashingConcurrency = 2
)

// hashingLimiter bounds concurrent Argon2id derivations.
var hashingLimiter = make(chan struct{}, hashingConcurrency)

func acquireHashingSlot() func() {
	hashingLimiter <- struct{}{}
	return func() { <-hashingLimiter }
}

// HashPassword derives the PHC-string Argon2id hash of the password:
//
//	argon2id$v=19$m=65536,t=2,p=2$<salt-hex>$<key-hex>
func HashPassword(password string) (string, error) {
	release := acquireHashingSlot()
	defer release()

	salt := make([]byte, argon2SaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key := argon2.IDKey([]byte(password), salt, argon2Time, argon2Memory, argon2Threads, argon2KeyLen)
	return fmt.Sprintf("argon2id$v=%d$m=%d,t=%d,p=%d$%x$%x",
		argon2.Version, argon2Memory, argon2Time, argon2Threads, salt, key), nil
}

// VerifyPassword reports whether the password matches the stored PHC hash.
// Malformed stored hashes fail closed.
func VerifyPassword(password, stored string) bool {
	release := acquireHashingSlot()
	defer release()

	params, salt, wantKey, err := decodePHC(stored)
	if err != nil {
		return false
	}
	gotKey := argon2.IDKey([]byte(password), salt, params.time, params.memory, params.threads, uint32(len(wantKey)))
	return subtle.ConstantTimeCompare(gotKey, wantKey) == 1
}

type phcParams struct {
	time    uint32
	memory  uint32
	threads uint8
}

// decodePHC parses the restricted PHC form this package produces (five
// $-separated fields; the format matches the users_password_shape CHECK).
func decodePHC(stored string) (phcParams, []byte, []byte, error) {
	parts := strings.Split(stored, "$")
	if len(parts) != 5 || parts[0] != "argon2id" {
		return phcParams{}, nil, nil, fmt.Errorf("malformed password hash")
	}
	var params phcParams
	var version int
	if _, err := fmt.Sscanf(parts[1], "v=%d", &version); err != nil || version != argon2.Version {
		return phcParams{}, nil, nil, fmt.Errorf("unsupported hash version")
	}
	if _, err := fmt.Sscanf(parts[2], "m=%d,t=%d,p=%d", &params.memory, &params.time, &params.threads); err != nil {
		return phcParams{}, nil, nil, fmt.Errorf("malformed hash parameters")
	}
	salt, err := hexDecode(parts[3])
	if err != nil {
		return phcParams{}, nil, nil, err
	}
	key, err := hexDecode(parts[4])
	if err != nil {
		return phcParams{}, nil, nil, err
	}
	if params.time == 0 || params.memory == 0 || params.threads == 0 || len(key) == 0 {
		return phcParams{}, nil, nil, fmt.Errorf("invalid hash parameters")
	}
	return params, salt, key, nil
}

func hexDecode(s string) ([]byte, error) {
	if len(s)%2 != 0 {
		return nil, fmt.Errorf("malformed hex")
	}
	out := make([]byte, len(s)/2)
	for i := 0; i < len(out); i++ {
		hi := hexValue(s[i*2])
		lo := hexValue(s[i*2+1])
		if hi < 0 || lo < 0 {
			return nil, fmt.Errorf("malformed hex")
		}
		out[i] = byte(hi<<4 | lo)
	}
	return out, nil
}

func hexValue(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	default:
		return -1
	}
}

// invalidCredentials is the uniform login failure — it never discloses
// whether the email exists, the account is activated, or which part failed.
func invalidCredentials() *apperrors.Error {
	return apperrors.New("INVALID_CREDENTIALS", 401, apperrors.CategoryAuthentication,
		"Incorrect email or password.")
}

// ValidateNewPassword enforces the minimum password policy. The product has
// no password-history or complexity rules beyond a sane minimum length;
// keep it honest and simple.
func ValidateNewPassword(password string) *apperrors.Error {
	if len(password) < 10 {
		return apperrors.New("PASSWORD_TOO_SHORT", 400, apperrors.CategoryValidation,
			"Passwords must be at least 10 characters long.")
	}
	if len(password) > 200 {
		return apperrors.New("PASSWORD_TOO_LONG", 400, apperrors.CategoryValidation,
			"Passwords must be at most 200 characters long.")
	}
	return nil
}
