// Copyright (c) 2026 developerasaad
// All rights reserved.

package authorization

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// rowStub is a canned pgx.Row: it either scans fixed auth-fast-path values
// or fails with the given error.
type rowStub struct {
	err     error
	allowed bool
}

func (r rowStub) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	*(dest[0].(*string)) = "sess-1"
	*(dest[1].(*time.Time)) = time.Now().Add(SessionLifetime)
	*(dest[2].(*string)) = "user-1"
	*(dest[3].(*string)) = "owner@example.test"
	// dest[4] is **string (display name): stays nil.
	*(dest[5].(*string)) = "owner"
	// dest[6..9] are the provenance columns (**string, **string,
	// **time.Time, **time.Time): a real session always carries them
	// (password + OTP MFA; the login MFA initializes the recent
	// verification); the stub models that.
	*(dest[6].(**string)) = ptrTo("password_mfa")
	*(dest[7].(**string)) = ptrTo("email")
	*(dest[8].(**time.Time)) = ptrTo(time.Now())
	*(dest[9].(**time.Time)) = ptrTo(time.Now())
	// dest[10] is the permission existence flag.
	*(dest[10].(*bool)) = r.allowed
	return nil
}

// ptrTo is a tiny helper for the stub's pointer destinations.
func ptrTo[T any](v T) *T { return &v }

// poolStub counts database round trips the middleware performs per request.
type poolStub struct {
	queries int
	row     rowStub
}

func (p *poolStub) QueryRow(_ context.Context, _ string, _ ...any) pgx.Row {
	p.queries++
	return p.row
}

func (p *poolStub) Exec(_ context.Context, _ string, _ ...any) (pgconn.CommandTag, error) {
	p.queries++
	return pgconn.NewCommandTag(""), nil
}

func authedRequest(t *testing.T) *http.Request {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/things", nil)
	req.AddCookie(&http.Cookie{Name: "fusion_session", Value: "raw-token"})
	return req
}

// TestRequireSessionSingleRoundTrip pins the R3 contract: the session gate
// resolves authentication in exactly ONE database round trip.
func TestRequireSessionSingleRoundTrip(t *testing.T) {
	pool := &poolStub{row: rowStub{allowed: true}}
	var got *Authenticated
	handler := RequireSession(NewSessionService(pool))(func(w http.ResponseWriter, r *http.Request) {
		got = FromRequest(r)
		w.WriteHeader(http.StatusOK)
	})

	rec := httptest.NewRecorder()
	handler(rec, authedRequest(t))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if pool.queries != 1 {
		t.Fatalf("round trips = %d, want exactly 1", pool.queries)
	}
	if got == nil || got.User.Role != "owner" || got.Session.ID != "sess-1" {
		t.Fatalf("authenticated state not propagated: %+v", got)
	}
}

// TestRequirePermissionSingleRoundTrip pins that the permission gate folds
// permission resolution into the SAME single round trip (previously a
// separate second query per gated request).
func TestRequirePermissionSingleRoundTrip(t *testing.T) {
	cases := []struct {
		name    string
		allowed bool
		want    int
	}{
		{"allowed", true, http.StatusOK},
		{"denied", false, http.StatusForbidden},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			pool := &poolStub{row: rowStub{allowed: tc.allowed}}
			called := false
			handler := RequirePermission(NewSessionService(pool), "users.read")(func(w http.ResponseWriter, r *http.Request) {
				called = true
				w.WriteHeader(http.StatusOK)
			})

			rec := httptest.NewRecorder()
			handler(rec, authedRequest(t))

			if pool.queries != 1 {
				t.Fatalf("round trips = %d, want exactly 1", pool.queries)
			}
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d", rec.Code, tc.want)
			}
			if called != (tc.want == http.StatusOK) {
				t.Fatalf("handler reached = %v, want %v", called, tc.want == http.StatusOK)
			}
			if tc.want == http.StatusForbidden {
				var body struct {
					Error struct {
						Code string `json:"code"`
					} `json:"error"`
				}
				if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
					t.Fatalf("response is not JSON: %v", err)
				}
				if body.Error.Code != "API_PERMISSION_DENIED" {
					t.Fatalf("code = %q, want API_PERMISSION_DENIED", body.Error.Code)
				}
			}
		})
	}
}

// TestRequireSessionFailClosed pins the rejection paths: an invalid session
// (no rows) is a uniform 401, still after exactly one round trip, and a
// missing cookie never touches the database at all.
func TestRequireSessionFailClosed(t *testing.T) {
	pool := &poolStub{row: rowStub{err: pgx.ErrNoRows}}
	handler := RequireSession(NewSessionService(pool))(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("handler must not be reached")
	})

	rec := httptest.NewRecorder()
	handler(rec, authedRequest(t))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
	if pool.queries != 1 {
		t.Fatalf("round trips = %d, want exactly 1", pool.queries)
	}

	pool.queries = 0
	rec = httptest.NewRecorder()
	handler(rec, httptest.NewRequest(http.MethodGet, "/api/things", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("cookie-less status = %d, want 401", rec.Code)
	}
	if pool.queries != 0 {
		t.Fatalf("round trips without a cookie = %d, want 0", pool.queries)
	}
}

// TestErrorSurface keeps the canonical rejection errors stable for the
// frontend contract.
func TestErrorSurface(t *testing.T) {
	if got := ErrUnauthenticated(); !apperrors.Is(got, "API_AUTH_REQUIRED") || got.HTTPStatus != 401 {
		t.Fatalf("ErrUnauthenticated = %+v", got)
	}
	if got := ErrPermissionDenied(); !apperrors.Is(got, "API_PERMISSION_DENIED") || got.HTTPStatus != 403 {
		t.Fatalf("ErrPermissionDenied = %+v", got)
	}
}
