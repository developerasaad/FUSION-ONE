// Copyright (c) 2026 developerasaad
// All rights reserved.

package sales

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

// Handler serves the sales + proformas HTTP API.
type Handler struct {
	service     *Service
	documents   *documents.Service // canonical document version issuer (detail responses)
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the sales handler. documents resolves the canonical
// document versions exposed on detail responses (nil disables the field —
// the version is then simply absent). permissions maps a permission key to
// a middleware enforcing it.
func NewHandler(service *Service, documents *documents.Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, documents: documents, permissions: permissions}
}

// RegisterRoutes mounts the sales and proforma endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	list := h.permission("sales.read", h.list)
	get := h.permission("sales.read", h.get)
	create := h.permission("sales.create", h.create)
	update := h.permission("sales.update", h.update)
	cancel := h.permission("sales.cancel", h.cancel)
	del := h.permission("sales.delete", h.del)

	router.Handle(http.MethodGet, "/api/sales", list)
	router.Handle(http.MethodGet, "/api/sales/{id}", get)
	router.Handle(http.MethodGet, "/api/sales/{id}/edit", h.permission("sales.read", h.getEdit))
	router.Handle(http.MethodPost, "/api/sales", wrap(create))
	router.Handle(http.MethodPut, "/api/sales/{id}", wrap(update))
	router.Handle(http.MethodPost, "/api/sales/{id}/cancel", wrap(cancel))
	router.Handle(http.MethodDelete, "/api/sales/{id}", wrap(del))
	router.Handle(http.MethodGet, "/api/trade-ins", h.permission("sales.read", h.listTradeIns))

	listProformas := h.permission("proformas.read", h.listProformas)
	getProforma := h.permission("proformas.read", h.getProforma)
	createProforma := h.permission("proformas.create", h.createProforma)
	updateProforma := h.permission("proformas.update", h.updateProforma)
	voidProforma := h.permission("proformas.void", h.voidProforma)

	router.Handle(http.MethodGet, "/api/proformas", listProformas)
	router.Handle(http.MethodGet, "/api/proformas/{id}", getProforma)
	router.Handle(http.MethodGet, "/api/proformas/{id}/edit", h.permission("proformas.read", h.getProformaEdit))
	router.Handle(http.MethodPost, "/api/proformas", wrap(createProforma))
	router.Handle(http.MethodPut, "/api/proformas/{id}", wrap(updateProforma))
	router.Handle(http.MethodPost, "/api/proformas/{id}/void", wrap(voidProforma))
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
	q := r.URL.Query()
	opts := ListOptions{
		PartyID: q.Get("party_id"),
		Search:  keyset.SanitizeSearch(q.Get("search")),
		Limit:   keyset.ClampLimit(q.Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		Cursor:  q.Get("cursor"),
	}
	page, err := h.service.ListPage(r.Context(), q.Get("fy"), opts)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

// listTradeIns serves the Exchange register (one bounded page of the
// effective financial year's trade-ins).
func (h *Handler) listTradeIns(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page, err := h.service.ListTradeInsPage(r.Context(), q.Get("fy"),
		keyset.ClampLimit(q.Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		q.Get("cursor"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	// Route-ID-first: the compact metadata read and the document version
	// resolve start TOGETHER (independent queries on independent
	// connections) — the PDF pipeline never waits for the metadata (nor
	// the reverse).
	id := r.PathValue("id")
	var (
		view *SaleView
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
			doc, dErr = h.documents.SaleDocumentVersion(r.Context(), id)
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

// getEdit serves the complete editable representation (the Edit route
// only — the compact detail never carries the editor arrays).
func (h *Handler) getEdit(w http.ResponseWriter, r *http.Request) {
	view, err := h.service.EditView(r.Context(), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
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

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	var input UpdateInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	input.SaleID = r.PathValue("id")
	if err := h.service.Update(r.Context(), actorID(r), input); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) cancel(w http.ResponseWriter, r *http.Request) {
	result, err := h.service.Cancel(r.Context(), actorID(r), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, result)
}

func (h *Handler) del(w http.ResponseWriter, r *http.Request) {
	if err := h.service.Delete(r.Context(), actorID(r), r.PathValue("id")); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listProformas(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page, err := h.service.ListProformasPage(r.Context(), q.Get("fy"), keyset.SanitizeSearch(q.Get("search")),
		keyset.ClampLimit(q.Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		q.Get("cursor"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) getProforma(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var (
		view *ProformaView
		doc  *documents.DocumentVersion
		vErr error
		dErr error
		wg   sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		view, vErr = h.service.ViewProforma(r.Context(), id)
	}()
	go func() {
		defer wg.Done()
		if h.documents != nil {
			doc, dErr = h.documents.ProformaDocumentVersion(r.Context(), id)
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

// getProformaEdit serves the complete editable quotation representation
// (the Edit route only).
func (h *Handler) getProformaEdit(w http.ResponseWriter, r *http.Request) {
	view, err := h.service.EditProformaView(r.Context(), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, view)
}

func (h *Handler) createProforma(w http.ResponseWriter, r *http.Request) {
	var input CreateProformaInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	result, err := h.service.CreateProforma(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, result)
}

func (h *Handler) updateProforma(w http.ResponseWriter, r *http.Request) {
	var input UpdateProformaInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	input.ProformaID = r.PathValue("id")
	if err := h.service.UpdateProforma(r.Context(), actorID(r), input); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) voidProforma(w http.ResponseWriter, r *http.Request) {
	if err := h.service.VoidProforma(r.Context(), actorID(r), r.PathValue("id")); err != nil {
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
