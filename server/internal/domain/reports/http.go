// Copyright (c) 2026 developerasaad
// All rights reserved.

// The reports HTTP API: permission-gated GET endpoints serving the Excel
// report exports as downloads with store-branded filenames.
package reports

import (
	"fmt"
	"net/http"

	"fusionone.com/server/internal/platform/httpapi"
)

// Handler serves the reports HTTP API.
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the reports handler.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the export endpoints. GET-only; reports.read.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	export := h.permission("reports.read", h.export)
	router.Handle(http.MethodGet, "/api/reports/{report}/export", export)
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

func (h *Handler) export(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	report, err := h.service.Export(r.Context(), ReportID(r.PathValue("report")), q.Get("fy"), q.Get("preset"), q.Get("from"), q.Get("to"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", report.MimeType)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", report.Filename))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(report.Bytes)))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(report.Bytes)
}
