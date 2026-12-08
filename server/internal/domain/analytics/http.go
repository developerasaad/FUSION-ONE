// Copyright (c) 2026 developerasaad
// All rights reserved.

// The analytics HTTP API: permission-gated GET endpoints for the five
// analytics tab surfaces and the dashboard. (The operational alert feed
// lives in the alerts domain — /api/alerts — since migration 0067.)
package analytics

import (
	"fmt"
	"net/http"
	"strconv"

	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
)

// Handler serves the analytics HTTP API.
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the analytics handler. permissions maps a permission
// key to a middleware enforcing it.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the analytics endpoints. All GET, read-only,
// session+permission gated (any authenticated app user with
// analytics.read): the five tab surfaces, the dashboard, and the four
// paginated register reads (the ONE canonical register contract —
// bounded keyset pages; summary metrics and detailed records are
// separate read concerns).
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	overview := h.permission("analytics.read", h.overview)
	sales := h.permission("analytics.read", h.sales)
	money := h.permission("analytics.read", h.money)
	inventory := h.permission("analytics.read", h.inventory)
	purchase := h.permission("analytics.read", h.purchase)
	dashboard := h.permission("analytics.read", h.dashboard)

	router.Handle(http.MethodGet, "/api/analytics/overview", overview)
	router.Handle(http.MethodGet, "/api/analytics/sales", sales)
	router.Handle(http.MethodGet, "/api/analytics/money", money)
	router.Handle(http.MethodGet, "/api/analytics/inventory", inventory)
	router.Handle(http.MethodGet, "/api/analytics/purchase", purchase)
	router.Handle(http.MethodGet, "/api/dashboard", dashboard)

	router.Handle(http.MethodGet, "/api/analytics/sales/register", h.permission("analytics.read", h.salesRegister))
	router.Handle(http.MethodGet, "/api/analytics/money/register", h.permission("analytics.read", h.moneyRegister))
	router.Handle(http.MethodGet, "/api/analytics/purchase/register", h.permission("analytics.read", h.purchaseRegister))
	router.Handle(http.MethodGet, "/api/analytics/inventory/register", h.permission("analytics.read", h.inventoryRegister))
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

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	resp, err := h.service.Overview(r.Context(), q.Get("fy"), q.Get("period"), q.Get("from"), q.Get("to"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) sales(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	resp, err := h.service.Sales(r.Context(), q.Get("fy"), q.Get("period"), q.Get("from"), q.Get("to"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) money(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	resp, err := h.service.Money(r.Context(), q.Get("fy"), q.Get("period"), q.Get("from"), q.Get("to"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) inventory(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	resp, err := h.service.Inventory(r.Context(), q.Get("fy"), q.Get("period"), q.Get("from"), q.Get("to"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) purchase(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	resp, err := h.service.Purchase(r.Context(), q.Get("fy"), q.Get("period"), q.Get("from"), q.Get("to"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

// dashboard serves the dashboard's bounded section reads (the progressive
// load architecture): section selects the workload; period/view/kind are
// strictly validated typed selectors (never client-defined fields, SQL
// fragments or a generic query language). The superseded combined response
// (no section parameter) is retired — every consumer uses the sections.
func (h *Handler) dashboard(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	section := q.Get("section")
	fy := q.Get("fy")
	period := q.Get("period")

	var resp any
	var err error
	switch section {
	case "summary":
		resp, err = h.service.DashboardSummary(r.Context(), fy, period)
	case "business_activity":
		resp, err = h.service.DashboardBusinessActivity(r.Context(), fy, period, q.Get("view"))
	case "payment_overview":
		resp, err = h.service.DashboardPaymentOverview(r.Context(), fy, period, q.Get("kind"))
	case "stock":
		resp, err = h.service.DashboardStock(r.Context(), fy)
	case "recent_activity":
		resp, err = h.service.DashboardRecentActivity(r.Context(), fy)
	case "":
		httpapi.WriteError(w, r, apperrors.New("SECTION_INVALID", 400, apperrors.CategoryValidation,
			"The dashboard requires a \"section\" parameter (summary, business_activity, payment_overview, stock or recent_activity)."))
		return
	default:
		httpapi.WriteError(w, r, apperrors.New("SECTION_INVALID", 400, apperrors.CategoryValidation,
			fmt.Sprintf("Unknown dashboard section %q.", section)))
		return
	}
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

// registerQueryParams extracts the shared register request params.
func registerQueryParams(r *http.Request) (fy, preset, from, to, cursor string, limit int) {
	q := r.URL.Query()
	rawLimit := q.Get("limit")
	limit, _ = strconv.Atoi(rawLimit)
	return q.Get("fy"), q.Get("period"), q.Get("from"), q.Get("to"), q.Get("cursor"), limit
}

func (h *Handler) salesRegister(w http.ResponseWriter, r *http.Request) {
	fy, preset, from, to, cursor, limit := registerQueryParams(r)
	resp, err := h.service.SalesRegister(r.Context(), fy, preset, from, to, cursor, limit)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) moneyRegister(w http.ResponseWriter, r *http.Request) {
	fy, preset, from, to, cursor, limit := registerQueryParams(r)
	resp, err := h.service.MoneyRegister(r.Context(), fy, preset, from, to, cursor, limit)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) purchaseRegister(w http.ResponseWriter, r *http.Request) {
	fy, preset, from, to, cursor, limit := registerQueryParams(r)
	q := r.URL.Query()
	resp, err := h.service.PurchaseRegister(r.Context(), fy, preset, from, to, cursor, limit, PurchaseRegisterQuery{
		Search:   q.Get("search"),
		Supplier: q.Get("supplier"),
		Status:   q.Get("status"),
		Sort:     q.Get("sort"),
	})
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) inventoryRegister(w http.ResponseWriter, r *http.Request) {
	fy, preset, from, to, cursor, limit := registerQueryParams(r)
	resp, err := h.service.InventoryRegister(r.Context(), fy, preset, from, to, cursor, limit)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, resp)
}
