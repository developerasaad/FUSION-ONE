// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package clock provides the authoritative business-date policy. FUSION ONE
// operates on the Indian business day (Asia/Kolkata, no DST); every
// date-sensitive workflow decision — financial-year lifecycle, payment
// dating, reminder scheduling — consumes one Clock so the server behaves
// identically across domains. Deterministic tests inject a fixed date.
package clock

import "time"

// IST is the fixed India Standard Time zone (UTC+05:30, no DST — a fixed
// zone avoids any tzdata dependency).
var IST = time.FixedZone("IST", 5*60*60+30*60)

// Clock resolves the current business date. Implementations return a value
// whose date component is the current business day in IST.
type Clock interface {
	BusinessDate() time.Time
}

// System reads the real system clock.
type System struct{}

// BusinessDate returns the current instant in IST.
func (System) BusinessDate() time.Time { return time.Now().In(IST) }

// Fixed is a frozen business date for deterministic tests.
type Fixed time.Time

// BusinessDate returns the fixed instant in IST.
func (f Fixed) BusinessDate() time.Time { return time.Time(f).In(IST) }

// ISODate formats a business date as the YYYY-MM-DD string used by the
// database date type and the fusionone.business_date session override.
func ISODate(t time.Time) string { return t.In(IST).Format("2006-01-02") }
