// Copyright (c) 2026 developerasaad
// All rights reserved.

package users

import (
	"encoding/json"
	"net/http"
	"strings"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
)

// Handler serves the user-management HTTP API. Every route is
// permission-gated (first challenge in Go) and re-verified inside the
// transaction by private.require_app_permission (second challenge in
// PostgreSQL).
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the user-management handler. permissions maps a
// permission key to a middleware enforcing it.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the user-management endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	list := h.permission("users.read", h.list)
	disable := h.permission("users.disable", h.disable)
	role := h.permission("users.assign_role", h.changeRole)
	reset := h.permission("users.update", h.resetPassword)
	invite := h.permission("users.create", h.invite)
	resend := h.permission("users.update", h.resendInvite)
	remove := h.permission("users.remove", h.remove)

	router.Handle(http.MethodGet, "/api/users", list)
	router.Handle(http.MethodPost, "/api/users/invite", wrap(invite))
	router.Handle(http.MethodPost, "/api/users/{id}/disable", wrap(disable))
	router.Handle(http.MethodPost, "/api/users/{id}/enable", wrap(disable))
	router.Handle(http.MethodPost, "/api/users/{id}/role", wrap(role))
	router.Handle(http.MethodPost, "/api/users/{id}/reset-password", wrap(reset))
	router.Handle(http.MethodPost, "/api/users/{id}/resend-invite", wrap(resend))
	router.Handle(http.MethodDelete, "/api/users/{id}", wrap(remove))
}

// invite (provisioning), resendInvite and remove implement the user
// lifecycle: admin-only creation WITHOUT a password or verification state
// (the emailed notification points at the static /account-setup route —
// no URL tokens), notification resend, and managed-user removal. The
// permission gates run first, and private.require_app_permission
// re-verifies inside each transaction.

func (h *Handler) invite(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email       string `json:"email"`
		Phone       string `json:"phone"`
		Role        string `json:"role"`
		DisplayName string `json:"displayName"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	if err := h.service.Provision(r.Context(), actorID(r), body.Email, body.Phone, body.Role, body.DisplayName); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) resendInvite(w http.ResponseWriter, r *http.Request) {
	if err := h.service.ResendInvite(r.Context(), actorID(r), r.PathValue("id")); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) remove(w http.ResponseWriter, r *http.Request) {
	if err := h.service.Remove(r.Context(), actorID(r), r.PathValue("id")); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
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
	actor := actorID(r)
	users, err := h.service.List(r.Context(), actor)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (h *Handler) disable(w http.ResponseWriter, r *http.Request) {
	target := r.PathValue("id")
	actor := actorID(r)

	var err error
	if strings.HasSuffix(r.URL.Path, "/enable") {
		err = h.service.Enable(r.Context(), actor, target)
	} else {
		err = h.service.Disable(r.Context(), actor, target)
	}
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) changeRole(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Role string `json:"role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	if err := h.service.ChangeRole(r.Context(), actorID(r), r.PathValue("id"), body.Role); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) resetPassword(w http.ResponseWriter, r *http.Request) {
	if err := h.service.RequestPasswordReset(r.Context(), actorID(r), r.PathValue("id")); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// actorID returns the authenticated user id for the request.
func actorID(r *http.Request) string {
	if auth := authorization.FromRequest(r); auth != nil {
		return auth.User.ID
	}
	return ""
}
