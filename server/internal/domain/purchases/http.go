// Copyright (c) 2026 developerasaad
// All rights reserved.

package purchases

import (
	"encoding/json"
	"net/http"
	"sync"

	"fusionone.com/server/internal/domain/documents"
	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/keyset"
)

// Handler serves the purchases HTTP API.
type Handler struct {
	service     *Service
	documents   *documents.Service // canonical document version issuer (detail responses)
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the purchases handler. documents resolves the canonical
// document versions exposed on detail responses (nil disables the field —
// the version is then simply absent). permissions maps a permission key to
// a middleware enforcing it.
func NewHandler(service *Service, documents *documents.Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, documents: documents, permissions: permissions}
}

// RegisterRoutes mounts the purchase endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	list := h.permission("purchases.read", h.list)
	get := h.permission("purchases.read", h.get)
	create := h.permission("purchases.create", h.create)
	pay := h.permission("purchases.pay", h.pay)
	recovery := h.permission("purchases.create", h.recovery)

	router.Handle(http.MethodGet, "/api/purchases", list)
	router.Handle(http.MethodGet, "/api/purchases/{id}", get)
	router.Handle(http.MethodPost, "/api/purchases", wrap(create))
	router.Handle(http.MethodPost, "/api/purchases/{id}/payments", wrap(pay))
	router.Handle(http.MethodPost, "/api/purchases/recovery-bills", wrap(recovery))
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
	fyID := r.URL.Query().Get("fy")
	if fyID != "" && !uuidPattern.MatchString(fyID) {
		httpapi.WriteError(w, r, requestInvalid("fy must be a valid id."))
		return
	}
	partyID := r.URL.Query().Get("party_id")
	if partyID != "" && !uuidPattern.MatchString(partyID) {
		httpapi.WriteError(w, r, requestInvalid("party_id must be a valid id."))
		return
	}
	page, err := h.service.ListPage(r.Context(), fyID, ListOptions{
		PartyID: partyID,
		Search:  keyset.SanitizeSearch(r.URL.Query().Get("search")),
		Limit:   keyset.ClampLimit(r.URL.Query().Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		Cursor:  r.URL.Query().Get("cursor"),
	})
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	// Route-ID-first: the compact metadata read and the document version
	// resolve start TOGETHER (independent queries on independent
	// connections).
	id := r.PathValue("id")
	var (
		view *PurchaseView
		doc  *documents.DocumentVersion
		vErr error
		dErr error
		wg   sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		view, vErr = h.service.View(r.Context(), id)
	}()
	go func() {
		defer wg.Done()
		if h.documents != nil {
			doc, dErr = h.documents.PurchaseDocumentVersion(r.Context(), id)
		}
	}()
	wg.Wait()
	if vErr != nil {
		httpapi.WriteError(w, r, vErr)
		return
	}
	if dErr != nil {
		httpapi.WriteError(w, r, dErr)
		return
	}
	view.Document = doc
	httpapi.WriteJSON(w, http.StatusOK, view)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var input CreateInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	result, err := h.service.Create(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, result)
}

func (h *Handler) pay(w http.ResponseWriter, r *http.Request) {
	var input PayInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	input.PurchaseID = r.PathValue("id")
	if err := h.service.Pay(r.Context(), actorID(r), input); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) recovery(w http.ResponseWriter, r *http.Request) {
	var input RecoveryInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	billNumber, err := h.service.CreateTradeInBill(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]string{"bill_number": billNumber})
}

// actorID returns the authenticated user id for the request.
func actorID(r *http.Request) string {
	if auth := authorization.FromRequest(r); auth != nil {
		return auth.User.ID
	}
	return ""
}
