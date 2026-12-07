// Copyright (c) 2026 developerasaad
// All rights reserved.

// Recipient resolution + shared en-IN money formatting. Business code works
// with plain digits (E.164 without '+') and the Meta client receives
// exactly that format. FUSION ONE's party model uses Indian mobile numbers
// (10 digits, implicit +91). Ported from core/recipients.ts + the
// composers' money() helper.
package messages

import (
	"math"
	"regexp"
	"strconv"
	"strings"
)

var nonDigits = regexp.MustCompile(`\D+`)

// normalizeIndianPhone normalizes an Indian mobile number to E.164
// digits (91XXXXXXXXXX). Returns "" when the number cannot be a valid
// Indian mobile (10 digits starting 6-9; strips 00/0/91/091 prefixes;
// punctuation and whitespace stripped).
func normalizeIndianPhone(phone string) string {
	trimmed := strings.TrimSpace(phone)
	if trimmed == "" {
		return ""
	}

	digits := nonDigits.ReplaceAllString(trimmed, "")
	if digits == "" {
		return ""
	}

	// Strip common leading prefixes: 00 (IDD), 0 (STD trunk).
	if strings.HasPrefix(digits, "00") {
		digits = digits[2:]
	} else if len(digits) == 12 && strings.HasPrefix(digits, "0") {
		digits = digits[1:]
	}

	// Normalize to the 91-prefixed 12-digit form.
	switch {
	case len(digits) == 10:
		if !startsSixToNine(digits[0:1]) {
			return ""
		}
		digits = "91" + digits
	case len(digits) == 11 && strings.HasPrefix(digits, "0"):
		digits = "91" + digits[1:]
	case len(digits) == 12 && strings.HasPrefix(digits, "91"):
		// already canonical
	case len(digits) == 13 && strings.HasPrefix(digits, "091"):
		digits = digits[1:]
	default:
		return ""
	}

	if len(digits) != 12 || !strings.HasPrefix(digits, "91") {
		return ""
	}
	if !startsSixToNine(digits[2:3]) {
		return ""
	}
	return digits
}

func startsSixToNine(s string) bool {
	if s == "" {
		return false
	}
	return s[0] >= '6' && s[0] <= '9'
}

// formatPhoneDisplay renders the display view: +91XXXXXXXXXX.
func formatPhoneDisplay(digits string) string {
	normalized := normalizeIndianPhone(digits)
	if normalized != "" {
		return "+" + normalized
	}
	return digits
}

// money formats an amount exactly like the reference composers'
// toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits:
// 2}): ₹-grouped digits (lakh/crore: the last 3 digits, then groups of 2),
// always two decimals.
func money(v float64) string {
	negative := v < 0
	if negative {
		v = -v
	}
	// Half-away-from-zero to two decimals (the Intl default rounding mode).
	cents := math.Round(v*100 + 1e-9) // +1e-9 guards float dust like 1749.999…
	whole := int64(math.Floor(cents / 100))
	frac := int64(cents) - whole*100

	grouped := groupIndian(whole)
	out := grouped + "." + twoDigits(frac)
	if negative && (whole != 0 || frac != 0) {
		return "-" + out
	}
	return out
}

// groupIndian groups an integer with en-IN separators: 1,23,45,678.
func groupIndian(whole int64) string {
	if whole == 0 {
		return "0"
	}
	digits := strconv.FormatInt(whole, 10)
	n := len(digits)
	if n <= 3 {
		return digits
	}
	// Last 3 digits stay together; the rest group by 2.
	head := digits[:n-3]
	tail := digits[n-3:]
	var parts []string
	for len(head) > 2 {
		parts = append([]string{head[len(head)-2:]}, parts...)
		head = head[:len(head)-2]
	}
	if head != "" {
		parts = append([]string{head}, parts...)
	}
	parts = append(parts, tail)
	return strings.Join(parts, ",")
}

func twoDigits(v int64) string {
	if v < 10 {
		return "0" + strconv.FormatInt(v, 10)
	}
	return strconv.FormatInt(v, 10)
}
