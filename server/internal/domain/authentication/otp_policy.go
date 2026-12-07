// Copyright (c) 2026 developerasaad
// All rights reserved.

// Centralized OTP policy and code engine — the ONE place every
// authentication constant lives (no magic numbers scattered through
// handlers). Codes are six-digit numerals derived deterministically from
// the challenge id through HMAC-SHA256 with the backend-only
// AUTH_OTP_HMAC_KEY: the code is recomputable server-side at any time
// (the SAME active code can be re-delivered through another verified
// transport) yet is never stored in any form — verification compares
// only the keyed MAC, never plain hashes of a six-digit space, never the
// raw code.
package authentication

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"time"
)

// OTPPolicy is the centralized OTP policy — the ONE place every
// constant lives (no magic numbers scattered through handlers). Codes
// are six-digit numerals derived from the challenge id through keyed
// HMAC-SHA256; verification stores and compares only keyed MACs — never
// plain hashes of a six-digit space, never the raw code.
type OTPPolicy struct {
	CodeLength        int           // digits
	CodeLifetime      time.Duration // OTP validity
	TransactionTTL    time.Duration // pre-auth transaction lifetime
	MaxAttempts       int           // wrong-code attempts per challenge
	ResendCooldown    time.Duration // minimum interval between deliveries
	MaxSendsPerTxn    int           // total deliveries per transaction
	MaxAttemptsPerTxn int           // total burned attempts across ALL challenges of a transaction
	// RecentVerificationWindow is the ONE centralized window during
	// which a session's proof of identity (recent_verification_at)
	// satisfies sensitive security operations. Login MFA initializes
	// it; a later identity verification refreshes it. No endpoint
	// hardcodes its own value.
	RecentVerificationWindow time.Duration
	PreauthCookieName        string // dev cookie name (production prefixes __Host-)
}

// The mandate-pinned default policy.
//
// Brute-force budget (centralized decision): the effective guess surface
// per transaction is bounded by BOTH the per-challenge attempt cap (5)
// and the transaction-wide total (10) — five fresh challenges × five
// attempts would otherwise allow 25 guesses per transaction. 10 keeps
// two full challenges' headroom for a legitimate user (a real user
// almost never exhausts five attempts on one code) while cutting the
// attacker's per-transaction budget by 60%. A new transaction always
// requires the password proof first (or, for the forgot-password flow,
// is rate limited per IP), so restarting a transaction is not a free
// guessing multiplier. Transport switching re-delivers the SAME code —
// it never mints a new challenge and never widens the guess surface.
const (
	otpCodeDigits         = 6
	otpCodeLifetime       = 5 * time.Minute
	preauthTTL            = 10 * time.Minute
	otpMaxAttempts        = 5
	otpResendCooldown     = 45 * time.Second
	otpMaxSendsPerTxn     = 5
	otpMaxAttemptsTxn     = 10
	recentVerificationWin = 15 * time.Minute
	preauthCookieName     = "fusion_preauth"
	preauthProdPrefix     = "__Host-"
	// otpDeliveryTimeout bounds one OTP provider send (email and
	// WhatsApp alike). The reservation sweep classifies 'sending' rows
	// older than twice this bound as unresolved (a crashed send can no
	// longer be resolving).
	otpDeliveryTimeout = 15 * time.Second
)

// DefaultOTPPolicy returns the production policy.
func DefaultOTPPolicy() OTPPolicy {
	return OTPPolicy{
		CodeLength:               otpCodeDigits,
		CodeLifetime:             otpCodeLifetime,
		TransactionTTL:           preauthTTL,
		MaxAttempts:              otpMaxAttempts,
		ResendCooldown:           otpResendCooldown,
		MaxSendsPerTxn:           otpMaxSendsPerTxn,
		MaxAttemptsPerTxn:        otpMaxAttemptsTxn,
		RecentVerificationWindow: recentVerificationWin,
		PreauthCookieName:        preauthCookieName,
	}
}

// PreauthCookieName resolves the cookie name for the environment (the
// __Host- prefix requires Secure + no Domain, exactly like the session
// cookie).
func (p OTPPolicy) PreauthCookieNameFor(production bool) string {
	if production {
		return preauthProdPrefix + p.PreauthCookieName
	}
	return p.PreauthCookieName
}

// OTPMACer computes and compares the keyed OTP representations.
type OTPMACer struct {
	key []byte // the backend-only AUTH_OTP_HMAC_KEY
}

// NewOTPMACer builds the MACer from the raw key bytes.
func NewOTPMACer(key []byte) OTPMACer {
	return OTPMACer{key: key}
}

// DeriveCode derives the challenge's six-digit code deterministically:
// num(HMAC-SHA256(key, "otp-code:" + challengeID)) mod 10^6. The HMAC
// output is uniform, so the derived code is uniform over the six-digit
// space. Because the code is a pure function of the (random, secret-keyed)
// challenge id, the SAME active code can be re-delivered through another
// verified transport without ever storing the code — and an attacker
// with database access alone still cannot compute it.
func (m OTPMACer) DeriveCode(challengeID string) string {
	mac := hmac.New(sha256.New, m.key)
	mac.Write([]byte("otp-code:"))
	mac.Write([]byte(challengeID))
	sum := mac.Sum(nil)
	return fmt.Sprintf("%06d", binary.BigEndian.Uint32(sum[:4])%1000000)
}

// MAC returns HMAC-SHA256(key, challengeID + ":" + code) hex-encoded —
// the ONLY stored form of an OTP. Binding the challenge id into the MAC
// context prevents transplanting a MAC across challenges and makes
// offline brute-force over the 10^6 space require the backend key.
func (m OTPMACer) MAC(challengeID, code string) string {
	mac := hmac.New(sha256.New, m.key)
	mac.Write([]byte(challengeID))
	mac.Write([]byte(":"))
	mac.Write([]byte(code))
	return hex.EncodeToString(mac.Sum(nil))
}

// Equal compares a candidate code's MAC against the stored MAC in
// constant time.
func (m OTPMACer) Equal(challengeID, code, storedMAC string) bool {
	candidate := m.MAC(challengeID, code)
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(storedMAC)) == 1
}
