// Copyright (c) 2026 developerasaad
// All rights reserved.

package payments

import (
	"encoding/json"
	"net/http"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/keyset"
)

// Handler serves the payments + accounts HTTP API.
type Handler struct {
	service     *Service
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the payments handler. permissions maps a permission
// key to a middleware enforcing it.
func NewHandler(service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, permissions: permissions}
}

// RegisterRoutes mounts the payments + accounts endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	register := h.permission("payments.read", h.register)
	saleHistory := h.permission("payments.read", h.saleHistory)
	purchaseHistory := h.permission("payments.read", h.purchaseHistory)
	receive := h.permission("payments.create", h.receive)

	accounts := h.permission("accounts.read", h.listBankAccounts)
	modes := h.permission("accounts.read", h.listPaymentModes)
	summary := h.permission("accounts.read", h.accountSummary)
	history := h.permission("accounts.read", h.accountHistory)
	salePaymentContext := h.permission("payments.read", h.salePaymentContext)
	purchasePaymentContext := h.permission("payments.read", h.purchasePaymentContext)

	createAccount := h.permission("accounts.write", h.createBankAccount)
	renameAccount := h.permission("accounts.write", h.renameBankAccount)
	createMode := h.permission("accounts.write", h.createPaymentMode)
	deleteMode := h.permission("accounts.write", h.deletePaymentMode)
	addFunds := h.permission("accounts.write", h.addFunds)
	transferFunds := h.permission("accounts.write", h.transferFunds)

	router.Handle(http.MethodGet, "/api/payments", register)
	router.Handle(http.MethodGet, "/api/sales/{id}/payments", saleHistory)
	router.Handle(http.MethodGet, "/api/purchases/{id}/payments", purchaseHistory)
	router.Handle(http.MethodGet, "/api/sales/{id}/payment-context", salePaymentContext)
	router.Handle(http.MethodGet, "/api/purchases/{id}/payment-context", purchasePaymentContext)
	router.Handle(http.MethodPost, "/api/sales/{id}/payments", wrap(receive))

	router.Handle(http.MethodGet, "/api/bank-accounts", accounts)
	router.Handle(http.MethodPost, "/api/bank-accounts", wrap(createAccount))
	router.Handle(http.MethodPut, "/api/bank-accounts/{id}", wrap(renameAccount))
	router.Handle(http.MethodGet, "/api/payment-modes", modes)
	router.Handle(http.MethodPost, "/api/payment-modes", wrap(createMode))
	router.Handle(http.MethodDelete, "/api/payment-modes/{id}", wrap(deleteMode))
	router.Handle(http.MethodGet, "/api/accounts/summary", summary)
	router.Handle(http.MethodGet, "/api/accounts/{id}/history", history)
	router.Handle(http.MethodPost, "/api/accounts/add-funds", wrap(addFunds))
	router.Handle(http.MethodPost, "/api/accounts/transfer-funds", wrap(transferFunds))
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

func (h *Handler) register(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page, err := h.service.RegisterPage(r.Context(), q.Get("direction"), q.Get("fy"),
		keyset.SanitizeSearch(q.Get("search")),
		keyset.ClampLimit(q.Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		q.Get("cursor"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) saleHistory(w http.ResponseWriter, r *http.Request) {
	rows, err := h.service.SaleHistory(r.Context(), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"payments": rows})
}

func (h *Handler) purchaseHistory(w http.ResponseWriter, r *http.Request) {
	rows, err := h.service.PurchaseHistory(r.Context(), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"payments": rows})
}

func (h *Handler) receive(w http.ResponseWriter, r *http.Request) {
	var input ReceiveInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	input.SaleID = r.PathValue("id")
	if err := h.service.Receive(r.Context(), actorID(r), input); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) listBankAccounts(w http.ResponseWriter, r *http.Request) {
	accounts, err := h.service.ListBankAccounts(r.Context())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"accounts": accounts})
}

func (h *Handler) createBankAccount(w http.ResponseWriter, r *http.Request) {
	var input CreateBankAccountInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	account, err := h.service.CreateBankAccount(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"account": account})
}

func (h *Handler) renameBankAccount(w http.ResponseWriter, r *http.Request) {
	var input CreateBankAccountInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	account, err := h.service.RenameBankAccount(r.Context(), actorID(r), r.PathValue("id"), input.Name)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"account": account})
}

func (h *Handler) listPaymentModes(w http.ResponseWriter, r *http.Request) {
	modes, err := h.service.ListPaymentModes(r.Context())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"modes": modes})
}

func (h *Handler) createPaymentMode(w http.ResponseWriter, r *http.Request) {
	var input CreatePaymentModeInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	mode, err := h.service.CreatePaymentMode(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"mode": mode})
}

func (h *Handler) deletePaymentMode(w http.ResponseWriter, r *http.Request) {
	if err := h.service.DeletePaymentMode(r.Context(), actorID(r), r.PathValue("id")); err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) salePaymentContext(w http.ResponseWriter, r *http.Request) {
	ctx, err := h.service.PaymentContext(r.Context(), "sale", r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, ctx)
}

func (h *Handler) purchasePaymentContext(w http.ResponseWriter, r *http.Request) {
	ctx, err := h.service.PaymentContext(r.Context(), "purchase", r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, ctx)
}

func (h *Handler) accountSummary(w http.ResponseWriter, r *http.Request) {
	balances, err := h.service.ListAccountBalances(r.Context(), r.URL.Query().Get("fy"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, balances)
}

func (h *Handler) accountHistory(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page, err := h.service.AccountHistoryPage(r.Context(), r.PathValue("id"), q.Get("fy"),
		keyset.ClampLimit(q.Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		q.Get("cursor"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) addFunds(w http.ResponseWriter, r *http.Request) {
	var input AddFundsInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	fundID, err := h.service.AddFunds(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]string{"fund_id": fundID})
}

func (h *Handler) transferFunds(w http.ResponseWriter, r *http.Request) {
	var input TransferFundsInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	transferID, err := h.service.TransferFunds(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]string{"transfer_id": transferID})
}

// actorID returns the authenticated user id for the request.
func actorID(r *http.Request) string {
	if auth := authorization.FromRequest(r); auth != nil {
		return auth.User.ID
	}
	return ""
}
