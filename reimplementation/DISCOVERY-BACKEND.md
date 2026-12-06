# M2-b — Backend Inventory & Behavioral Characterization (Frozen Discovery)

> Generated 2026-10-30 by read-only subagent over `/reference/backend/**`.
> Behavioral oracle for the Go reimplementation. Snapshot basis: HEAD `7aad2d18dfb47990f5f70adc3e907b73de5bc75f`.

Entry: src/index.ts → loadConfig() (fail-fast) → Application.start() (src/app.ts). Runtime: Bun (dev) / node dist (prod). Stack: Fastify 5.2, @supabase/supabase-js 2.117, jose 5.9.6, pg 8.23, pdfkit 0.20.2, @napi-rs/canvas 0.1.68 (child Node process), @aws-sdk/client-s3 (R2), pino 9.5, zod 3.24.

## 1. Endpoint Inventory

Every response carries x-request-id (req_ + 16 hex, src/api/server.ts:35-52). Canonical error envelope (§7). Empty application/json bodies parse as undefined instead of 400.

### 1.1 Public / banners (no JWT)

| Method+Path | Protection | Purpose | Success | Errors |
|---|---|---|---|---|
| GET / | none | banner | {service:'fusion-one-backend', version:'2.0.0', status:'running'} | — |
| GET /health/live | none | liveness | {status:'alive', timestamp} | — |
| GET /health/ready | none | readiness | {status:'ready', timestamp} | — |
| GET /ping | X-Ping-Token header, timing-safe equal + length pre-check; fail-closed 401 when PING_TOKEN unset; never touches Supabase/Meta | external cron wakeup | 204 | 401 API_AUTH_REQUIRED |
| GET /privacy, /privacy/ | none (both routes registered) | in-memory HTML privacy policy for Meta verification | 200 text/html + cache-control public max-age=3600, nosniff, X-Frame-Options DENY, CSP default-src 'none'; style-src 'unsafe-inline'; base-uri/form-action/frame-ancestors 'none' | — |
| GET /api/message/webhook/whatsapp | Meta verify-token contract (hub.mode==='subscribe', hub.verify_token timing-safe vs WHATSAPP_VERIFY_TOKEN, fail-closed when unset) | webhook GET verification | 200 text/plain echoes exact hub.challenge | 403 'Forbidden' |
| POST /api/message/webhook/whatsapp | X-Hub-Signature-256 = sha256=+HMAC-SHA256(META_APP_SECRET, raw body bytes), constant-time; route bodyLimit WEBHOOK_MAX_BODY_BYTES; preParsing hook captures raw bytes | signed webhook → normalize → durable dedupe insert + last_webhook_at touch in ONE transaction → signal inserted ids → 200 'OK' | 200 'OK'; 503 'Unable to persist events' on persistence failure (Meta retries; dedupe key idempotent) | 400 'Bad Request' (empty body), 401 'Unauthorized' (missing/invalid signature — fail-closed when secrets unset) |

These two webhook paths are the ONLY /api/* paths exempt from the JWT hook (PUBLIC_API_PATHS, src/api/auth.ts:56-64).

### 1.2 Authenticated [app user]

| Method+Path | Purpose | Request | Response | Errors |
|---|---|---|---|---|
| GET /api/status | messaging runtime FACTS | — | {server:{state,timestamp,requestId}, messaging:{configured, outboundWorkerEnabled, providerAuthPaused, sendConfigured, webhookConfigured, templateManagementConfigured, messageDbConfigured, dispatcherRunning, listenerConnected, schedulerRunning, recoveryRunning, webhookProcessorRunning, workerId, note}} | auth 401/403s |
| GET /api/message/overview | overview read model | — | meta.{configured, missingConfiguration[], capabilities{send,templateManagement,webhook}, wabaId, phoneNumberId, displayPhone, isOnBizApp, platformType, accountStatus, lastWebhookAt, lastSuccessfulSendAt, lastHealthCheckAt}, jobs.{pending, processing, awaitingDelivery, succeeded, failed, ambiguous, oldestPendingAgeSeconds, sentToday}, templates.{total, approved, pending, rejected, missing, paused, disabled} | SERVER_NOT_READY 503 if MESSAGE_DB_URL missing |
| POST /api/message/jobs/:jobId/cancel | cancel a pending job | empty ok | {success, jobId, status} | MESSAGE_JOB_NOT_RETRYABLE 409 "Only pending jobs can be cancelled." |
| POST /api/message/send/sale/:saleId | durable invoice intent (create-or-reuse) | UUID param | 202 new / 200 reuse: {success:true, jobId, status, created, message} | MESSAGE_JOB_CONFLICT 409; PARTY_PHONE_MISSING 400 at execution |
| POST /api/message/send/purchase/:purchaseId | same for purchase bills | | | |
| POST /api/message/send/proforma/:proformaId | same for quotations | | | |
| POST /api/message/send/payment-in/:paymentId/receipt | payment receipt (in) | | | |
| POST /api/message/send/payment-out/:paymentId/receipt | payment receipt (out) | | | |
| POST /api/message/send/sale/:saleId/statement | payment statement (in) | | | |
| POST /api/message/send/purchase/:purchaseId/statement | payment statement (out) | | | |
| PUT /api/message/reminder/:saleId | upsert reminder config (zod .strict()): {enabled, frequencyDays 1-365, maxReminders 1-50} | | {success, config, jobCreated, jobsCancelled, saleStatus, saleDue} | API_REQUEST_INVALID 400; INVOICE_NOT_FOUND 404 |
| POST /api/message/reminder/:saleId/send-now | trigger reminder now | | 202 {success, jobId, status} | INVOICE_NOT_FOUND; REMINDER_NOT_ELIGIBLE 409 |
| GET /api/message/templates | registry rows + code-manifest preview | | {templates:[{logicalKey, metaTemplateName, version, language, requestedCategory, actualCategory, status, hasDocumentHeader, hasPayButton, lastSyncedAt, lastError, preview:{body, footer, variables[]}}]} | — |
| GET /api/parties/:partyId/documents | list party docs (newest first) | | {documents:[PartyDocumentRow]} | PARTY_NOT_FOUND 404 |
| POST /api/parties/:partyId/documents | multipart upload (field file; size enforced while streaming) | multipart/form-data | 201 {document} | DOCUMENT_FILE_REQUIRED 400; DOCUMENT_FILE_TOO_LARGE 413; DOCUMENT_FILE_TYPE_UNSUPPORTED 415; DOCUMENT_FILE_INVALID 422; DOCUMENTS_NOT_CONFIGURED 503; DOCUMENT_STORAGE_UNAVAILABLE 502 |
| GET /api/parties/:partyId/documents/:documentId/preview | inline decrypted stream | | 200 binary; Content-Type row.mime_type, Content-Length, nosniff, Cache-Control private no-store, Content-Disposition inline; filename*=UTF-8''… (RFC 6266 escaping) | DOCUMENT_NOT_FOUND 404 (wrong party = not found); DOCUMENT_STORAGE_CORRUPTED 500 |
| GET …/:documentId/download | same, attachment disposition | | | |
| POST …/:documentId/replace | multipart replace (new created first; old archived only on success) | | 200 {document, archived} | API_REQUEST_INVALID 400 "Only an active document can be replaced." |
| POST …/:documentId/archive | idempotent archive (nothing ever deleted) | | 200 {document} | DOCUMENT_NOT_FOUND |

### 1.3 [owner]-only

| Method+Path | Purpose | Request | Response | Errors |
|---|---|---|---|---|
| PUT /api/message/settings | five auto-send switches (zod strict; camelCase): {autoSendSale?, autoSendPurchase?, autoSendProforma?, autoSendReceiptIn?, autoSendReceiptOut?} (at least one) | | {settings:{…camelCase}} | API_REQUEST_INVALID 400 |
| POST /api/message/jobs/:jobId/retry | retry failed/ambiguous/cancelled; requires {confirm:true}; ambiguous retries log a warning | | {success, jobId, status} | API_REQUEST_INVALID; API_NOT_FOUND; MESSAGE_JOB_NOT_RETRYABLE 409 |
| POST /api/message/templates/sync | read-only Meta listing sync | | {success, synced, notConfigured, repaired[], results[]} | META_REQUEST_FAILED 502 |
| POST /api/message/templates/provision | create missing templates on Meta (idempotent) | {logicalKey?} | {success, provisioned[], skipped[{logicalKey,reason}], notConfigured} | META_REQUEST_FAILED |
| GET /api/message/payment-details | UPI config view (short-lived 300s preview URL) | | {paymentDetails:{enabled, upiId, qrConfigured, qrPreviewUrl, updatedAt}} | — |
| PUT /api/message/payment-details | atomic save; {enabled?, upiId? (≤128, null clears), qrStoragePath? (≤256, null clears)} | | {paymentDetails} | PAYMENT_DETAILS_INVALID 400 (UPI syntax ^[\w.\-]{2,64}@[a-zA-Z]{2,32}$; enable requires QR; DB CHECK 23514 second line); DOCUMENT_STORAGE_UNAVAILABLE 502 |
| POST /api/message/payment-details/send | manual send to a party; phone resolved server-side | {partyId: uuid} | created: {success, outcome:'created', jobId, message}; suppressed: {success, outcome:'suppressed', message, lastSentAt?} | PAYMENT_DETAILS_WINDOW_CLOSED 409; PARTY_PHONE_MISSING 400; PAYMENT_DETAILS_NOT_CONFIGURED 409; PARTY_NOT_FOUND 404 |
| POST /api/message/integration/whatsapp/sync | read-only Meta health check; refreshes telemetry; successful check RESUMES a paused dispatcher | | {success, notConfigured, health{wabaId, phoneNumberId, displayPhone, isOnBizApp, platformType, accountStatus}} | META_REQUEST_FAILED |
| GET /api/users | list managed users (excl. requester) | | {users:[{id,email,displayName,userType,status,emailConfirmed,createdAt,lastSignInAt,state}]} (pending-first, then email order) | SERVER_NOT_READY 503 if SUPABASE_SECRET_KEY/APP_BASE_URL missing |
| POST /api/users/invite | invite by email (native Supabase invite, redirectTo {APP_BASE_URL}/set-password) | {email} | {invited:true, email} | USER_ALREADY_EXISTS 409; USER_INVITE_FAILED 502; API_REQUEST_INVALID (email ≤320 chars, pattern) |
| POST /api/users/:id/role | owner⇄user role change | {role:'owner'|'user'} | {changed:true, role} | USER_ACTION_INVALID 409 (self-target, already-has-role, pending invite, blocked, last-owner demotion); USER_NOT_FOUND 404 |
| POST /api/users/:id/resend-invite | delete pending account + re-invite (user id changes) | | {resent:true, email} | USER_ACTION_INVALID; USER_INVITE_FAILED |
| POST /api/users/:id/block | status→blocked (live-enforced per request) | | {blocked:true} | USER_ACTION_INVALID (pending invite, already blocked, self) |
| POST /api/users/:id/unblock | status→active | | {unblocked:true} | USER_ACTION_INVALID (not blocked) |
| POST /api/users/:id/reset-password | native recovery email via resetPasswordForEmail | | {sent:true, email} | USER_ACTION_FAILED 502 (429 → Supabase rate-limit message) |
| DELETE /api/users/:id | remove account (Auth delete; public.users FK-cascade; shared business data untouched) | | {removed:true} | USER_ACTION_FAILED |

Notable removals (API.md §1): historical Baileys-era /api/whatsapp/*, /api/messages/*, /api/events SSE no longer exist. RLS-read proxies (GET jobs/settings/reminder/deliveries) removed — browser reads message_jobs, message_deliveries, message_settings, reminder_settings directly under RLS. No /api/documents route of any kind.

## 2. Auth Chain (exact algorithm)

Files: src/api/auth.ts, src/api/authorize.ts, src/supabase/clients.ts, src/api/server.ts (CORS).

Step 0 — CORS (server.ts:56-71): CLIENT_ORIGIN comma-list (default http://localhost:5173); origin undefined allowed; * allowed only if configured; mismatch → no CORS headers. credentials:false (Bearer tokens). Methods GET/POST/PUT/DELETE/OPTIONS; headers Authorization, Content-Type, Accept, Accept-Language, Cache-Control, Pragma, X-Client-Info, X-Supabase-Api-Version.

Step 1 — JWT verification (auth.ts): requiresAuth(path) = /api/* AND not in PUBLIC_API_PATHS. Authorization: Bearer <token> (exactly 2 parts). jose.jwtVerify with JWKS createRemoteJWKSet(`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`) (module-level singleton, auto-refresh on unknown kid); issuer `${SUPABASE_URL}/auth/v1`, audience 'authenticated', algorithms ['ES256','RS256']. Missing sub → API_AUTH_INVALID. Extract email; extract amr[0].method. Errors: API_AUTH_REQUIRED 401 (no header), API_AUTH_INVALID 401 (bad token). Identity ALWAYS from JWT, never body.

Step 2 — requireAuthorizedUser (authorize.ts:123-149):
1. amrMethod !== 'password' → AUTH_CONTEXT_INVALID 403 ("This session cannot access FUSION ONE. Sign in with your password to continue."). Null amr fails closed.
2. Live email-verified check — GET ${SUPABASE_URL}/auth/v1/user with the caller's own Bearer token + apikey publishable key, AbortSignal.timeout(8000); verified ⇔ email_confirmed_at != null. Cache TTL 5000ms per user id. Non-OK → fail closed EMAIL_VERIFICATION_REQUIRED 403. Network error → SERVER_INTERNAL_ERROR 500 (step:'auth.user_lookup').
3. public.users self-read via user-context client (getUserClient(token), LRU ≤16 by token): select user_type, status where id = sub.
4. status === 'blocked' → ACCOUNT_BLOCKED 403 (live per request).
5. !userType → APP_ACCESS_REQUIRED 403 (unprovisioned fail-closed).
6. Returns {id, email, token, userType}.

Step 3 — requireOwner = requireAuthorizedUser + userType==='owner' else OWNER_REQUIRED 403.

Supabase client boundary (clients.ts): getUserClient (user-context, RLS), getAdminClient (secret key; null when unset → SERVER_NOT_READY 503; ONLY for owner-controlled Auth administration), getMailClient (publishable; exclusively auth.resetPasswordForEmail — the only mechanism that actually DELIVERS a recovery email).

## 3. Messaging Runtime

### 3.1 Architecture
One process-owned runtime (src/messages/runtime.ts, started by Application.start()): direct-PostgreSQL pool (db/pool.ts) + dedicated LISTEN Client (db/listener.ts, channel message_job_ready) + MessageDispatcher (dispatch.ts) + WebhookProcessor (webhook/process.ts) + RecoveryLoop (recovery.ts). No internal HTTP, no second queue. Capability-aware startup:
- MESSAGE_DB_URL absent → nothing starts (messaging fails closed; app stays up).
- present → WebhookProcessor + RecoveryLoop always start; template registry rows + integration singleton ensured (idempotent, non-fatal).
- SEND capability (WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID + WHATSAPP_GRAPH_VERSION) valid → additionally Dispatcher + LISTEN + startup reconciliation; absent → ZERO outbound claims, exact missing variable NAMES logged/reported.

### 3.2 message_jobs model (core/model.ts, core/jobs.ts)
- Job types: invoice_send, reminder, receipt, statement, payment_details. Statuses: pending → processing → awaiting_delivery → succeeded | failed | cancelled | ambiguous. Trigger source: manual | automatic | system.
- Columns: id, job_type, trigger_source, sale_id/purchase_id/proforma_id/payment_in_id/payment_out_id, recipient_wa_id (payment_details only, E.164 digits), status, run_at, attempts, max_attempts, claimed_by/claimed_at/claim_expires_at, last_error_{category,code,message}, created/started/submitted/completed/updated_at.
- ONE standard lane for ALL outbound jobs; concurrency MESSAGE_STANDARD_CONCURRENCY (default 2, 1..16).
- Creation: plain INSERT … RETURNING * — run_at deliberately omitted (DB now() the only trustworthy due-now source). Partial-unique indexes give idempotency: unique violation → load the active equivalent job (pending/processing/awaiting_delivery, latest) → {created:false, reason:'conflict', job}.
- Manual send create-or-reuse (createOrReuseInvoiceJob): pending equivalent → poke_message_job(id, trigger) pulls run_at to DB now + local signal; processing/awaiting → in flight; after terminal → fresh job. Receipt jobs: manual here; automatic created INSIDE receive_payment/pay_purchase RPCs (transactionally). Statements always manual. payment_details jobs created ONLY via requestPaymentDetails().
- Reminder: upsert_reminder_config(saleId, enabled, frequencyDays, maxReminders) RPC (atomic with job reconciliation; returns {config, job_created, jobs_cancelled, sale_status, sale_due}); trigger_reminder_now(saleId) pulls scheduled job to now or creates the single correct intent; not eligible → REMINDER_NOT_ELIGIBLE.

### 3.3 Claim protocol / leases / worker identity
- Worker id: messages-<hostname>-<pid>-<uuid8> — memoized; one per process for claims, logs, webhook-event claims.
- claim_due_message_jobs(workerId, batch, leaseSeconds, jobId?) — atomic RPC (FOR UPDATE SKIP LOCKED inside the DB function; multi-instance safe). claimExactJob claims exactly one by id; claimDueMessageJobs batch (recovery/tests). Lease = MESSAGE_JOB_LEASE_MS (default 300000, min 30000) → claim_expires_at.
- recover_expired_message_jobs() — expired claims: surviving in-flight provider attempt → ambiguous; exhausted → failed; else → pending + backoff.
- complete_message_job(id, outcome, category?, code?, message≤2000) — outcomes: submitted (→awaiting_delivery), success, retry (bounded by max_attempts; exhaustion → failed/RETRY_EXHAUSTED), release (worker-wide failure — back to pending WITHOUT consuming the attempt), fail, cancel, ambiguous (no auto retry).
- retry_message_job / cancel_message_job RPCs (owner retry; user cancel of pending only). Every UPDATE fires the transactional notify trigger (0035) + local signalJobReady.

### 3.4 Dispatcher (dispatch.ts)
- Eligibility frozen per process from env (SEND complete). Ineligible → no dispatcher. Paused (pause(reason)) on definitive worker-wide failures (runtime invariant META_NOT_CONFIGURED, or classified Meta authentication/account_configuration/not_configured); resume() only via restart or an explicit successful health check (POST /api/message/integration/whatsapp/sync → getMessageDispatcher()?.resume()).
- signal() dedups (inflight set + queued index); FIFO queue bounded 512 signals/lane; launches exact claim only when a slot is free; one job's failure never blocks the lane; graceful stop waits ≤8s for in-flight.
- canClaim() = eligible ∧ not paused ∧ not stopping — the recovery loop's due-scan gate.

### 3.5 LISTEN wake-ups (db/listener.ts)
One dedicated long-lived session (not from the pool), LISTEN message_job_ready; keepAlive; capped exponential reconnect backoff 1s→30s; after every reconnect, immediate reconciliation (missed notifications). Payload {id, jobType}; malformed payloads ignored (recovery covers). Requires SESSION-mode endpoint.

### 3.6 Recovery loop (recovery.ts) — MESSAGE_POLL_INTERVAL_MS (min 5s, default 15s), first pass 1.5s after boot; also after every LISTEN reconnect. One pass:
1. recover_expired_message_jobs().
2. Due-job discovery (batch 50, run_at <= now() AND attempts < max_attempts) — only while dispatcher.canClaim(); signals each.
3. Stale awaiting reconciliation: awaiting_delivery with submitted_at < now() − STALE_AWAITING_DELIVERY_MS (min 10min, default 24h) → ambiguous / STALE_AWAITING_DELIVERY — never auto-resent; later delivered/read callback heals via the monotonic reducer.
4. Webhook inbox recovery + discovery (expired processing claims → received; received-unprocessed batch 100, attempts < 3).
5. Retention (hourly): processed events 14 days, failed 90 days — never touches message_jobs/message_deliveries.
Plus event-loop lag sampler (1s interval, smoothed max) and a stats line every ~20 runs.

### 3.7 Executor (core/executor.ts) — the ONE execution pipeline
Business-document job sequence:
1. Crash-recovery inspection: hasInFlightProviderAttempt(jobId) — any attempt in submitting/accepted/sent/delivered/read/ambiguous → return ambiguous (in_flight_attempt) — never blindly resend.
2. isMetaConfigured() false → release (runtime-invariant violation; job preserved; dispatcher paused).
3. Compose from CURRENT state (composer) — errors mapped: cancel-codes (INVOICE_NOT_FOUND, PAYMENT_NOT_FOUND, REMINDER_NOT_ELIGIBLE) → cancel; other AppError → fail/business_data.
4. requireApprovedTemplate(logicalKey) — registry approved with a name; else fail/template_configuration (WHATSAPP_TEMPLATE_MISSING). Never free-form substitution.
5. metaWhatsAppClient.uploadDocument(pdf, filename) → media id.
6. Durable submitting attempt committed BEFORE the network call (createDeliveryAttempt: atomic INSERT, monotonic attempt_number = max+1, unique local_correlation_id = randomUUID, row lands in submitting). No transaction held across the Meta call.
7. Final pre-submission revalidation (revalidateBeforeSubmission + readSaleRevalidationFingerprint — ONE query: sale exists/status/due, CURRENT party phone, payment-details readiness). Mismatch → bounded recomposition (MAX_RECOMPOSITIONS = 2); template switch → old attempt markDeliveryFailedPreSend('RECOMPOSED') + fresh inner attempt; state cancels eligibility → cancel. For payable templates: recipient change, payment-details no-longer-configured, and fully-paid-while-composing are all guarded.
8. THE /messages call (submitTemplateMessage): template send with DOCUMENT header (media id + filename), positional body params, and — for button-carrying templates — quick-reply component sub_type:'quick_reply', index, parameters:[{type:'payload', payload:'payment_details'}] (never the display text; omission → HTTP 400/code 100).
9. Outcome mapping: wamid → recordDeliveryWamid (UPDATE → accepted, submitted_at=now()); unique violation on wamid → ambiguous (wamid_conflict). Meta rejection → markDeliveryMetaRejection + central classification → action: worker-wide categories (authentication, account_configuration, not_configured) → release + dispatcher pause; terminal categories (recipient_permanent, template_configuration, invalid_request, business_data, service_window_expired, payment_details_configuration) → fail; else retry. Network: pre-transmission (ENOTFOUND, ECONNREFUSED, EAI_AGAIN, EHOSTUNREACH, ENETUNREACH, ENETDOWN, EACCES, ConnectionRefused, NameResolutionFailed) → safe retry; ambiguous (timeout, mid-stream reset, TLS-after-connect, 2xx-without-wamid, invalid JSON) → ambiguous, never auto-retried.
- runClaimedJob persists via complete_message_job, logs correlation context (jobId, jobType, trigger, workerId, lane, attempts, maxAttempts, ref, signalToClaimMs) and one phases timing line per execution (claim→compose→template→mediaUpload→attemptCommit→finalRevalidation→messagesRequest→wamidPersist; pure timings, no payloads). Not-updatable (job moved on) → status:'superseded'.
- Test seam: setExecutorOverride.

### 3.8 Composers (core/composers.ts, core/state.ts, core/recipients.ts)
- Composition state loaded CURRENT via focused SQL over the pool (PostgREST-compatible row shapes with json_build_object embeds): sale (sale+party+items+trade-ins+store+reminder), purchase, proforma, receipt (payment+party+bank_account+payment_mode+linked invoice), statement (invoice+payments). loadStoreRow(): exactly one store or STORE_NOT_CONFIGURED/STORE_CONFIGURATION_AMBIGUOUS.
- Recipients: normalizeIndianPhone → E.164 digits 91XXXXXXXXXX (10-digit starting 6-9; strips 00/0/91/091 prefixes; punctuation/whitespace stripped; non-Indian/landline → null → PARTY_PHONE_MISSING).
- Template choice: sale invoice/reminder use the _payable variant only when sale active, due > 0, AND payment-details configured (enabled + UPI ID + QR path — paymentDetailsConfigured, core/settings.ts); backend decides. Purchase→purchase_bill; proforma→proforma_quotation; receipts→payment_received/payment_sent; statements→payment_statement_in/out.
- Body params (positional): invoice (party_name, invoice_number, grand_total, balance_due); reminder (party_name, balance_due, invoice_number, invoice_date); receipt (party_name, payment_amount, payment_date, invoice_number, balance_due); statement (party_name, invoice_number, total_paid, balance_due) — money formatted en-IN 2 decimals (₹-grouped).

### 3.9 Delivery attempts (core/deliveries.ts)
Statuses: preparing | submitting | accepted | sent | delivered | read | failed | ambiguous. Duplicate-send safety: atomic INSERT in submitting → COMMIT → network call. advance_message_delivery(id, status, eventTimestamp?, wamid?, error?) RPC owns monotonic reduction (regression protection, job coupling, reminder counting — delivered increments once; read-before-delivered implies delivered and completes once; failed never overwrites delivered/read). Correlation: primary by wamid; fallback by biz_opaque_callback_data = the attempt's local_correlation_id (free-form payment sends) — a status callback proving acceptance reconciles an ambiguous attempt to accepted.

### 3.10 Webhook intake + processing (webhook/intake.ts, webhook/process.ts)
- GET verification + POST HMAC as in §1.1 (fail-closed when secrets unset).
- Normalization (normalizeWebhookBody, object==='whatsapp_business_account' only): status (dedupe status:{wamid}:{status}; ISO timestamp, biz_opaque_callback_data, first error), inbound button / interactive / text (dedupe msg:{id}), echo detection (is_echo===true or from===display_phone), account_update, coexistence (smb_app_state_sync, history — history acknowledged NOT stored), unhandled. Dedupe for id-less events = stableDigest (SHA-256 of canonical JSON, 16 hex chars).
- toIsoEventTimestamp: Meta epoch-SECONDS strings (window 1e9..4.1e9) → ISO; epoch-millis window; ISO passthrough; else null (DB clock via COALESCE). (Root cause of the historical 22008 reducer failure — pinned by tests.)
- Persistence (persistWebhookEvents): ONE transaction — batched INSERT … ON CONFLICT (dedupe_key) DO NOTHING + UPDATE message_integration SET last_webhook_at=now(). Minimal retention: inbound text bodies reduced to alias classification (paymentAlias) + bodyLength before persistence; unrelated chat dropped, never stored, never logged.
- WebhookProcessor: exact-event claim (UPDATE … SET status='processing', claimed_by, claim_expires_at=now()+WEBHOOK_EVENT_LEASE_MS WHERE id=$ AND status='received' AND attempts<3), claim-owner-guarded completion, failure → attempts+1 dead-letter at 3; queue bound 1024; concurrency WEBHOOK_EVENT_CONCURRENCY (default 4). Routing: status → reducer (bizOpaqueCallbackData fallback + ambiguous-attempt reconciliation); inbound_button with buttonPayload==='payment_details' → requestPaymentDetails({recipientPhone: sender, source:'pay_now', contextWamid}) — keys off the machine payload ONLY; the originating invoice is NOT reconstructed (an old button returns CURRENT information). inbound_text with paymentAlias → requestPaymentDetails({source:'inbound_alias'}). Echo → ignored. account_update/coexistence → message_integration.account_status refresh (≤100 chars). Interactive replies: acknowledged, ignored.

### 3.11 payment_details (payments/payment-details.ts)
- The ONE request path requestPaymentDetails({recipientPhone, source:'pay_now'|'inbound_alias'|'manual', contextWamid?}): normalize recipient (invalid → invalid_recipient) → configuration check (not configured → not_configured, no durable work) → for manual, upfront service-window check (lastInboundWithinWindow: max received_at from message_webhook_events where sender_wa_id=$1 and event_type in inbound kinds within 24h — echoes excluded; null → window_closed) → ONE transaction: pg_advisory_xact_lock(hashtextextended(recipient,0)) per-recipient serialization → 24-hour duplicate rule (ACTIVE pending/processing/awaiting always suppresses; succeeded|ambiguous suppress 24h from COALESCE(submitted_at, updated_at); definite pre-acceptance failures and cancellations never consume the cooldown) → INSERT job (manual→'manual', customer-initiated→'system') → local signal.
- Execution composition (composePaymentDetailsMessage): current settings → window re-check at execution (DB time) → party resolution resolvePartyByRecipient: exact national number (last 10 digits of stored number, right(regexp_replace(number,'\D','','g'),10)=national), DISTINCT party ids; exactly 1 → unique; 0 → unknown; >1 → ambiguous (logged as counts only; 0039 makes this a data-integrity violation, kept as defense) → loadOutstandingInvoices (active sales, due>0, oldest first) → caption. Failures: not_configured/window_closed → terminal job failure; lookup_failed → bounded retry.
- Caption contract (MAX_VISIBLE_INVOICES=3): "Pay by UPI — scan QR or use:\n{upiId}" header; unknown/ambiguous sender → header only (generic payment info, no account claims); no invoices → "No outstanding invoices."; else "Outstanding", ≤3 rows "{bill} · ₹{due}", then "+N more · ₹{sum of hidden}", then "Total · ₹{sum of ALL}".
- QR handling: object lives ONCE in the private Supabase Storage bucket payment-qr (path in message_settings.payment_qr_storage_path); resolveQrUrl(path, ttl) via admin client createSignedUrl — missing object → QR_ASSET_MISSING (terminal); other errors → transient unavailable. Executor TTL 24h (QR_SIGNED_URL_TTL_SECONDS); URL never persisted/logged. Send: sendImageByLink({to, imageLink, caption≤1024, bizOpaqueCallbackData: attempt.local_correlation_id ≤512}).
- Owner settings: updatePaymentDetails validates UPI syntax, requires QR to enable, verifies a newly provided path references an EXISTING object (10s probe), upserts the singleton (DB CHECK message_settings_payment_shape = 23514 second line), removes the superseded object only AFTER commit; readPaymentDetailsView returns a 300s preview URL.

### 3.12 Templates (templates/manifest.ts, templates/registry.ts)
- Code-defined manifest = DESIRED spec for exactly 10 logical keys: sale_invoice, sale_invoice_payable, purchase_bill, proforma_quotation, payment_received, payment_sent, payment_reminder, payment_reminder_payable, payment_statement_in, payment_statement_out. Remote names fusionone_<purpose>_v1; language en_US; category UTILITY; footer "FUSION GADGETS"; HEADER DOCUMENT; only the two _payable variants carry the Pay now QUICK_REPLY. templateSpecHash = SHA-256 of canonical JSON (name, language, category, header format, body, variable names, footer, buttons). PAY_NOW_ACTION_PAYLOAD = 'payment_details' (static machine action id; echoed by Meta as button.payload).
- message_templates rows track Meta's AUTHORITATIVE remote state (status: missing|pending|approved|rejected|paused|disabled; remote-status mapping incl. IN_APPEAL→approved, DELETED/ARCHIVED/LIMIT_EXCEEDED/LOCKED→disabled). ensureTemplateRegistryRows idempotent batched unnest insert. syncTemplates: list remote (cursor pagination ≤10 pages ×100) → match by name → persist ACTUAL id/name/language/category/status in ONE update (invariant: id⇒name); approved-but-missing-remotely → missing. provisionTemplates: sample PDF (documents/sample.ts via the real invoice renderer) uploaded with the Graph Resumable Upload API on the APP_ID (/{APP_ID}/uploads session + binary at offset 0) for the DOCUMENT-header sample; create rejection that actually means a concurrent/raced create → re-list and converge on the winner's facts. Bodies must not END with a positional parameter.

### 3.13 Integration state + settings + overview
- core/integration-state.ts: env is the ONLY configuration authority; message_integration = telemetry only (display_phone, is_on_biz_app, platform_type, account_status, last_webhook_at, last_successful_send_at, last_health_check_at). Three capabilities derived: SEND (token+phone+version), TEMPLATE MGMT (SEND + WABA + APP_ID), WEBHOOK (APP_SECRET + VERIFY_TOKEN). missingConfiguration lists variable NAMES only. ensureIntegrationSingleton at boot.
- core/settings.ts: message_settings singleton — five auto-send booleans + payment fields; missing row reads as defaults; writes only through owner-authorized backend routes (anon/authenticated write privileges revoked — 0028); upsert creates the row on first change.
- core/overview.ts: messages_overview() RPC (job counts + oldestPendingAgeSeconds + sentToday) + integration telemetry row + registry-derived template counts.

## 4. Documents Module (src/documents/)

Engine: PDFKit 0.20.2, A4 (595.28 × 841.89 pt), margin 0, bufferPages true, output validated to start with %PDF- else INVOICE_PDF_GENERATION_FAILED 500 (render.ts:327-360). Fonts: standard PDFKit base-14 Helvetica family only (Helvetica, Helvetica-Bold, Helvetica-Oblique) — no font files. Branding images from store.logo_url / signature_url (HTTPS, 8s timeout, JPEG/PNG magic-byte checked; failure → imageless fallback: initials box / signature line).

Theme (theme.ts) — "Prestige": colors gold #C9A227, black #111111, borders #E5E7EB, trade-in green family (#F6FBF6/#2D6A35/#4B8B55/#D1EAD4); PRESTIGE_LAYOUT constants (marginX 33, bottomMargin 40, goldBarH 2.25, headerStartY 18.25, headerBorderY 71.3, billingLabelY 95.3, billingBorderY 190.7, tableHeaderY 225.3, tableHeaderH 21.75, per-column x/w/align for idx/desc/qty/rate/discount/amount, rowPadV 10.5, rowFudge 8, totalsX 329.4/w 232.88, gtBlockH 30, sigBlockW 142.5, footerH 24/footerBarY 817.89); SVG contact icons (phone/email/map-pin) stroked gold at 10pt; table headers "#, ITEM DESCRIPTION, QTY, RATE (MRP), DISCOUNT, AMOUNT"; fmt() = en-IN 2-dec + " Rs.".

Invoice (invoice.ts) — title per type (TAX INVOICE / PURCHASE BILL / QUOTATION), party label BILL TO / RECEIVED FROM; meta rows INVOICE NO., DATE. Items table with page-break ("Continued on next page…" + re-drawn header); per-line sub-line "ram • color • IMEI: x". Trade-in table (green background) TRADE-IN with "#, DESCRIPTION, QTY, AMOUNT" (qty only when set; rate = credit_value; "IMEI: x" sub-line). Summary: left AMOUNT IN WORDS (numberToWords, en-IN lakh/crore, "… Rupees Only") + TERMS & CONDITIONS (3 fixed lines: no returns/exchange, manufacturer warranty, thank-you); right totals box: Subtotal, Product Discount (only when BOTH additional and item discounts exist), Additional Discount, Total Discount (bold), Trade-In Deduction, black-bar/gold-value GRAND TOTAL, then (non-proforma only) Amount Received, Balance Due (bold). Signature block (For <store>, image-or-line, store name uppercase, Authorized Signatory). Footer band on EVERY buffered page: store name (gold), "This is a computer-generated invoice. No signature required if digitally authenticated.", "Page N of M".

Business math (builders.ts) — sales: qty=1; rate = inventory_items.base_selling_price (fallback sold_price); discount = max(0, base−sold); subtotal = Σ base (NOT sales.total); item_discount = Σ line discounts; discount = item + additional (sale.discount); trade-in rate = credit_value (mrp carried separately); final_total/paid/due from the authoritative sale row. Purchases: rate/value = purchase_items.item_cost snapshot. Proforma: inventory-backed lines or legacy free-text lines; paid=0, due=final_total. All numerics coerced via n() (PostgREST NUMERIC strings).

Receipt (receipt.ts) — one page by construction; number RCP-{IN|OUT}-{YYYYMMDD}-{paymentId prefix 8 upper}; label RECEIVED FROM/PAID TO; title PAYMENT RECEIPT; meta RECEIPT NO., DATE, optional INVOICE NO.; PAYMENT DETAILS rows: Payment Amount (bold), Payment Mode (default Cash), Account, Invoice Total, Total Received/Paid on Invoice, Balance Due (context only); black-bar AMOUNT RECEIVED/AMOUNT PAID; amount in words; signature; footer.

Statement (statement.ts) — number STM-{IN|OUT}-{YYYYMMDD}-{invoiceId prefix 8 upper}, date = today; PAYMENT HISTORY table (DATE / PAYMENT MODE / AMOUNT) with stripes, pagination + repeated header, "No payments recorded yet." empty state; totals INVOICE AMOUNT, TOTAL PAID (authoritative from the invoice row — never recomputed), black-bar BALANCE DUE; green PAID IN FULL badge when due≤0 and paid>0; signature; footer.

Prepare/sample (prepare.ts, sample.ts) — every kind returns PreparedDocument {pdf: Buffer, fileName: '<doc-number>.pdf', mimeType:'application/pdf'}. The former 462×260 thumbnail subsystem is GONE. buildSampleInvoiceData() = deterministic SAMPLE-0001 sale used only as the DOCUMENT-header sample media for template provisioning.

Where PDFs are stored/served: NOWHERE — generated in memory at execution time and uploaded straight to Meta as send-time media (POST /{GRAPH_VERSION}/{PHONE_NUMBER_ID}/media, multipart file/type=application/pdf/messaging_product=whatsapp), then sent as the DOCUMENT header parameter of a template message. No storage write, no filesystem write, no inline HTTP stream of business PDFs.

## 5. Party Documents + Storage (src/party-documents/)

Upload flow (routes.ts → service.ts): auth → party existence under caller's RLS → multipart read with the size cap enforced WHILE STREAMING (readMultipartFile; plugin-level limit at 2×) → content classification by magic bytes (validate.ts: JPEG FF D8 FF; PNG 89 50 4E 47 0D 0A 1A 0A; WebP RIFF…WEBP; PDF %PDF- plus %%EOF within the last 2048 bytes — truncated PDF → DOCUMENT_FILE_INVALID 422; anything else → 415; never trusts filename/extension/browser Content-Type) → images processed (image-worker.ts), PDFs preserved byte-for-byte → checksum → encrypt → R2 → DB row.

Image normalization/metadata stripping: a separate plain-Node child process (the @napi-rs/canvas native binding hard-crashes Bun). Binary-safe framing: JSON header line + raw bytes on stdin; {"t":"ready"} then per-job headers + raw JPEG on stdout. Pipeline: decode (EXIF orientation applied by the decoder) → cap longest side at 2560px (never upscale) → re-encode JPEG quality 85 — re-encoding strips ALL source metadata (EXIF/GPS/color profiles). Timeouts: job 30s, ready 20s, spawn cooldown 1s; failure REJECTS the upload; every image stored as image/jpeg.

Encryption (crypto.ts) — AES-256-GCM envelope: random 32-byte per-document DEK → encrypts the processed file (unique 12-byte IV, 16-byte GCM tag) → DEK wrapped by DOCUMENTS_MASTER_KEY (base64 of exactly 32 bytes; key_version 1, rotation-ready) → R2 receives only ciphertext (application/octet-stream); DB stores wrapped DEK + IVs + tags + alg + key_version (base64 columns); checksum_sha256 = SHA-256 of the PLAINTEXT. GCM failure at unwrap/decrypt → DOCUMENT_STORAGE_CORRUPTED 500.

Storage layout (storage.ts) — private R2 bucket (default fusionone-documents) via @aws-sdk/client-s3 (region auto, forcePathStyle, endpoint https://<account-id>.r2.cloudflarestorage.com); deterministic key party-documents/<partyId>/<documentId>. No public URLs, no presigned URLs, no browser credentials. deleteObject compensation-only.

Failure/compensation contract (never half a document): A validation fails → nothing stored; B processing fails → nothing stored; C R2 upload fails → no DB row (502); D R2 ok + DB insert fails → new R2 object removed + rethrow; E replace upload fails → old stays active; F replace created but final archive-DB-op fails → new row AND object removed so the old active document remains the truth. Archive idempotent; nothing ever deleted — archived documents keep objects and rows forever (historical trade-in document references resolvable forever; documents deliberately decoupled from sale transactions).

Preview/download authorization: authenticated route → getPartyDocument(db, partyId, documentId) under caller's user-context client + RLS — another party's document is "not found"; R2 getObject → decrypt → checksum re-verification (mismatch → DOCUMENT_STORAGE_CORRUPTED) → stream plaintext with Content-Type, Content-Length, nosniff, Cache-Control private no-store, RFC 6266 Content-Disposition. Archiving never breaks resolution.

## 6. User Management (src/api/user-management.ts, users.ts, email-templates/)

- Model: public.users.user_type ∈ {owner, user, NULL} (NULL = unprovisioned, fail-closed); status ∈ {active, blocked}; owners can never be blocked (DB CHECK); never-zero-owners trigger-enforced (0005) + re-checked here.
- Admin API usage (secret-key client only): auth.admin.listUsers (paginated 500/page), getUserById, inviteUserByEmail (redirectTo {APP_BASE_URL}/set-password), deleteUser; rows via admin.from('users') upsert/update/select/count. getMailClient().auth.resetPasswordForEmail is the ONLY mechanism that DELIVERS a recovery email.
- Invite: one account per email (duplicate → USER_ALREADY_EXISTS 409); native invitation email; provisioning upsert sets user_type='user', status='active'; a failed provisioning write leaves the row NULL → no access (fail closed).
- Resend invitation: no admin API re-delivers → delete the never-used pending Auth account (FK-cascades public.users) + fresh invite + re-provision; the user id changes.
- Role change: only through changeUserRole; target must be provisioned, email-confirmed, not blocked, not the requester, not already the role; demotion requires ≥1 other ACTIVE owner (count + trigger backstop).
- Block/unblock: live-enforced per request at every authorization layer. Only verified users can be blocked. Reset: only verified users; owner never chooses another user's password. Remove: deletes only the Auth account; shared business data untouched.
- Email templates (email-templates/README.md + 4 HTML files): presentation-only FUSION ONE redesign of the Supabase dashboard auth templates, applied manually. One file per slot: invite-user.html (link {{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=invite), reset-password.html (…&type=recovery), confirm-signup.html ({{ .ConfirmationURL }} — NOT a password-setup link), password-changed.html (informational, no link). Design: white surface on #f8fafc, borders #e2e8f0, purple accent #4f46e5, table layout, inline styles, logo https://assets.fusionone.fusiongadgets.in/Logo_Rounded.png.

## 7. Error Model + Logging

Error envelope (src/errors/registry.ts) — closed registry. Every AppError carries: stable code, semantic category (19: VALIDATION, AUTHENTICATION, AUTHORIZATION, NOT_FOUND, CONFLICT, BUSINESS_RULE, CONFIGURATION, DEPENDENCY, META_AUTHENTICATION, META_ACCOUNT_CONFIGURATION, META_TEMPLATE, META_RECIPIENT, META_RATE_LIMIT, NETWORK_PRE_TRANSMISSION, NETWORK_AMBIGUOUS, DATABASE, RETRY_EXHAUSTED, RUNTIME_INVARIANT, INTERNAL_UNKNOWN), safe public message, HTTP status, client-retryable (only API_RATE_LIMITED, USER_INVITE_FAILED, USER_ACTION_FAILED, META_REQUEST_FAILED, META_RATE_LIMITED, WHATSAPP_SEND_FAILED, DOCUMENT_STORAGE_UNAVAILABLE, SERVER_BUSY, SERVER_NOT_READY), operatorAction for known infra problems. Response shape: {error: {code, message, category, retryable, operatorAction?, requestId}} — requestId matches x-request-id. internalDetails never serialized to any client. Unknown errors → SERVER_INTERNAL_ERROR 500. Fastify-native mapping: 404→API_NOT_FOUND; 413→API_REQUEST_TOO_LARGE; 400/415→API_REQUEST_INVALID; 405→API_METHOD_NOT_ALLOWED.

Logging (src/logging/logger.ts) — pino, level from LOG_LEVEL; dev pino-pretty; prod plain; base {service:'fusion-one-backend', pid}; err serializer stack in dev. Redaction ([REDACTED]) of paths: supabasePublishableKey, apiKey, secret, password, token, authorization, auth, creds, keys, privateKey, sessionKey, me.keys, qr, qrCode, qrString, sessionData, authState, authStateContents, state, state.creds, state.keys, image, image.data, image.mimeType, caption, body.image, body.caption, body.recipient, payload.image, payload.caption, payload.recipient, signalIdentities, account, accountDetails. Never logged: credentials, master key, QR contents, signed QR URLs, message payloads/captions/image bytes, recipients in payload positions, webhook raw bodies (byte counts only), customer chat content. Logged: requestIds, job/delivery ids, status codes, safe pg diagnostics (pgCode/pgMessage≤400/pgDetails≤800/pgHint≤400), Meta-echoed error-body fields (code/subcode/error_user_title/error_user_msg/error_data.details/fbtrace_id/HTTP status), phase timings, worker ids.

## 8. Configuration (every env var; src/config/index.ts + .env.example)

Zod-validated at startup, Object.freeze'd; invalid → hard startup failure listing every issue. Security-sensitive values never fall back to insecure defaults.

| Variable | Purpose | Default / bounds |
|---|---|---|
| NODE_ENV | development/production/test | development |
| PORT / HOST | HTTP bind | 3000 / 0.0.0.0 |
| SUPABASE_URL | project URL (JWKS, issuer, /auth/v1/user, all clients) | required |
| SUPABASE_PUBLISHABLE_KEY | user-context + mail clients | required |
| SUPABASE_SECRET_KEY | admin Auth administration + payment-qr storage admin ops ONLY; empty = user management fails closed (503) & QR resolution unavailable | '' |
| APP_BASE_URL | invitation/reset email redirect target; required by invite/reset | '' |
| CLIENT_ORIGIN | CORS allow-list (comma-separated); * dev-only | http://localhost:5173 |
| PING_TOKEN | GET /ping X-Ping-Token; empty = /ping always 401 | '' |
| LOG_LEVEL | pino level | info |
| META_APP_ID | app identity; template sample media (Resumable Upload /{APP_ID}/uploads) | '' |
| META_APP_SECRET | webhook POST HMAC | '' |
| WHATSAPP_ACCESS_TOKEN | Cloud API bearer | '' |
| WHATSAPP_WABA_ID | messaging account id | '' |
| WHATSAPP_PHONE_NUMBER_ID | /{id}/messages and /{id}/media paths | '' |
| WHATSAPP_VERIFY_TOKEN | webhook GET challenge | '' |
| WHATSAPP_GRAPH_VERSION | explicit Graph version in every path | '' |
| MESSAGE_DB_URL | direct PostgreSQL for the message runtime; SESSION-mode endpoint; restricted fusion_executor role recommended; empty = messaging fails closed | '' |
| MESSAGE_POLL_INTERVAL_MS | recovery/due-discovery cadence | 15000, min 5000 |
| MESSAGE_JOB_LEASE_MS | job claim lease | 300000, min 30000 |
| MESSAGE_STANDARD_CONCURRENCY | outbound lane concurrency | 2, 1..16 |
| WEBHOOK_EVENT_LEASE_MS | webhook event claim lease | 120000, min 5000 |
| WEBHOOK_EVENT_CONCURRENCY | webhook event processing concurrency | 4, 1..16 |
| STALE_AWAITING_DELIVERY_MS | awaiting_delivery → ambiguous age | 86400000, min 600000 |
| META_REQUEST_TIMEOUT_MS | per-Meta-request timeout; timeout classified AMBIGUOUS | 30000, min 1000 |
| WEBHOOK_MAX_BODY_BYTES | webhook POST body cap | 1048576, min 1024 |
| MAX_REQUEST_BODY_BYTES | global JSON body limit | 10485760, min 1024 |
| R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET | private document storage; unset = document endpoints fail closed (503) | bucket default fusionone-documents |
| DOCUMENTS_MASTER_KEY | base64 of exactly 32 bytes; AES-256-GCM envelope master key | '' |
| MAX_DOCUMENT_FILE_BYTES | upload cap enforced while streaming | 10485760 |
| MESSAGE_DB_POOL_MAX | pool max clients | 10, 1..10 |

Derived: isMetaConfigured() = token ∧ phone ∧ graph version (SEND); isWebhookSecurityConfigured() = verify token ∧ app secret.

## 9. Tests (reference/backend/tests/, bun test, 19 files)

| File | Pins |
|---|---|
| recipients-aliases.test.ts (76) | E.164 Indian normalization (canonical forms, whitespace/punctuation, STD 0, invalid → null fail-closed, display +91…); exact alias set (8 aliases: qr, qr code, send qr, upi, upi id, payment, payment details, pay now), trim/lowercase/collapse, NO fuzzy matching |
| statement.test.ts (91) | Statement composition: ALL payments oldest-first; aggregates from the AUTHORITATIVE invoice row; out-direction terminology; deterministic STM-… number; Prestige PDF validity incl. paid-in-full & zero-payment variants |
| documents.test.ts (105) | Unified document contract: invoice/receipt/statement → %PDF- + <docNumber>.pdf + application/pdf; NO thumbnail field |
| auto-invoice-grant.test.ts (172) | authenticated EXECUTE on private.create_auto_invoice_job; auto-send ENABLED → durable intent born inside the business transaction; DISABLED → nothing created |
| privacy-route.test.ts (192) | GET /privacy + /privacy/: 200 text/html, content markers, static headers; no auth needed; /api/status still requires auth; / and /health/live respond |
| payment-details-settings.test.ts (194) | Real DB + real storage: enable requires UPI + QR (DB CHECK second line); UPI syntax; QR replacement upload→save→clean-old; owner view short-lived preview URL; disable without destroying config |
| recovery-loop.test.ts (194) | E: due-now job with NO listener dispatched by BOOT reconciliation (lost notification); M: stale awaiting_delivery → ambiguous (never auto-resent); later delivered callback HEALS to succeeded |
| party-phone-uniqueness.test.ts (216) | Migration 0039 invariant at every layer: DB trigger canonicalization + duplicate rejection (23505 + PARTY_PHONE_ALREADY_IN_USE); equivalent-format collisions; same-party re-save ok; NULL/empty repeatable; concurrent creation cannot bypass the unique partial index; resolver uniquely resolves the owner; zero matches → unknown |
| templates.test.ts (224) | Exactly 10 keys; fusionone_<purpose>_v1 names; UTILITY + FUSION GADGETS footer; only two payable variants have Pay now; wording pinned verbatim for all 10; spec hash stable/wording-sensitive/distinct; {{1}}..{{n}} sequential matching variable counts; non-empty samples; no body ends with a positional parameter |
| meta-errors.test.ts (230) | Central classifier: throttling→retry; auth→operator (never blind retry); account→operator; 131057 maintenance → transient/retry; 131051 unsupported type → invalid_request/terminal; 2388xxx template validation → terminal; HTTP 400/code 100 OAuthException → invalid_request/terminal, NOT authentication; recipient codes → terminal; network pre-transmission vs ambiguous triage; formatClassifiedMetaError diagnostics |
| webhook-security.test.ts (246) | GET: wrong/missing token, wrong mode → rejected; correct → exact challenge echo. POST: valid-over-raw-bytes → 503 when persistence fails (never a false 200); missing/wrong/tampered/malformed signatures → 401; byte-level raw-body correctness; webhook needs no JWT; normal /api/message/* requires it; NO other /api endpoint became public |
| scheduler-poke.test.ts (285) | LISTEN-driven dispatch: due-now job committed by another context claimed + executed within seconds; duplicate local signals → exactly ONE execution (atomic claim arbitrates; attempts stays 1) |
| integration-state.test.ts (315) | A: env = only configuration authority (all seven variable names when empty); B: telemetry row can never masquerade as configuration; C/E: telemetry + health sync with no onboarding; not-configured fails closed; definite Meta rejection → classified META_REQUEST_FAILED, telemetry untouched |
| template-registry-sync.test.ts (367) | Sync repairs id-present/name-null rows from Meta listing; persists actual remote id/name/language/category/status coherently; provision persists id AND name AND language; skip-path reconciles stale local rows; concurrent provisioning converges on the winner |
| party-documents.test.ts (431) | Envelope encryption roundtrip + unique ciphertexts per identical plaintext + tamper detection (ciphertext, wrapped DEK, unknown key version); classification by content (JPEG/PNG/WebP/PDF; GIF rejected; truncated PDF rejected; lying filename ignored); service Cases A–F; oversized rejection; party-scoped/wrong-party not-found; archive idempotence; preview/download decrypt + integrity; archived access still works; checksum-mismatch corruption detection |
| meta-client-contract.test.ts (525) | High-fidelity local mock of the real HTTP boundary: exact URL/auth/JSON for sendTemplate (DOCUMENT header + positional body, NO biz_opaque on template sends); payable send includes quick-reply component with machine payload (code-100 regression); 2xx without wamid → ambiguous; sendImageByLink (link, caption ≤1024, biz_opaque ≤512); multipart upload (file/type=MIME/messaging_product); template listing with cursor pagination; createTemplate; getPhoneNumberDetails coexistence fields; two-step Resumable Upload on APP_ID; rejection parsing; connection-refused → pre-transmission; timeout → ambiguous |
| webhook-status-path.test.ts (539) | The live epoch-seconds timestamp bug: normalization to ISO; full status path (inbox → wamid correlation → monotonic reducer → job mutation → reminder counting) with realistic payloads; pre-fix inbox rows healed; untracked wamids harmless; duplicate/out-of-order/read-before-delivered; failed never overwrites delivered; concurrent processors converge monotonically; raw epoch reaching the RPC surfaces pg 22008 diagnostics |
| worker-eligibility-reliability.test.ts (670) | Phase 1: empty SEND env → no dispatcher/listener, truthful facts, due-now job NEVER claimed (attempts 0, stays pending); executor-hit META_NOT_CONFIGURED → job PRESERVED (released, attempt increment rolled back). Phase 2: definitive provider-wide auth rejection (401/code 190) → job preserved, dispatcher PAUSES, explicit successful verification RESUMES. Phase 3: complete_message_job retry at attempts≥max_attempts → terminal RETRY_EXHAUSTED; claim never claims exhausted. Phase 4: backdated delivered callback → next reminder stays future-dated. Phase 5: account/coexistence/history dedupe keys deterministic. Phase 6: canonical error contract (codes/categories/retryable/operatorAction; no secrets) |
| message-system-integration.test.ts (1382) | Real-DB integration: SKIP LOCKED claim concurrency (two workers, exactly one wins); job outcome state machine; crash recovery (expired lease w/o provider attempt → pending; WITH in-flight attempt → ambiguous); monotonic reducer (accepted→sent→delivered→read; duplicates/regressions rejected; read-before-delivered completes once; failed terminal-for-attempt); reminder counting exactly-once; manual send dedup (double-click, parallel sends converge); golden path executor→mock Meta→wamid→awaiting→webhook delivered (payable: template choice + quick-reply + media upload + wamid + job coupling; fully-paid → non-payable, no button; payment details unconfigured → non-payable); payment_details request path (configuration/dedupe/window); execution composition + ONE image-by-link send; Pay Now complete round trip (webhook → requestPaymentDetails → executor); inbox dedupe (duplicate ids → one row; random chat stored without content; status dedupe key separates statuses; Business-App echo never customer input) |

Test discipline: fixtures created/removed per test; settings/template-registry/QR fixtures snapshotted and restored byte-exact; foreign pending jobs deferred (+2h) and restored; the normal sandbox dev server is NEVER killed (its worker-eligibility gate keeps outbound claims at zero); several suites force-restore connection-critical env from ../.env because bun test runs all files in one process.

## 10. Database Access Patterns

Three distinct boundaries:
1. User-context supabase-js (getUserClient(token)): publishable key + requesting user's Bearer JWT, LRU ≤16 per token. RLS enforces the data boundary. Used for: authorization self-reads (public.users), ALL party-document row operations, nothing else.
2. Admin supabase-js (getAdminClient(), secret key): exclusively owner-controlled Auth administration (auth.admin.*), public.users writes for provisioning/role/status, and payment-QR storage ops on the private payment-qr bucket (createSignedUrl, remove).
3. Direct pg pool + dedicated LISTEN client (MESSAGE_DB_URL): the messaging runtime's ONE internal DB boundary. pg.Pool (max 10, idleTimeout 30s, connectionTimeout 10s) with PostgREST-compatible type normalization (timestamptz → ISO 8601, numeric → number); parameterized SQL only, no ORM; messageTx transaction helper; separate long-lived Client holds LISTEN message_job_ready. Restricted fusion_executor role (0035) bypasses RLS with minimal grants.

Tables the runtime owns/reads (via pool): message_jobs, message_deliveries, message_webhook_events, message_templates, message_integration (singleton), message_settings (singleton), reminder_settings, plus CURRENT business state for composition/validation: store, sales + sale_items + trade_ins + inventory_items, purchases + purchase_items, proforma_invoices + proforma_invoice_items + proforma_trade_ins, payments_in/payments_out + payment_modes + bank_accounts, parties.

RPCs invoked over the pool: claim_due_message_jobs, complete_message_job, recover_expired_message_jobs, retry_message_job, cancel_message_job, poke_message_job, upsert_reminder_config, trigger_reminder_now, advance_message_delivery (monotonic reducer), messages_overview. Referenced DB-side (created inside business RPCs): create_auto_invoice_job (auto invoice intents, born transactionally inside create_sale/purchase/proforma), create_auto_receipt_job (automatic receipts).

What it delegates to the browser: all RLS reads of message_jobs, message_deliveries, message_settings, reminder_settings; frontend reactivity via Supabase Realtime over the RLS-safe messaging tables. Writes to message_settings only through owner-authorized backend routes. Party-document rows read/written under the caller's JWT + RLS.

## Cross-cutting Observations for the Go Reimplementation

- The HTTP layer is a thin shell over three durable subsystems; nearly all behavioral complexity lives in the message runtime (job lifecycle, leases, ambiguity semantics, monotonic reducer, webhook dedupe) — and much of that logic is deliberately pushed into PostgreSQL RPCs (claim_due_message_jobs, complete_message_job, advance_message_delivery), which the Go side must call identically (these are KEEP-classified DB primitives).
- "Fail closed" is the universal convention: unset PING_TOKEN, META_APP_SECRET, WHATSAPP_VERIFY_TOKEN, SUPABASE_SECRET_KEY, MESSAGE_DB_URL, R2 credentials, DOCUMENTS_MASTER_KEY, APP_BASE_URL each produce precise, named-variable diagnostics — never silent fallbacks.
- "Never blindly resend" (in-flight-attempt inspection, ambiguous outcomes, 24h payment-details dedupe, wamid uniqueness) and "compose from CURRENT state" (no snapshots in jobs; revalidation fingerprints; bounded recomposition) are the two invariants most heavily pinned by tests.
- Meta facts to preserve exactly: quick-reply button component REQUIRED on template sends for button-carrying templates (machine payload payment_details, echoed on tap webhooks); biz_opaque_callback_data only on free-form sends (≤512); epoch-seconds webhook timestamps normalized to ISO before timestamptz bindings; error-code classification table with the 400/code-100 OAuthException trap.
