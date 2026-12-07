// Copyright (c) 2026 developerasaad
// All rights reserved.

// The ONE central Meta error classifier: every provider failure is
// classified here and mapped to a job-level action:
//
//	retry        — transient/rate-limited; the durable job retries with backoff
//	terminal     — definite permanent failure for this message
//	operator     — pause + operator attention (auth/account configuration)
//	ambiguous    — outcome cannot be proven; NEVER auto-retried
//
// Classifications follow the documented Cloud API error-code semantics.
// Meta REUSES the OAuthException TYPE for non-auth validation rejections
// (e.g. HTTP 400 + code 100 "Invalid parameter"): the 400/code-100 trap —
// the type is only trusted as authentication evidence when no numeric code
// is present or HTTP explicitly says unauthorized/forbidden.
package meta

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"syscall"
)

// ErrorCategory is the semantic classification of a Meta failure.
type ErrorCategory string

const (
	CategoryTransient             ErrorCategory = "transient"
	CategoryRateLimited           ErrorCategory = "rate_limited"
	CategoryAuthentication        ErrorCategory = "authentication"
	CategoryAccountConfiguration  ErrorCategory = "account_configuration"
	CategoryTemplateConfiguration ErrorCategory = "template_configuration"
	CategoryRecipientPermanent    ErrorCategory = "recipient_permanent"
	CategoryBusinessData          ErrorCategory = "business_data"
	CategoryServiceWindowExpired  ErrorCategory = "service_window_expired"
	CategoryInvalidRequest        ErrorCategory = "invalid_request"
	CategoryUnknown               ErrorCategory = "unknown"
)

// ErrorAction is the mapped job-level action.
type ErrorAction string

const (
	ActionRetry     ErrorAction = "retry"
	ActionTerminal  ErrorAction = "terminal"
	ActionOperator  ErrorAction = "operator"
	ActionAmbiguous ErrorAction = "ambiguous"
)

// ErrorDetail is the parsed Meta error body (Meta-echoed fields only —
// never credentials, never request URLs/headers).
type ErrorDetail struct {
	Code           *string
	Subcode        *string
	Type           *string
	Message        *string
	Details        *string
	ErrorUserTitle *string
	ErrorUserMsg   *string
	FbtraceID      *string
	HTTPStatus     int
}

// Diagnostics are Meta's own validation diagnostics carried alongside a
// classification (safe to log and persist on job/delivery error rows).
type Diagnostics struct {
	Subcode        *string `json:"subcode,omitempty"`
	ErrorUserTitle *string `json:"errorUserTitle,omitempty"`
	ErrorUserMsg   *string `json:"errorUserMsg,omitempty"`
	Details        *string `json:"details,omitempty"`
	FbtraceID      *string `json:"fbtraceId,omitempty"`
	HTTPStatus     *int    `json:"httpStatus,omitempty"`
}

// ClassifiedError is the classification result.
type ClassifiedError struct {
	Category    ErrorCategory `json:"category"`
	Action      ErrorAction   `json:"action"`
	Code        string        `json:"code"`
	Message     string        `json:"message"`
	Diagnostics *Diagnostics  `json:"diagnostics,omitempty"`
}

// codeTableEntry is one row of the error-code table.
type codeTableEntry struct {
	category ErrorCategory
	action   ErrorAction
}

// codeTable is the error-code → (category, action) mapping per the
// documented Cloud API error-code table.
var codeTable = map[string]codeTableEntry{
	// Throttling / throughput — retry with backoff.
	"4":                 {CategoryRateLimited, ActionRetry},
	"80007":             {CategoryRateLimited, ActionRetry},
	"80008":             {CategoryRateLimited, ActionRetry},
	"130429":            {CategoryRateLimited, ActionRetry},
	"131048":            {CategoryRateLimited, ActionRetry},
	"131056":            {CategoryRateLimited, ActionRetry},
	"131064":            {CategoryRateLimited, ActionRetry},
	"130429#throttling": {CategoryRateLimited, ActionRetry},

	// Temporary provider conditions — documented "try again / retry" family.
	"1":      {CategoryTransient, ActionRetry},
	"2":      {CategoryTransient, ActionRetry},
	"131000": {CategoryTransient, ActionRetry},
	"131016": {CategoryTransient, ActionRetry},
	"133004": {CategoryTransient, ActionRetry},
	// Business account in maintenance mode — self-heals within ~1 minute;
	// bounded backoff retry, NOT a worker-wide operator condition.
	"131057": {CategoryTransient, ActionRetry},

	// Authentication / permission — operator fixes credentials.
	"0":      {CategoryAuthentication, ActionOperator},
	"3":      {CategoryAuthentication, ActionOperator},
	"10":     {CategoryAuthentication, ActionOperator},
	"190":    {CategoryAuthentication, ActionOperator},
	"200":    {CategoryAuthentication, ActionOperator},
	"131005": {CategoryAuthentication, ActionOperator},

	// Account-level problems — operator attention.
	"131045":  {CategoryAccountConfiguration, ActionOperator},
	"131042":  {CategoryAccountConfiguration, ActionOperator},
	"33":      {CategoryAccountConfiguration, ActionOperator},
	"368":     {CategoryAccountConfiguration, ActionOperator},
	"130497":  {CategoryAccountConfiguration, ActionOperator},
	"131031":  {CategoryAccountConfiguration, ActionOperator},
	"131063":  {CategoryAccountConfiguration, ActionOperator},
	"2388019": {CategoryAccountConfiguration, ActionOperator},

	// Template problems — permanent for this message until re-provisioned.
	"132000": {CategoryTemplateConfiguration, ActionTerminal},
	"132001": {CategoryTemplateConfiguration, ActionTerminal},
	"132005": {CategoryTemplateConfiguration, ActionTerminal},
	"132007": {CategoryTemplateConfiguration, ActionTerminal},
	"132012": {CategoryTemplateConfiguration, ActionTerminal},
	"132015": {CategoryTemplateConfiguration, ActionTerminal},
	"132016": {CategoryTemplateConfiguration, ActionTerminal},
	"131001": {CategoryInvalidRequest, ActionTerminal},
	// Template create/edit validation family — Meta labels these with the
	// OAuthException TYPE; they are validation rejections, never auth.
	"2388039": {CategoryTemplateConfiguration, ActionTerminal},
	"2388040": {CategoryTemplateConfiguration, ActionTerminal},
	"2388047": {CategoryTemplateConfiguration, ActionTerminal},
	"2388072": {CategoryTemplateConfiguration, ActionTerminal},
	"2388073": {CategoryTemplateConfiguration, ActionTerminal},
	"2388293": {CategoryTemplateConfiguration, ActionTerminal},
	"2388299": {CategoryTemplateConfiguration, ActionTerminal},
	// Graph API request-parameter validation — a REQUEST problem, NOT an
	// authentication problem (the 400/code-100 trap).
	"100":    {CategoryInvalidRequest, ActionTerminal},
	"131008": {CategoryInvalidRequest, ActionTerminal},
	"131009": {CategoryInvalidRequest, ActionTerminal},
	"135000": {CategoryInvalidRequest, ActionTerminal},
	// Unsupported message type — job-specific, permanent; never a pause.
	"131051": {CategoryInvalidRequest, ActionTerminal},

	// Recipient problems — permanent.
	"131026": {CategoryRecipientPermanent, ActionTerminal},
	"131021": {CategoryRecipientPermanent, ActionTerminal},
	"130403": {CategoryRecipientPermanent, ActionTerminal},
	"131050": {CategoryRecipientPermanent, ActionTerminal},
	"131049": {CategoryRecipientPermanent, ActionTerminal},

	// Customer-service window — terminal for free-form payment replies.
	"131047": {CategoryServiceWindowExpired, ActionTerminal},

	// Media — upload/processing failures transient; unsupported formats
	// are invalid requests.
	"131052": {CategoryTransient, ActionRetry},
	"131053": {CategoryInvalidRequest, ActionTerminal},
}

// composeMessage builds the most operator-useful line from Meta's
// diagnostic text fields: error_user_msg first, then the raw message, then
// error_data.details — each included once — with error_user_title prefixed
// as context when present.
func composeMessage(e ErrorDetail) string {
	var parts []string
	for _, p := range []*string{e.ErrorUserMsg, e.Message, e.Details} {
		if p == nil {
			continue
		}
		v := strings.TrimSpace(*p)
		if v == "" {
			continue
		}
		dup := false
		for _, existing := range parts {
			if existing == v {
				dup = true
				break
			}
		}
		if !dup {
			parts = append(parts, v)
		}
	}
	main := strings.Join(parts, " — ")
	if e.ErrorUserTitle != nil {
		title := strings.TrimSpace(*e.ErrorUserTitle)
		if title != "" && !strings.Contains(main, title) {
			main = title + ": " + main
		}
	}
	return main
}

// extractDiagnostics pulls the diagnostics Meta supplied (nil when none).
func extractDiagnostics(e ErrorDetail) *Diagnostics {
	d := &Diagnostics{}
	has := false
	if e.Subcode != nil {
		d.Subcode = e.Subcode
		has = true
	}
	if e.ErrorUserTitle != nil {
		d.ErrorUserTitle = e.ErrorUserTitle
		has = true
	}
	if e.ErrorUserMsg != nil {
		d.ErrorUserMsg = e.ErrorUserMsg
		has = true
	}
	if e.Details != nil {
		d.Details = e.Details
		has = true
	}
	if e.FbtraceID != nil {
		d.FbtraceID = e.FbtraceID
		has = true
	}
	if e.HTTPStatus != 0 {
		s := e.HTTPStatus
		d.HTTPStatus = &s
		has = true
	}
	if !has {
		return nil
	}
	return d
}

// ClassifyMetaError classifies a structured Meta error body.
func ClassifyMetaError(e ErrorDetail) ClassifiedError {
	code := ""
	if e.Code != nil {
		code = *e.Code
	}
	entry, found := codeTable[code]
	diag := extractDiagnostics(e)
	if found {
		msg := composeMessage(e)
		if msg == "" {
			msg = string(entry.category)
		}
		return ClassifiedError{Category: entry.category, Action: entry.action, Code: code, Message: msg, Diagnostics: diag}
	}

	// No table entry. The type is only trusted as authentication evidence
	// when no numeric code is present (token-exchange style errors) or HTTP
	// explicitly says unauthorized/forbidden.
	typ := ""
	if e.Type != nil {
		typ = *e.Type
	}
	typeSuggestsAuth := strings.Contains(typ, "OAuthException") || strings.Contains(strings.ToLower(typ), "auth")
	authByType := typeSuggestsAuth && (e.Code == nil || e.HTTPStatus == 401 || e.HTTPStatus == 403)
	if authByType {
		finalCode := code
		if finalCode == "" {
			finalCode = "auth"
		}
		msg := composeMessage(e)
		if msg == "" {
			msg = typ
		}
		return ClassifiedError{Category: CategoryAuthentication, Action: ActionOperator, Code: finalCode, Message: msg, Diagnostics: diag}
	}

	finalCode := code
	if finalCode == "" {
		finalCode = "unknown"
	}
	msg := composeMessage(e)
	if msg == "" {
		msg = "unknown Meta error"
	}
	return ClassifiedError{Category: CategoryUnknown, Action: ActionRetry, Code: finalCode, Message: msg, Diagnostics: diag}
}

// alias used by client.go (internal name kept short).
func classifyMetaError(e ErrorDetail) ClassifiedError { return ClassifyMetaError(e) }

// FormatClassifiedError renders a classified Meta rejection into ONE
// operator-readable line that preserves Meta's validation diagnostics
// (category, message, code, subcode, HTTP status, fbtrace_id).
func FormatClassifiedError(c ClassifiedError) string {
	core := fmt.Sprintf("%s: %s", c.Category, c.Message)
	var facts []string
	if c.Code != "" {
		facts = append(facts, "Meta code "+c.Code)
	}
	if c.Diagnostics != nil {
		if c.Diagnostics.Subcode != nil {
			facts = append(facts, "subcode "+*c.Diagnostics.Subcode)
		}
		if c.Diagnostics.HTTPStatus != nil {
			facts = append(facts, fmt.Sprintf("HTTP %d", *c.Diagnostics.HTTPStatus))
		}
		if c.Diagnostics.FbtraceID != nil {
			facts = append(facts, "fbtrace_id "+*c.Diagnostics.FbtraceID)
		}
	}
	if len(facts) > 0 {
		return fmt.Sprintf("%s (%s)", core, strings.Join(facts, ", "))
	}
	return core
}

func formatClassifiedMetaError(c ClassifiedError) string { return FormatClassifiedError(c) }

// ─── Network-level failures (no Meta response at all) ───────────────────────

// NetworkFailureInfo reports whether a network failure PROVES the request
// was never transmitted (safe to retry) or may have reached Meta.
type NetworkFailureInfo struct {
	DefinitelyNotSent bool
	CauseCode         string
	Message           string
}

// preTransmissionCodes prove the transport never left this host. The
// Node/Bun errno names are the contract; Go's net errors are mapped onto
// the same names below.
var preTransmissionCodes = map[string]bool{
	"ENOTFOUND":            true,
	"ECONNREFUSED":         true,
	"EAI_AGAIN":            true,
	"EHOSTUNREACH":         true,
	"ENETUNREACH":          true,
	"ENETDOWN":             true,
	"EACCES":               true,
	"ConnectionRefused":    true, // Bun fetch code (kept for parity)
	"NameResolutionFailed": true, // Bun fetch code (kept for parity)
}

// ClassifyNetworkFailure classifies a thrown network error from a Meta
// HTTP call: DNS resolution failures, connection refusal and unreachable
// networks prove pre-transmission; timeouts, mid-stream resets and TLS
// failures after connect are ambiguous (the request may have reached Meta).
func ClassifyNetworkFailure(err error) NetworkFailureInfo {
	if err == nil {
		return NetworkFailureInfo{DefinitelyNotSent: false, Message: "unknown network failure"}
	}
	causeCode := extractCauseCode(err)
	message := err.Error()
	if causeCode != "" && preTransmissionCodes[causeCode] {
		return NetworkFailureInfo{DefinitelyNotSent: true, CauseCode: causeCode, Message: message}
	}
	return NetworkFailureInfo{DefinitelyNotSent: false, CauseCode: causeCode, Message: message}
}

// extractCauseCode walks err (and its chain) for a recognized errno code.
func extractCauseCode(err error) string {
	if err == nil {
		return ""
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		if dnsErr.IsNotFound {
			return "ENOTFOUND"
		}
		if dnsErr.IsTemporary {
			return "EAI_AGAIN"
		}
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		if name, ok := errnoNames[errno]; ok {
			return name
		}
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) && opErr.Err != nil {
		if sub := extractCauseCode(opErr.Err); sub != "" {
			return sub
		}
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) && urlErr.Err != nil {
		if sub := extractCauseCode(urlErr.Err); sub != "" {
			return sub
		}
	}
	return ""
}

// errnoNames maps the pre-transmission errnos to their contract names.
var errnoNames = map[syscall.Errno]string{
	syscall.ECONNREFUSED: "ECONNREFUSED",
	syscall.EHOSTUNREACH: "EHOSTUNREACH",
	syscall.ENETUNREACH:  "ENETUNREACH",
	syscall.ENETDOWN:     "ENETDOWN",
	syscall.EACCES:       "EACCES",
}

// parseMetaErrorBody parses Meta's structured error body into the
// classifier input, preserving every documented diagnostic field.
func parseMetaErrorBody(body json.RawMessage, httpStatus int) ErrorDetail {
	detail := ErrorDetail{HTTPStatus: httpStatus}
	if len(body) == 0 {
		return detail
	}
	var root any
	if err := json.Unmarshal(body, &root); err != nil {
		return detail
	}
	obj, ok := root.(map[string]any)
	if !ok {
		return detail
	}
	// The error object may be at the top level or under "error".
	if errObj, present := obj["error"].(map[string]any); present {
		obj = errObj
	}
	str := func(v any) *string {
		s, ok := v.(string)
		if !ok || s == "" {
			return nil
		}
		return &s
	}
	num := func(v any) *string {
		switch t := v.(type) {
		case float64:
			if !isFiniteJSONNumber(t) {
				return nil
			}
			s := fmt.Sprintf("%d", int64(t))
			return &s
		case string:
			if t != "" && isAllDigits(t) {
				return &t
			}
		}
		return nil
	}
	detail.Code = num(obj["code"])
	detail.Subcode = num(obj["error_subcode"])
	detail.Type = str(obj["type"])
	detail.Message = str(obj["message"])
	detail.ErrorUserTitle = str(obj["error_user_title"])
	detail.ErrorUserMsg = str(obj["error_user_msg"])
	detail.FbtraceID = str(obj["fbtrace_id"])
	if ed, ok := obj["error_data"].(map[string]any); ok {
		detail.Details = str(ed["details"])
	}
	return detail
}

func isAllDigits(s string) bool {
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return len(s) > 0
}

func isFiniteJSONNumber(f float64) bool {
	return f > -1e15 && f < 1e15
}
