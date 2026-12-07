// Copyright (c) 2026 developerasaad
// All rights reserved.

package store

import (
	"encoding/json"
	"io"
	"net/http"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
)

// Handler serves the store HTTP API. Reads are permission-gated
// (store.read: every active app user); profile updates and first-time
// setup are owner-only (store.write), enforced by the Go middleware (first
// challenge) and re-verified inside the transaction (second challenge).
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the store handler. permissions maps a permission key
// to a middleware enforcing it.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the store endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	read := h.permission("store.read", h.read)
	update := h.permission("store.write", h.update)
	setup := h.permission("store.write", h.setup)
	uploadAssetHandler := h.permission("store.write", h.uploadAsset)

	router.Handle(http.MethodGet, "/api/store", read)
	router.Handle(http.MethodPut, "/api/store", wrap(update))
	router.Handle(http.MethodPost, "/api/store/setup", wrap(setup))
	router.Handle(http.MethodPost, "/api/store/assets", wrap(uploadAssetHandler))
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

func (h *Handler) read(w http.ResponseWriter, r *http.Request) {
	record, err := h.service.Read(r.Context())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"store": record})
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	var patch ProfilePatch
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	record, err := h.service.Update(r.Context(), actorID(r), patch)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"store": record})
}

func (h *Handler) setup(w http.ResponseWriter, r *http.Request) {
	var payload SetupPayload
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	storeID, fyID, err := h.service.CompleteSetup(r.Context(), actorID(r), payload)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]string{
		"store_id":          storeID,
		"financial_year_id": fyID,
	})
}

// actorID returns the authenticated user id for the request.
func actorID(r *http.Request) string {
	if auth := authorization.FromRequest(r); auth != nil {
		return auth.User.ID
	}
	return ""
}

// uploadAsset receives one logo/signature image (multipart part "file" +
// form field "kind") and returns the fresh immutable object KEY with its
// resolved public URL — the store profile save persists the key (the
// upload-then-save flow, now server-owned and provider-neutral).
func (h *Handler) uploadAsset(w http.ResponseWriter, r *http.Request) {
	kind := r.FormValue("kind")
	file, header, err := r.FormFile("file")
	if err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("An image file is required."))
		return
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, assetMaxBytes+1))
	if err != nil {
		httpapi.WriteError(w, r, apperrors.InternalError().WithCause(err))
		return
	}
	contentType := ""
	if header != nil {
		contentType = header.Header.Get("Content-Type")
	}
	upload, err := h.service.UploadAsset(r.Context(), kind, data, contentType)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]string{"key": upload.Key, "url": upload.URL})
}
