// Copyright (c) 2026 developerasaad
// All rights reserved.

// The alerts HTTP API — permission-gated (alerts.read) following the
// repository's conventions. The sensitive Users/Security and
// System/Integrations groups are additionally owner-gated (both here —
// through the request's live role — and in PostgreSQL RLS).
package alerts

import (
	"net/http"
	"strconv"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
)

// Handler serves the alerts HTTP API.
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the alerts handler. permissions maps a permission
// key to a middleware enforcing it (the fail-closed wiring pattern).
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the alerts endpoints — all session+permission
// gated through alerts.read; unsafe methods additionally pass the
// origin/CSRF validation wrap (the repository-wide convention).
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	router.Handle(http.MethodGet, "/api/alerts/summary", h.permission("alerts.read", h.withActor(h.summary)))
	router.Handle(http.MethodGet, "/api/alerts/groups", h.permission("alerts.read", h.withActor(h.groups)))
	router.Handle(http.MethodGet, "/api/alerts/groups/{key}/items", h.permission("alerts.read", h.withActor(h.groupItems)))
	router.Handle(http.MethodGet, "/api/alerts/{id}", h.permission("alerts.read", h.withActor(h.detail)))
	router.Handle(http.MethodPost, "/api/alerts/{id}/read", wrap(h.permission("alerts.read", h.withActor(h.markRead))))
	router.Handle(http.MethodPost, "/api/alerts/groups/{key}/read", wrap(h.permission("alerts.read", h.withActor(h.markGroupRead))))
	router.Handle(http.MethodPost, "/api/alerts/{id}/acknowledge", wrap(h.permission("alerts.read", h.withActor(h.acknowledge))))
	router.Handle(http.MethodPost, "/api/alerts/{id}/dismiss", wrap(h.permission("alerts.read", h.withActor(h.dismiss))))
}

// permission resolves the middleware (fail closed on a missing key).
func (h *Handler) permission(key string, handler http.HandlerFunc) http.HandlerFunc {
	mw, ok := h.permissions[key]
	if !ok {
		panic("permission middleware not wired for key: " + key)
	}
	return mw(handler)
}

// actor is the per-request authenticated identity the actions need.
type actor struct {
	userID  string
	isOwner bool
}

// withActor extracts the authenticated identity once per request.
func (h *Handler) withActor(fn func(w http.ResponseWriter, r *http.Request, a actor)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		auth := authorization.FromRequest(r)
		if auth == nil || auth.User == nil || auth.User.ID == "" {
			httpapi.WriteError(w, r, apperrors.New("API_AUTH_REQUIRED", 401,
				apperrors.CategoryAuthentication, "Sign in to continue."))
			return
		}
		fn(w, r, actor{userID: auth.User.ID, isOwner: auth.User.Role == "owner"})
	}
}

func (h *Handler) summary(w http.ResponseWriter, r *http.Request, a actor) {
	resp, err := h.service.Summary(r.Context(), a.userID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) groups(w http.ResponseWriter, r *http.Request, a actor) {
	resp, err := h.service.Groups(r.Context(), a.userID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) groupItems(w http.ResponseWriter, r *http.Request, a actor) {
	limit := itemsDefaultLimit
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < itemsMinLimit || n > itemsMaxLimit {
			httpapi.WriteError(w, r, apperrors.RequestInvalid().
				WithMessage("limit must be an integer between 1 and 50."))
			return
		}
		limit = n
	}
	resp, err := h.service.GroupItems(r.Context(), a.userID,
		r.PathValue("key"), r.URL.Query().Get("cursor"), limit, a.isOwner)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) detail(w http.ResponseWriter, r *http.Request, a actor) {
	resp, err := h.service.Get(r.Context(), a.userID, r.PathValue("id"), a.isOwner)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) markRead(w http.ResponseWriter, r *http.Request, a actor) {
	if err := h.service.MarkRead(r.Context(), a.userID, r.PathValue("id")); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]string{"status": "read"})
}

func (h *Handler) markGroupRead(w http.ResponseWriter, r *http.Request, a actor) {
	if err := h.service.MarkGroupRead(r.Context(), a.userID, r.PathValue("key"), a.isOwner); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]string{"status": "read"})
}

func (h *Handler) acknowledge(w http.ResponseWriter, r *http.Request, a actor) {
	if err := h.service.Acknowledge(r.Context(), a.userID, r.PathValue("id")); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]string{"status": "acknowledged"})
}

func (h *Handler) dismiss(w http.ResponseWriter, r *http.Request, a actor) {
	if err := h.service.Dismiss(r.Context(), a.userID, r.PathValue("id"), a.isOwner); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]string{"status": "dismissed"})
}
