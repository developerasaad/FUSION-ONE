// Copyright (c) 2026 developerasaad
// All rights reserved.

// Development-only OTP capture: an in-memory record of the codes delivered
// by the development delivery boundary, keyed by the auth transaction —
// so GLM and the tests can retrieve the SAME real generated code through
// the preauth cookie and submit it through the normal verification
// endpoint. There is NO bypass: the flow is the production flow
// (real generation → real HMAC storage → real verification).
//
// Guarantees:
//   - in-memory only (never PostgreSQL, never standard logs);
//   - entries expire with their challenge lifetime and are dropped on
//     consumption/superseding (the next delivery replaces the entry);
//   - retrieval is ONLY by the caller's CURRENT valid preauth transaction
//     (no email/phone/userId lookups — arbitrary retrieval is impossible);
//   - NEVER registered in production (the router omits the endpoint; the
//     config layer fails closed if a dev-capture flag meets production).
package authentication

import (
	"context"
	"sync"
	"time"
)

// DevOTPCapture is the bounded in-memory development capture.
type DevOTPCapture struct {
	mu      sync.Mutex
	entries map[string]devCaptureEntry // transaction id → entry
}

type devCaptureEntry struct {
	code      string
	channel   string
	expiresAt time.Time
}

// NewDevOTPCapture creates the capture.
func NewDevOTPCapture() *DevOTPCapture {
	return &DevOTPCapture{entries: make(map[string]devCaptureEntry)}
}

// Record stores the freshly delivered code for the transaction (replacing
// any previous entry — a superseded OTP must not remain retrievable). The
// ttl is the challenge lifetime; the service layer calls this from
// deliverOTP with the live transaction id after the delivery boundary
// accepted the code.
func (c *DevOTPCapture) Record(transactionID, channel, code string, ttl time.Duration) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries[transactionID] = devCaptureEntry{
		code:      code,
		channel:   channel,
		expiresAt: time.Now().Add(ttl),
	}
}

// Code retrieves (non-destructively) the current captured code for the
// caller's transaction, dropping the entry when expired. Retrieval does
// not consume: the SAME real code is what the tests submit through the
// normal verification endpoint. The entry dies on the next Record
// (a resend or a new code supersedes), on expiry, or becomes unreachable
// the moment its transaction completes (the preauth cookie no longer
// resolves). Missing/expired → "".
func (c *DevOTPCapture) Code(transactionID string) (code, channel string) {
	if c == nil {
		return "", ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[transactionID]
	if !ok {
		return "", ""
	}
	if time.Now().After(entry.expiresAt) {
		delete(c.entries, transactionID)
		return "", ""
	}
	return entry.code, entry.channel
}

// sweep drops expired entries (called opportunistically).
func (c *DevOTPCapture) sweep() {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	for id, entry := range c.entries {
		if now.After(entry.expiresAt) {
			delete(c.entries, id)
		}
	}
}

// devCaptureDelivery is the development delivery boundary: the code goes
// to the dev outbox log (masked destination only — never the raw code in
// standard logs). The in-memory capture is recorded by the SERVICE layer
// (deliverOTP) with the live transaction id — the delivery interface has
// no transaction context by design.
type devCaptureDelivery struct {
	log func(format string, args ...any)
}

// NewDevCaptureDelivery creates the development delivery boundary.
func NewDevCaptureDelivery(log func(format string, args ...any)) OTPDelivery {
	return &devCaptureDelivery{log: log}
}

// Deliver implements OTPDelivery: dev-outbox log only. The raw code NEVER
// enters standard logs — the development capture ENDPOINT is the one
// sanctioned retrieval path (in-memory, preauth-cookie-scoped).
func (d *devCaptureDelivery) Deliver(_ context.Context, channel, destination, code, purposeLabel string, expiryMinutes int, deliveryID string) (string, error) {
	d.log("dev outbox OTP delivered → purpose=%s channel=%s destination=%s expiryMinutes=%d intent=%s (code available through the dev capture endpoint)",
		purposeLabel, channel, maskedDestination(channel, destination), expiryMinutes, deliveryID)
	return "dev-outbox:" + deliveryID, nil
}
