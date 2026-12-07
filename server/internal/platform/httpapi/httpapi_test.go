// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	apperrors "fusionone.com/server/internal/platform/errors"
)

func TestWriteErrorRendersCanonicalEnvelope(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/parties", nil)
	req = req.WithContext(withRequestID(req.Context(), "req_test1234"))

	WriteError(rec, req, apperrors.New("PARTY_NOT_FOUND", 404, apperrors.CategoryNotFound, "Party not found."))

	if rec.Code != 404 {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
	var body errorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not valid JSON: %v", err)
	}
	if body.Error.Code != "PARTY_NOT_FOUND" {
		t.Errorf("code = %q", body.Error.Code)
	}
	if body.Error.Message != "Party not found." {
		t.Errorf("message = %q", body.Error.Message)
	}
	if body.Error.RequestID != "req_test1234" {
		t.Errorf("requestId = %q", body.Error.RequestID)
	}
}

func TestWriteErrorCollapsesUnknownErrors(t *testing.T) {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/whatever", nil)

	WriteError(rec, req, errPlain("boom"))

	if rec.Code != 500 {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	var body errorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not valid JSON: %v", err)
	}
	if body.Error.Code != "SERVER_INTERNAL_ERROR" {
		t.Errorf("code = %q, want SERVER_INTERNAL_ERROR", body.Error.Code)
	}
	if strings.Contains(rec.Body.String(), "boom") {
		t.Error("internal cause must not leak into the response")
	}
}

func TestRouterEnforcesMethod(t *testing.T) {
	router := NewRouter()
	router.Handle(http.MethodGet, "/api/things", func(w http.ResponseWriter, r *http.Request) {
		WriteJSON(w, http.StatusOK, map[string]string{"ok": "true"})
	})

	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/api/things", nil))
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET status = %d, want 200", getRec.Code)
	}

	headRec := httptest.NewRecorder()
	router.ServeHTTP(headRec, httptest.NewRequest(http.MethodHead, "/api/things", nil))
	if headRec.Code != http.StatusOK {
		t.Fatalf("HEAD should be served by GET handlers, got %d", headRec.Code)
	}

	postRec := httptest.NewRecorder()
	router.ServeHTTP(postRec, httptest.NewRequest(http.MethodPost, "/api/things", nil))
	if postRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d, want 405", postRec.Code)
	}
	var body errorBody
	if err := json.Unmarshal(postRec.Body.Bytes(), &body); err != nil {
		t.Fatalf("405 body is not the canonical envelope: %v", err)
	}
	if body.Error.Code != "API_METHOD_NOT_ALLOWED" {
		t.Errorf("405 code = %q", body.Error.Code)
	}
}

func TestNewRequestIDFormat(t *testing.T) {
	id := NewRequestID()
	if !strings.HasPrefix(id, "req_") || len(id) != len("req_")+16 {
		t.Errorf("request id %q does not match req_+16hex", id)
	}
	if NewRequestID() == id {
		t.Error("request ids must be unique")
	}
}

func TestRouterServesMultipleMethodsPerPattern(t *testing.T) {
	router := NewRouter()
	router.Handle(http.MethodGet, "/api/things", func(w http.ResponseWriter, r *http.Request) {
		WriteJSON(w, http.StatusOK, map[string]string{"method": "get"})
	})
	router.Handle(http.MethodPost, "/api/things", func(w http.ResponseWriter, r *http.Request) {
		WriteJSON(w, http.StatusCreated, map[string]string{"method": "post"})
	})
	router.Handle(http.MethodDelete, "/api/things/{id}", func(w http.ResponseWriter, r *http.Request) {
		WriteJSON(w, http.StatusOK, map[string]string{"id": r.PathValue("id")})
	})

	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/api/things", nil))
	if getRec.Code != http.StatusOK || !strings.Contains(getRec.Body.String(), "get") {
		t.Fatalf("GET = %d %s", getRec.Code, getRec.Body.String())
	}

	postRec := httptest.NewRecorder()
	router.ServeHTTP(postRec, httptest.NewRequest(http.MethodPost, "/api/things", nil))
	if postRec.Code != http.StatusCreated || !strings.Contains(postRec.Body.String(), "post") {
		t.Fatalf("POST = %d %s", postRec.Code, postRec.Body.String())
	}

	deleteRec := httptest.NewRecorder()
	router.ServeHTTP(deleteRec, httptest.NewRequest(http.MethodDelete, "/api/things/t-42", nil))
	if deleteRec.Code != http.StatusOK || !strings.Contains(deleteRec.Body.String(), "t-42") {
		t.Fatalf("DELETE with path value = %d %s", deleteRec.Code, deleteRec.Body.String())
	}

	putRec := httptest.NewRecorder()
	router.ServeHTTP(putRec, httptest.NewRequest(http.MethodPut, "/api/things", nil))
	if putRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("unregistered PUT = %d, want 405", putRec.Code)
	}
	var putBody errorBody
	if err := json.Unmarshal(putRec.Body.Bytes(), &putBody); err != nil {
		t.Fatalf("405 body is not the canonical envelope: %v", err)
	}
	if putBody.Error.Code != "API_METHOD_NOT_ALLOWED" {
		t.Fatalf("405 code = %q", putBody.Error.Code)
	}
}

type errPlain string

func (e errPlain) Error() string { return string(e) }
