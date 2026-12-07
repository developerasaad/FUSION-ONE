// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"net/http"
	"sort"
	"strings"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// Router is a thin method-aware wrapper over http.ServeMux. A pattern may
// carry one handler per HTTP method; the dispatcher enforces the method and
// renders the canonical error envelope for mismatches. Path parameters are
// read with r.PathValue as in the standard mux.
type Router struct {
	mux    *http.ServeMux
	routes map[string]map[string]http.HandlerFunc
}

// NewRouter creates an empty router.
func NewRouter() *Router {
	return &Router{mux: http.NewServeMux(), routes: make(map[string]map[string]http.HandlerFunc)}
}

// Handle registers handler for exactly one HTTP method at the pattern.
// Registering the same method twice for one pattern is a programming error
// and panics. HEAD requests are served by GET handlers. Any other method
// receives the canonical API_METHOD_NOT_ALLOWED envelope.
func (rt *Router) Handle(method string, pattern string, handler http.HandlerFunc) {
	methods, ok := rt.routes[pattern]
	if !ok {
		methods = make(map[string]http.HandlerFunc)
		rt.routes[pattern] = methods
		rt.mux.HandleFunc(pattern, rt.dispatch(pattern))
	}
	if _, exists := methods[method]; exists {
		panic("httpapi: route " + method + " " + pattern + " registered twice")
	}
	methods[method] = handler
}

// HandleFunc registers a handler that receives every method (for
// method-agnostic endpoints such as webhooks).
func (rt *Router) HandleFunc(pattern string, handler http.HandlerFunc) {
	rt.mux.HandleFunc(pattern, handler)
}

func (rt *Router) dispatch(pattern string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		methods := rt.routes[pattern]
		if handler, ok := methods[r.Method]; ok {
			handler(w, r)
			return
		}
		if r.Method == http.MethodHead {
			if handler, ok := methods[http.MethodGet]; ok {
				handler(w, r)
				return
			}
		}
		allowed := make([]string, 0, len(methods))
		for method := range methods {
			allowed = append(allowed, method)
		}
		sort.Strings(allowed)
		WriteError(w, r, apperrors.MethodNotAllowed().WithDetail("allowed", strings.Join(allowed, ", ")))
	}
}

// ServeHTTP implements http.Handler.
func (rt *Router) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rt.mux.ServeHTTP(w, r)
}
