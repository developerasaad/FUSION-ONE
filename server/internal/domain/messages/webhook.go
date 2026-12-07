// Copyright (c) 2026 developerasaad
// All rights reserved.

// Webhook intake — the ONE inbound pipeline: raw bytes → verify Meta
// signature → parse → normalize → deduplicate → persist actionable
// normalized event → return 200 quickly → the runtime processes
// asynchronously. Ported from webhook/intake.ts.
//
// Security:
//   - GET: hub.mode/hub.verify_token/hub.challenge — timing-safe
//     comparison; echo the exact challenge only when valid. Fail-closed
//     when WHATSAPP_VERIFY_TOKEN is unset.
//   - POST: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(App Secret, RAW
//     request body bytes). Computed over the ORIGINAL raw bytes — never
//     over re-serialized JSON. Constant-time comparison. Fail-closed when
//     META_APP_SECRET is unset.
//
// Minimal inbound retention: only actionable normalized events are
// persisted; unrelated customer chat is acknowledged then discarded (body
// content never stored, never logged).
package messages

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// WebhookPath is the public webhook pair (exempt from session auth).
const WebhookPath = "/api/message/webhook/whatsapp"

// verifyWebhookVerification validates the Meta GET verification contract.
// Returns the challenge to echo, or "" when the request must be rejected.
func (s *Service) verifyWebhookVerification(mode string, verifyToken, challenge any) string {
	if mode != "subscribe" {
		return ""
	}
	expected := s.client.Config().VerifyToken
	provided, ok := verifyToken.(string)
	if !ok {
		provided = ""
	}
	if expected == "" {
		return "" // fail-closed: unset verify token never validates
	}
	if len(provided) != len(expected) {
		return ""
	}
	if subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) != 1 {
		return ""
	}
	if c, ok := challenge.(string); ok {
		return c
	}
	return ""
}

// verifyWebhookSignature verifies X-Hub-Signature-256 over the RAW request
// body bytes. Fail-closed when META_APP_SECRET is unset.
func (s *Service) verifyWebhookSignature(rawBody []byte, signatureHeader string) bool {
	secret := s.client.Config().AppSecret
	if secret == "" {
		return false
	}
	if !strings.HasPrefix(signatureHeader, "sha256=") {
		return false
	}
	provided, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(signatureHeader[len("sha256="):])))
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(rawBody)
	computed := mac.Sum(nil)
	if len(provided) != len(computed) {
		return false
	}
	return subtle.ConstantTimeCompare(provided, computed) == 1
}

// ─── Event timestamps (Meta wire format → ISO) ──────────────────────────────

// ToISOEventTimestamp normalizes Meta webhook `timestamp` fields (UNIX
// EPOCH SECONDS strings like "1792393780"; some payloads carry
// milliseconds) to ISO 8601. PostgreSQL cannot cast a bare epoch string to
// timestamptz (22008) — every timestamp that may reach a timestamptz
// binding must be normalized FIRST. Returns "" for anything unparsable
// (callers fall back to the database clock via COALESCE).
func ToISOEventTimestamp(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	if isAllDigitsStr(text) {
		num, err := strconv.ParseInt(text, 10, 64)
		if err != nil {
			return ""
		}
		// Epoch-seconds window: 2001-09-09 .. 2099-01-01.
		if num >= 1_000_000_000 && num < 4_102_444_800 {
			return time.Unix(num, 0).UTC().Format(time.RFC3339Nano)
		}
		// Epoch-milliseconds window (defensive).
		if num >= 1_000_000_000_000 && num < 4_102_444_800_000 {
			return time.UnixMilli(num).UTC().Format(time.RFC3339Nano)
		}
		return "" // digits, but no sane epoch interpretation
	}
	parsed, err := time.Parse(time.RFC3339, text)
	if err != nil {
		// Also accept the fractional/loose forms Meta occasionally emits.
		for _, layout := range []string{"2006-01-02T15:04:05.999Z07:00", "2006-01-02 15:04:05.999 -0700", "2006-01-02T15:04:05"} {
			if parsed, err = time.Parse(layout, text); err == nil {
				return parsed.UTC().Format(time.RFC3339Nano)
			}
		}
		return ""
	}
	return parsed.UTC().Format(time.RFC3339Nano)
}

func isAllDigitsStr(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// ─── Normalization ──────────────────────────────────────────────────────────

// Normalized event types.
const (
	EventStatus             = "status"
	EventInboundButton      = "inbound_button"
	EventInboundInteractive = "inbound_interactive"
	EventInboundText        = "inbound_text"
	EventEcho               = "echo"
	EventAccountUpdate      = "account_update"
	EventCoexistence        = "coexistence"
	EventUnhandled          = "unhandled"
)

// NormalizedWebhookEvent is one actionable normalized event (minimal
// retention payload only).
type NormalizedWebhookEvent struct {
	DedupeKey     string
	EventType     string
	PhoneNumberID string
	Wamid         string
	SenderWaID    string
	Payload       map[string]any
}

func asString(v any) string {
	s, ok := v.(string)
	if ok && s != "" {
		return s
	}
	return ""
}

func asMap(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return nil
}

func asArray(v any) []any {
	if a, ok := v.([]any); ok {
		return a
	}
	return nil
}

// NormalizeWebhookBody parses + normalizes the webhook body into actionable
// events. Unrelated content is dropped HERE (never persisted, never
// logged). object==='whatsapp_business_account' only.
func NormalizeWebhookBody(raw []byte) []NormalizedWebhookEvent {
	var body struct {
		Object string `json:"object"`
		Entry  []struct {
			ID      string `json:"id"`
			Changes []struct {
				Field string          `json:"field"`
				Value json.RawMessage `json:"value"`
			} `json:"changes"`
		} `json:"entry"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil
	}
	if body.Object != "whatsapp_business_account" {
		return nil
	}

	events := []NormalizedWebhookEvent{}
	for _, entry := range body.Entry {
		for _, change := range entry.Changes {
			var value struct {
				Metadata struct {
					DisplayPhoneNumber string `json:"display_phone_number"`
					PhoneNumberID      string `json:"phone_number_id"`
				} `json:"metadata"`
				Contacts         []any             `json:"contacts"`
				Messages         []json.RawMessage `json:"messages"`
				Statuses         []json.RawMessage `json:"statuses"`
				Errors           []json.RawMessage `json:"errors"`
				AccountUpdate    json.RawMessage   `json:"account_update"`
				SmbMessageEchoes []any             `json:"smb_message_echoes"`
				SmbAppStateSync  json.RawMessage   `json:"smb_app_state_sync"`
				History          json.RawMessage   `json:"history"`
			}
			if err := json.Unmarshal(change.Value, &value); err != nil {
				continue
			}
			phoneNumberID := value.Metadata.PhoneNumberID
			displayPhone := value.Metadata.DisplayPhoneNumber

			// ── Status events (delivery tracking) ─────────────────────────
			for _, rawStatus := range value.Statuses {
				var status struct {
					ID                    string `json:"id"`
					Status                string `json:"status"`
					Timestamp             string `json:"timestamp"`
					RecipientID           string `json:"recipient_id"`
					BizOpaqueCallbackData string `json:"biz_opaque_callback_data"`
					Errors                []struct {
						Code    any    `json:"code"`
						Title   string `json:"title"`
						Message string `json:"message"`
					} `json:"errors"`
				}
				if err := json.Unmarshal(rawStatus, &status); err != nil {
					continue
				}
				if status.ID == "" || status.Status == "" {
					continue
				}
				payload := map[string]any{
					"status": status.Status,
					// ISO 8601 (Meta sends UNIX epoch-seconds strings — a
					// bare epoch string is NOT a valid timestamptz input and
					// must never reach the reducer RPC's binding).
					"timestamp":             ToISOEventTimestamp(status.Timestamp),
					"bizOpaqueCallbackData": nullIfEmpty(status.BizOpaqueCallbackData),
				}
				if len(status.Errors) > 0 {
					first := status.Errors[0]
					errPayload := map[string]any{}
					if first.Code != nil {
						errPayload["code"] = fmt.Sprintf("%v", codeAsDigits(first.Code))
					}
					if first.Title != "" {
						errPayload["title"] = first.Title
					}
					if first.Message != "" {
						errPayload["message"] = first.Message
					}
					payload["error"] = errPayload
				}
				events = append(events, NormalizedWebhookEvent{
					DedupeKey:     "status:" + status.ID + ":" + status.Status,
					EventType:     EventStatus,
					PhoneNumberID: phoneNumberID,
					Wamid:         status.ID,
					SenderWaID:    status.RecipientID,
					Payload:       payload,
				})
			}

			// ── Inbound messages (customer interactions + echoes) ─────────
			for _, rawMessage := range value.Messages {
				var message struct {
					ID        string `json:"id"`
					From      string `json:"from"`
					Timestamp string `json:"timestamp"`
					Type      string `json:"type"`
					IsEcho    bool   `json:"is_echo"`
					Text      struct {
						Body string `json:"body"`
					} `json:"text"`
					Button struct {
						Text    string `json:"text"`
						Payload string `json:"payload"`
					} `json:"button"`
					Interactive struct {
						Type        string `json:"type"`
						ButtonReply struct {
							ID    string `json:"id"`
							Title string `json:"title"`
						} `json:"button_reply"`
						ListReply struct {
							ID    string `json:"id"`
							Title string `json:"title"`
						} `json:"list_reply"`
					} `json:"interactive"`
					Context struct {
						ID string `json:"id"`
					} `json:"context"`
				}
				if err := json.Unmarshal(rawMessage, &message); err != nil {
					continue
				}
				if message.ID == "" {
					continue
				}
				from := message.From
				timestamp := ToISOEventTimestamp(message.Timestamp)
				contextWamid := message.Context.ID

				// Echo detection: Business-App-sent echoes are NEVER
				// customer input.
				isEcho := message.IsEcho || (displayPhone != "" && from == displayPhone)
				if isEcho {
					events = append(events, NormalizedWebhookEvent{
						DedupeKey:     "echo:" + message.ID,
						EventType:     EventEcho,
						PhoneNumberID: phoneNumberID,
						Wamid:         message.ID,
						SenderWaID:    from,
						Payload:       map[string]any{"echoed": true, "timestamp": nullIfEmpty(timestamp)},
					})
					continue
				}

				switch message.Type {
				case "button":
					events = append(events, NormalizedWebhookEvent{
						DedupeKey:     "msg:" + message.ID,
						EventType:     EventInboundButton,
						PhoneNumberID: phoneNumberID,
						Wamid:         message.ID,
						SenderWaID:    from,
						Payload: map[string]any{
							"buttonText":    nullIfEmpty(message.Button.Text),
							"buttonPayload": nullIfEmpty(message.Button.Payload),
							"contextWamid":  nullIfEmpty(contextWamid),
							"timestamp":     nullIfEmpty(timestamp),
						},
					})
				case "interactive":
					events = append(events, NormalizedWebhookEvent{
						DedupeKey:     "msg:" + message.ID,
						EventType:     EventInboundInteractive,
						PhoneNumberID: phoneNumberID,
						Wamid:         message.ID,
						SenderWaID:    from,
						Payload: map[string]any{
							"interactiveType":  nullIfEmpty(message.Interactive.Type),
							"buttonReplyId":    nullIfEmpty(message.Interactive.ButtonReply.ID),
							"buttonReplyTitle": nullIfEmpty(message.Interactive.ButtonReply.Title),
							"contextWamid":     nullIfEmpty(contextWamid),
							"timestamp":        nullIfEmpty(timestamp),
						},
					})
				case "text":
					events = append(events, NormalizedWebhookEvent{
						DedupeKey:     "msg:" + message.ID,
						EventType:     EventInboundText,
						PhoneNumberID: phoneNumberID,
						Wamid:         message.ID,
						SenderWaID:    from,
						Payload: map[string]any{
							"body":      nullIfEmpty(message.Text.Body),
							"timestamp": nullIfEmpty(timestamp),
						},
					})
				default:
					// Other inbound types (audio/image/…) — acknowledged, dropped.
					events = append(events, NormalizedWebhookEvent{
						DedupeKey:     "msg:" + message.ID,
						EventType:     EventUnhandled,
						PhoneNumberID: phoneNumberID,
						Wamid:         message.ID,
						SenderWaID:    from,
						Payload:       map[string]any{"type": nullIfEmpty(message.Type)},
					})
				}
			}

			// ── Coexistence / account events ─────────────────────────────
			if len(value.AccountUpdate) > 0 {
				var update struct {
					Event     string `json:"event"`
					Reason    string `json:"reason"`
					Timestamp string `json:"timestamp"`
				}
				_ = json.Unmarshal(value.AccountUpdate, &update)
				dedupe := "account:" + orUnknown(phoneNumberID) + ":" + orDefault(update.Event, "update") + ":" + update.Reason + ":"
				if update.Timestamp != "" {
					dedupe += update.Timestamp
				} else {
					dedupe += stableDigestOf(value.AccountUpdate)
				}
				events = append(events, NormalizedWebhookEvent{
					DedupeKey: dedupe,
					EventType: EventAccountUpdate,
					Payload:   map[string]any{"accountUpdate": json.RawMessage(value.AccountUpdate)},
				})
			}
			if len(value.SmbAppStateSync) > 0 {
				var sync struct {
					Timestamp string `json:"timestamp"`
				}
				_ = json.Unmarshal(value.SmbAppStateSync, &sync)
				dedupe := "coexistence:" + orUnknown(phoneNumberID) + ":app_state_sync:"
				if sync.Timestamp != "" {
					dedupe += sync.Timestamp
				} else {
					dedupe += stableDigestOf(value.SmbAppStateSync)
				}
				events = append(events, NormalizedWebhookEvent{
					DedupeKey: dedupe,
					EventType: EventCoexistence,
					Payload:   map[string]any{"appStateSync": json.RawMessage(value.SmbAppStateSync)},
				})
			}
			if len(value.History) > 0 {
				// History sync notifications are acknowledged but NOT stored
				// (FUSIONONE does not import chat history). The dedupe
				// identity is the payload digest.
				events = append(events, NormalizedWebhookEvent{
					DedupeKey: "coexistence:" + orUnknown(phoneNumberID) + ":history:" + stableDigestOf(value.History),
					EventType: EventCoexistence,
					Payload:   map[string]any{"history": true},
				})
			}
		}
	}
	return events
}

func orUnknown(v string) string {
	if v == "" {
		return "unknown"
	}
	return v
}

func orDefault(v, def string) string {
	if v == "" {
		return def
	}
	return v
}

// codeAsDigits renders Meta error codes as canonical digit strings when
// they are numeric (JSON numbers or digit strings), else the raw value.
func codeAsDigits(v any) any {
	switch t := v.(type) {
	case float64:
		return strconv.FormatInt(int64(t), 10)
	case string:
		return t
	}
	return v
}

// stableDigestOf computes the stable 16-hex-char digest of a JSON fragment
// (deterministic dedupe identity for id-less provider events): the first
// 8 bytes of SHA-256, hex-encoded.
func stableDigestOf(raw json.RawMessage) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

// ─── Durable inbox persistence (ONE transaction, batched) ───────────────────

// InboxInsertResult reports the committed insert.
type InboxInsertResult struct {
	Inserted    int
	InsertedIDs []string
}

// PersistWebhookEvents persists the normalized actionable events in ONE
// transaction: a single batched INSERT ... ON CONFLICT (dedupe_key) DO
// NOTHING + the integration last_webhook_at touch, committed atomically.
// Text bodies are reduced to the alias classification or dropped BEFORE
// persistence (minimal retention). Any failure throws — the HTTP route
// then answers 503 so Meta retries (dedupe is durable, so retries are
// safe).
func (s *Service) PersistWebhookEvents(ctx context.Context, events []NormalizedWebhookEvent) (InboxInsertResult, error) {
	out := InboxInsertResult{}
	if len(events) == 0 {
		return out, nil
	}

	type inboxRow struct {
		dedupeKey   string
		eventType   string
		phoneNumber any
		wamid       any
		sender      any
		payload     string
	}
	rows := make([]inboxRow, 0, len(events))
	for _, event := range events {
		payload := event.Payload
		if event.EventType == EventInboundText {
			// Minimal retention: reduce the body to the alias classification
			// + bodyLength (the SAME shared alias set the processor matches
			// against); drop the raw content.
			body, _ := payload["body"].(string)
			reduced := map[string]any{"timestamp": payload["timestamp"]}
			if alias := MatchPaymentDetailsAlias(body); alias != "" {
				reduced["paymentAlias"] = alias
			}
			reduced["bodyLength"] = len(body)
			payload = reduced
		}
		payloadJSON, err := json.Marshal(payload)
		if err != nil {
			continue
		}
		rows = append(rows, inboxRow{
			dedupeKey: event.DedupeKey, eventType: event.EventType,
			phoneNumber: nullIfEmpty(event.PhoneNumberID), wamid: nullIfEmpty(event.Wamid),
			sender: nullIfEmpty(event.SenderWaID), payload: string(payloadJSON),
		})
	}
	if len(rows) == 0 {
		return out, nil
	}

	txErr := s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		values := make([]string, 0, len(rows))
		params := make([]any, 0, len(rows)*6)
		for i, r := range rows {
			base := i * 6
			values = append(values, fmt.Sprintf(
				"($%d, $%d::text, $%d, $%d, $%d, $%d::jsonb)",
				base+1, base+2, base+3, base+4, base+5, base+6))
			params = append(params, r.dedupeKey, r.eventType, r.phoneNumber, r.wamid, r.sender, r.payload)
		}
		type insertedRow struct {
			ID        string
			EventType string
		}
		var inserted []insertedRow
		query := `INSERT INTO public.message_webhook_events (
			dedupe_key, event_type, phone_number_id, wamid, sender_wa_id, normalized_payload
		) VALUES ` + strings.Join(values, ", ") + `
		ON CONFLICT (dedupe_key) DO NOTHING
		RETURNING id::text, event_type`
		rowsQ, err := tx.Query(ctx, query, params...)
		if err != nil {
			return dbStep("webhook_events.insert", err, "The webhook events could not be persisted.")
		}
		for rowsQ.Next() {
			var id, kind string
			if err := rowsQ.Scan(&id, &kind); err != nil {
				rowsQ.Close()
				return dbStep("webhook_events.insert_scan", err, "The webhook events could not be persisted.")
			}
			inserted = append(inserted, insertedRow{ID: id, EventType: kind})
		}
		if err := rowsQ.Err(); err != nil {
			rowsQ.Close()
			return dbStep("webhook_events.insert_rows", err, "The webhook events could not be persisted.")
		}
		rowsQ.Close()
		if _, err := tx.Exec(ctx,
			`UPDATE public.message_integration SET last_webhook_at = now(), updated_at = now() WHERE singleton = 1`); err != nil {
			return dbStep("webhook_events.touch", err, "The webhook events could not be persisted.")
		}
		out.Inserted = len(inserted)
		for _, ins := range inserted {
			out.InsertedIDs = append(out.InsertedIDs, ins.ID)
		}
		return nil
	})
	if txErr != nil {
		return InboxInsertResult{}, txErr
	}
	return out, nil
}
