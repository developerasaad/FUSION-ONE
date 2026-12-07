// Copyright (c) 2026 developerasaad
// All rights reserved.

// The documents HTTP API: permission-gated PDF endpoints for invoices,
// payment receipts, and payment statements.
package documents

import (
	"fmt"
	"net/http"

	"fusionone.com/server/internal/platform/httpapi"
)

// Handler serves the documents HTTP API.
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the documents handler. permissions maps a permission
// key to a middleware enforcing it.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the document endpoints. GET-only (documents are
// rendered, never stored), session+permission gated per family:
// sales/purchases/proformas read for the three invoice flavors,
// payments.read for receipts and statements.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	saleInvoice := h.permission("sales.read", h.saleInvoice)
	purchaseInvoice := h.permission("purchases.read", h.purchaseInvoice)
	proformaInvoice := h.permission("proformas.read", h.proformaInvoice)
	receiptIn := h.permission("payments.read", h.receiptIn)
	receiptOut := h.permission("payments.read", h.receiptOut)
	statementIn := h.permission("payments.read", h.statementIn)
	statementOut := h.permission("payments.read", h.statementOut)

	router.Handle(http.MethodGet, "/api/documents/sale/{id}", saleInvoice)
	router.Handle(http.MethodGet, "/api/documents/purchase/{id}", purchaseInvoice)
	router.Handle(http.MethodGet, "/api/documents/proforma/{id}", proformaInvoice)
	router.Handle(http.MethodGet, "/api/documents/receipt/in/{id}", receiptIn)
	router.Handle(http.MethodGet, "/api/documents/receipt/out/{id}", receiptOut)
	router.Handle(http.MethodGet, "/api/documents/statement/in/{id}", statementIn)
	router.Handle(http.MethodGet, "/api/documents/statement/out/{id}", statementOut)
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

func (h *Handler) saleInvoice(w http.ResponseWriter, r *http.Request) {
	doc, notModified, err := h.service.LoadSaleInvoice(r.Context(), r.PathValue("id"), r.Header.Get("If-None-Match"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if notModified {
		writeNotModified(w, doc.Version)
		return
	}
	writePDF(w, r, doc)
}

func (h *Handler) purchaseInvoice(w http.ResponseWriter, r *http.Request) {
	doc, notModified, err := h.service.LoadPurchaseInvoice(r.Context(), r.PathValue("id"), r.Header.Get("If-None-Match"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if notModified {
		writeNotModified(w, doc.Version)
		return
	}
	writePDF(w, r, doc)
}

func (h *Handler) proformaInvoice(w http.ResponseWriter, r *http.Request) {
	doc, notModified, err := h.service.LoadProformaInvoice(r.Context(), r.PathValue("id"), r.Header.Get("If-None-Match"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if notModified {
		writeNotModified(w, doc.Version)
		return
	}
	writePDF(w, r, doc)
}

func (h *Handler) receiptIn(w http.ResponseWriter, r *http.Request) {
	doc, notModified, err := h.service.LoadPaymentReceipt(r.Context(), r.PathValue("id"), PaymentIn, r.Header.Get("If-None-Match"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if notModified {
		writeNotModified(w, doc.Version)
		return
	}
	writePDF(w, r, doc)
}

func (h *Handler) receiptOut(w http.ResponseWriter, r *http.Request) {
	doc, notModified, err := h.service.LoadPaymentReceipt(r.Context(), r.PathValue("id"), PaymentOut, r.Header.Get("If-None-Match"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if notModified {
		writeNotModified(w, doc.Version)
		return
	}
	writePDF(w, r, doc)
}

func (h *Handler) statementIn(w http.ResponseWriter, r *http.Request) {
	doc, notModified, err := h.service.LoadPaymentStatement(r.Context(), r.PathValue("id"), PaymentIn, r.Header.Get("If-None-Match"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if notModified {
		writeNotModified(w, doc.Version)
		return
	}
	writePDF(w, r, doc)
}

func (h *Handler) statementOut(w http.ResponseWriter, r *http.Request) {
	doc, notModified, err := h.service.LoadPaymentStatement(r.Context(), r.PathValue("id"), PaymentOut, r.Header.Get("If-None-Match"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if notModified {
		writeNotModified(w, doc.Version)
		return
	}
	writePDF(w, r, doc)
}

func writePDF(w http.ResponseWriter, r *http.Request, doc PreparedDocument) {
	w.Header().Set("Content-Type", doc.MimeType)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", doc.FileName))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(doc.PDF)))
	if doc.BrandingDegraded {
		// A fail-soft render with CONFIGURED branding that failed to load:
		// signal the client so it never durable-caches this artifact under
		// the canonical version (the frontend acquisition layer checks this
		// header before persisting to its PDF artifact cache).
		w.Header().Set("X-Branding-Degraded", "true")
		w.Header().Set("X-Document-Version", doc.Version)
	} else if doc.Version != "" {
		// The canonical document version this artifact was rendered under:
		// the strong ETag validator (same version → byte-identical PDF) and
		// the self-describing header for clients not using validators.
		w.Header().Set("ETag", etagValue(doc.Version))
		w.Header().Set("X-Document-Version", doc.Version)
	}
	// no-store keeps the browser HTTP cache out of the document freshness
	// path entirely: revalidation happens through explicit If-None-Match
	// from the frontend acquisition layer (or not at all), never through
	// silent browser-cache reuse.
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(doc.PDF)
}
