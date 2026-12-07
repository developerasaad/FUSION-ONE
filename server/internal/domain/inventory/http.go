// Copyright (c) 2026 developerasaad
// All rights reserved.

package inventory

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/keyset"
)

// Handler serves the inventory HTTP API. Reads are shared across active
// app users (inventory.read); manual-entry writes carry inventory.create/
// inventory.update, enforced by the Go middleware (first challenge) and
// re-verified inside the transaction by private.require_app_permission
// (second challenge).
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the inventory handler. permissions maps a permission
// key to a middleware enforcing it.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the inventory endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	list := h.permission("inventory.read", h.list)
	get := h.permission("inventory.read", h.get)
	search := h.permission("inventory.read", h.search)
	eligible := h.permission("inventory.read", h.purchaseEligible)
	create := h.permission("inventory.create", h.create)
	update := h.permission("inventory.update", h.update)

	router.Handle(http.MethodGet, "/api/inventory", list)
	router.Handle(http.MethodGet, "/api/inventory/search", search)
	router.Handle(http.MethodGet, "/api/inventory/purchase-eligibility", eligible)
	router.Handle(http.MethodGet, "/api/inventory/{id}", get)
	router.Handle(http.MethodPost, "/api/inventory", wrap(create))
	router.Handle(http.MethodPut, "/api/inventory/{id}", wrap(update))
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

// optionalUUID validates an optional filter parameter: ” (absent) means
// no filter; a present value must be a valid UUID.
func optionalUUID(value, name string) (string, error) {
	if value == "" {
		return "", nil
	}
	if !uuidPattern.MatchString(value) {
		return "", requestInvalid(name + " must be a valid id.")
	}
	return value, nil
}

// uuidPattern is the standard UUID form used by every id filter.
var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	fyID, err := optionalUUID(r.URL.Query().Get("fy"), "fy")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	// Exact-IMEI lookup: the entry form's duplicate pre-check (any status,
	// every year — the caller applies its own in-stock rule).
	if imei := r.URL.Query().Get("imei"); imei != "" {
		items, err := h.service.ListByImei(r.Context(), imei)
		if err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
		return
	}
	page, err := h.service.ListPage(r.Context(), fyID, r.URL.Query().Get("status"),
		keyset.ClampLimit(r.URL.Query().Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		r.URL.Query().Get("cursor"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	item, err := h.service.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"item": item})
}

func (h *Handler) search(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	fyID, err := optionalUUID(query.Get("fy"), "fy")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	limit, err := strconv.Atoi(query.Get("limit"))
	if err != nil {
		limit = 20
	}
	offset, err := strconv.Atoi(query.Get("offset"))
	if err != nil {
		offset = 0
	}
	status := query.Get("status")
	if status == "" {
		// The RPC's default scope is in_stock (pickers); the page passes
		// an explicit all-status scope as 'all'.
		status = "in_stock"
	}
	exclude := make([]string, 0)
	for _, value := range strings.Split(query.Get("exclude"), ",") {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if !uuidPattern.MatchString(value) {
			httpapi.WriteError(w, r, requestInvalid("exclude must contain valid ids."))
			return
		}
		exclude = append(exclude, value)
	}

	rows, err := h.service.Search(r.Context(), SearchScope{
		Query:           query.Get("q"),
		FinancialYearID: fyID,
		Status:          status,
		ExcludeIDs:      exclude,
	}, limit, offset)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": rows})
}

func (h *Handler) purchaseEligible(w http.ResponseWriter, r *http.Request) {
	fyID, err := optionalUUID(r.URL.Query().Get("fy"), "fy")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	items, err := h.service.ListPurchaseEligible(r.Context(), fyID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var input CreateInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	item, err := h.service.Create(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"item": item})
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	var input UpdateInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	item, err := h.service.Update(r.Context(), actorID(r), r.PathValue("id"), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"item": item})
}

// actorID returns the authenticated user id for the request.
func actorID(r *http.Request) string {
	if auth := authorization.FromRequest(r); auth != nil {
		return auth.User.ID
	}
	return ""
}
