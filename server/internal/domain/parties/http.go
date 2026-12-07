// Copyright (c) 2026 developerasaad
// All rights reserved.

package parties

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"fusionone.com/server/internal/platform/authorization"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/keyset"
)

// uuidPattern is the standard UUID form used by every id filter.
var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// Handler serves the party HTTP API. The party-document routes keep the
// exact product paths (the frontend's party-documents client ports
// unchanged at cutover); every document request re-verifies
// document.party_id — a document id alone never suffices. The browser
// receives document metadata and decrypted bytes — never storage
// credentials, encryption keys, object paths or public URLs.
type Handler struct {
	service     *Service
	documents   *DocumentsService
	permissions map[string]func(http.HandlerFunc) http.HandlerFunc
}

// NewHandler creates the party handler. permissions maps a permission key
// to a middleware enforcing it.
func NewHandler(service *Service, documents *DocumentsService, permissions map[string]func(http.HandlerFunc) http.HandlerFunc) *Handler {
	return &Handler{service: service, documents: documents, permissions: permissions}
}

// RegisterRoutes mounts the party endpoints.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	list := h.permission("parties.read", h.list)
	ledger := h.permission("parties.read", h.ledger)
	search := h.permission("parties.read", h.search)
	get := h.permission("parties.read", h.get)
	create := h.permission("parties.create", h.create)
	update := h.permission("parties.update", h.update)

	docList := h.permission("parties.read", h.documentList)
	docUpload := h.permission("parties.update", h.documentUpload)
	docFile := h.permission("parties.read", h.documentFile)
	docReplace := h.permission("parties.update", h.documentReplace)
	docArchive := h.permission("parties.update", h.documentArchive)

	router.Handle(http.MethodGet, "/api/parties", list)
	router.Handle(http.MethodGet, "/api/parties/{id}", get)
	router.Handle(http.MethodGet, "/api/parties/ledger", ledger)
	router.Handle(http.MethodGet, "/api/parties/search", search)
	router.Handle(http.MethodPost, "/api/parties", wrap(create))
	router.Handle(http.MethodPut, "/api/parties/{id}", wrap(update))

	router.Handle(http.MethodGet, "/api/parties/{partyId}/documents", docList)
	router.Handle(http.MethodPost, "/api/parties/{partyId}/documents", wrap(docUpload))
	router.Handle(http.MethodGet, "/api/parties/{partyId}/documents/{documentId}/preview", docFile)
	router.Handle(http.MethodGet, "/api/parties/{partyId}/documents/{documentId}/download", docFile)
	router.Handle(http.MethodPost, "/api/parties/{partyId}/documents/{documentId}/replace", wrap(docReplace))
	router.Handle(http.MethodPost, "/api/parties/{partyId}/documents/{documentId}/archive", wrap(docArchive))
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
	page, err := h.service.ListPage(r.Context(), keyset.SanitizeSearch(q.Get("search")),
		keyset.ClampLimit(q.Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		q.Get("cursor"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

// get serves ONE party by id — the narrow label-resolution read (§43);
// unknown ids are the friendly PARTY_NOT_FOUND.
func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	party, err := h.service.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"party": party})
}

func (h *Handler) search(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query().Get("q")
	limit, err := strconv.Atoi(r.URL.Query().Get("limit"))
	if err != nil {
		limit = 20
	}
	offset, err := strconv.Atoi(r.URL.Query().Get("offset"))
	if err != nil {
		offset = 0
	}
	result, err := h.service.Search(r.Context(), query, limit, offset)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, result)
}

// ledger serves the per-party dues projection of the effective financial
// year — the server-side fold that replaces the client-side computation
// over two full unscoped sales/purchases lists. fy is optional (absent →
// the open year; malformed → 400; a well-formed id matching no year → 404
// FY_NOT_FOUND; an upcoming year → 422 FY_UPCOMING).
func (h *Handler) ledger(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page, err := h.service.LedgerPage(r.Context(), q.Get("fy"),
		keyset.ClampLimit(q.Get("limit"), keyset.DefaultLimit, keyset.MinLimit, keyset.MaxLimit),
		q.Get("cursor"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var input CreateInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	party, err := h.service.Create(r.Context(), actorID(r), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"party": party})
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	var input UpdateInput
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid JSON request body is required."))
		return
	}
	party, err := h.service.Update(r.Context(), actorID(r), r.PathValue("id"), input)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"party": party})
}

func (h *Handler) documentList(w http.ResponseWriter, r *http.Request) {
	documents, err := h.documents.ListDocuments(r.Context(), r.PathValue("partyId"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"documents": documents})
}

func (h *Handler) documentUpload(w http.ResponseWriter, r *http.Request) {
	fileName, data, err := readMultipartFile(r, h.documents.maxFile)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	ctx := withActor(r.Context(), actorID(r))
	document, err := h.documents.UploadDocument(ctx, r.PathValue("partyId"), fileName, data)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"document": document})
}

func (h *Handler) documentFile(w http.ResponseWriter, r *http.Request) {
	disposition := "inline"
	if strings.HasSuffix(r.URL.Path, "/download") {
		disposition = "attachment"
	}
	file, err := h.documents.GetDocumentFile(r.Context(), r.PathValue("partyId"), r.PathValue("documentId"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", file.Record.MimeType)
	w.Header().Set("Content-Length", strconv.Itoa(len(file.Plaintext)))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Disposition",
		fmt.Sprintf("%s; filename*=UTF-8''%s", disposition, dispositionFilename(file.Record.FileName)))
	w.WriteHeader(http.StatusOK)
	w.Write(file.Plaintext)
}

func (h *Handler) documentReplace(w http.ResponseWriter, r *http.Request) {
	fileName, data, err := readMultipartFile(r, h.documents.maxFile)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	ctx := withActor(r.Context(), actorID(r))
	document, archived, err := h.documents.ReplaceDocument(ctx,
		r.PathValue("partyId"), r.PathValue("documentId"), fileName, data)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"document": document, "archived": archived})
}

func (h *Handler) documentArchive(w http.ResponseWriter, r *http.Request) {
	ctx := withActor(r.Context(), actorID(r))
	document, err := h.documents.ArchiveDocument(ctx,
		r.PathValue("partyId"), r.PathValue("documentId"))
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"document": document})
}

// readMultipartFile reads the single 'file' part of a multipart request
// with the size limit enforced WHILE STREAMING (never after buffering).
func readMultipartFile(r *http.Request, maxBytes int64) (string, []byte, error) {
	reader, err := r.MultipartReader()
	if err != nil {
		return "", nil, fileRequired()
	}
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			return "", nil, fileRequired()
		}
		if err != nil {
			return "", nil, fileInvalid("The upload was interrupted. Please try again.")
		}
		if part.FormName() != "file" {
			io.Copy(io.Discard, part)
			continue
		}
		fileName := part.FileName()
		data, err := readAllBounded(part, maxBytes)
		if err != nil {
			return "", nil, err
		}
		if len(data) == 0 {
			return "", nil, fileRequired()
		}
		return fileName, data, nil
	}
}

// readAllBounded reads to EOF, failing as soon as the accumulated size
// exceeds the cap (the stream is never fully buffered past the limit).
func readAllBounded(reader io.Reader, maxBytes int64) ([]byte, error) {
	data := make([]byte, 0, 64*1024)
	buffer := make([]byte, 64*1024)
	for {
		n, err := reader.Read(buffer)
		if n > 0 {
			data = append(data, buffer[:n]...)
			if int64(len(data)) > maxBytes {
				return nil, fileTooLarge(maxBytes)
			}
		}
		if err == io.EOF {
			return data, nil
		}
		if err != nil {
			return nil, fileInvalid("The upload was interrupted. Please try again.")
		}
	}
}

// dispositionFilename is the RFC 6266 quoted-string escape for
// Content-Disposition filenames.
func dispositionFilename(name string) string {
	cleaned := make([]rune, 0, len(name))
	for _, char := range name {
		if char < 0x20 || char == 0x7f || char == '"' || char == '\\' {
			cleaned = append(cleaned, '_')
			continue
		}
		cleaned = append(cleaned, char)
	}
	return url.PathEscape(string(cleaned))
}

// actorID returns the authenticated user id for the request.
func actorID(r *http.Request) string {
	if auth := authorization.FromRequest(r); auth != nil {
		return auth.User.ID
	}
	return ""
}
