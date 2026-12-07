// Copyright (c) 2026 developerasaad
// All rights reserved.

package financialyear

import (
	"encoding/json"
	"net/http"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
)

// Handler serves the financial-year HTTP API. Reads are permission-gated
// (fy.read: every active app user); lifecycle mutations are owner-only
// (fy.manage), enforced by the Go middleware (first challenge) and
// re-verified inside the transaction by private.require_app_permission
// (second challenge).
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the financial-year handler. permissions maps a
// permission key to a middleware enforcing it.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the financial-year endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	list := h.permission("fy.read", h.list)
	readiness := h.permission("fy.read", h.readiness)
	create := h.permission("fy.manage", h.create)
	open := h.permission("fy.manage", h.open)
	close := h.permission("fy.manage", h.closeYear)

	router.Handle(http.MethodGet, "/api/financial-years", list)
	router.Handle(http.MethodPost, "/api/financial-years", wrap(create))
	router.Handle(http.MethodGet, "/api/financial-years/{id}/closing-readiness", readiness)
	router.Handle(http.MethodPost, "/api/financial-years/{id}/open", wrap(open))
	router.Handle(http.MethodPost, "/api/financial-years/{id}/close", wrap(close))
}

func (h *Handler) permission(key string, handler http.HandlerFunc) http.HandlerFunc {
	mw, ok := h.permissions[key]
	if !ok {
		// Fail closed: an unknown permission key is a wiring bug — refuse
		// to mount the route ungated instead of silently exposing it.
		panic("permission middleware not wired for key: " + key)
	}
	return mw(handler)
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	years, err := h.service.List(r.Context())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"financial_years": years})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var body struct {
		StartDate string `json:"start_date"`
		EndDate   string `json:"end_date"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	id, err := h.service.Create(r.Context(), actorID(r), body.StartDate, body.EndDate)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (h *Handler) readiness(w http.ResponseWriter, r *http.Request) {
	result, err := h.service.Readiness(r.Context(), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, result)
}

func (h *Handler) open(w http.ResponseWriter, r *http.Request) {
	result, err := h.service.Open(r.Context(), actorID(r), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, result)
}

func (h *Handler) closeYear(w http.ResponseWriter, r *http.Request) {
	result, err := h.service.Close(r.Context(), actorID(r), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, result)
}

// actorID returns the authenticated user id for the request.
func actorID(r *http.Request) string {
	if auth := authorization.FromRequest(r); auth != nil {
		return auth.User.ID
	}
	return ""
}
