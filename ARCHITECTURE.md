# FUSION ONE — Architecture & Operations

Operationally useful facts about the final system. The detailed
implementation record lives in `IMPLEMENTATION_PROGRESS.md`; credentials
and environment recovery in `DEV_CREDENTIALS.md`.

## Responsibility boundary

- **React (`web/src/`)** — interaction and presentation only. One React
  Query client; no business authority: balances, party dues, payment
  policy, document versions, template contracts, and message outcomes
  are all server-owned. The only browser persistence is the PDF-blob
  cache (IndexedDB).
- **Go (`server/`, `cmd/fusionone`)** — the sole backend. Owns
  workflow, validation, authorization, the PDF pipeline, and provider
  error interpretation. HTTP + JSON; the only stream is the narrow
  manual-send job observation (SSE).
- **PostgreSQL** — durability and hard invariants: constraints,
  uniqueness, SKIP LOCKED leases, RLS, transaction-local `app.user_id`
  context, and the closed-year trigger guards. No WebSocket, no Redis,
  no brokers, no event bus anywhere.

## Authentication

- **One canonical authentication system**: EMAIL (the sole login identity)
  + password → pre-auth transaction (`__Host-fusion_preauth` HttpOnly
  cookie, digest-stored, 10 min) → **mandatory OTP MFA** → application
  session. A correct password NEVER creates a session; only the OTP
  verification does, and the session carries its provenance
  (`auth_method`, `mfa_verified_at`) plus the server-authoritative
  `recent_verification_at` (login MFA initializes it; later identity
  verification refreshes it; sensitive operations require it fresh) as
  an unconditional part of validity — a row without provenance never
  validates.
- **Phone is a secondary verification contact only** — never a login
  identifier, never an account lookup key. A verified phone enables
  WhatsApp OTP delivery; `preferred_mfa_channel` (email | whatsapp)
  selects the default transport and can never stay `whatsapp` without a
  verified phone (DB CHECK, 0066).
- **The OTP challenge is channel-agnostic**: one transaction → one active
  challenge → one code, deliverable through every verified transport.
  The same unexpired code is re-sent through another verified transport
  on request (`Send code to email` / `Send code to WhatsApp`); a second
  delivery never resets expiry, attempts, or the brute-force budget. A
  new code is minted only when the current challenge is unusable
  (expired / consumed / exhausted / superseded). Delivery history lives
  in `auth_challenge_deliveries` (provider message ids only — never the
  raw code).
- **No authentication links anywhere**: password recovery, onboarding,
  and contact verification are OTP-only. No reset links, no activation
  links, no URL tokens, no `auth_tokens` (dropped by migration 0065).
- **`/account-setup`** onboards EXISTING admin-provisioned users only;
  authentication never creates users — the users domain is the sole
  authority for `public.users` inserts. Email is mandatory and must be
  verified before any application session; phone is optional.
- **OTP policy** is centralized (`authentication/otp_policy.go`): 6-digit
  crypto/rand codes, 5-minute validity, HMAC-SHA256 (backend-only key) —
  no plaintext code in PostgreSQL; constant-time verification; atomic
  race-safe consumption; wrong codes burn attempts durably; per-challenge
  attempts (5), per-transaction sends (5), and a transaction-wide attempt
  budget (10) bound the guess surface; 45 s resend cooldown enforced
  under the write lock.
- **Development OTP capture** is real verification, not a bypass: the
  dev-only endpoint (`GET /api/auth/dev/otp`, preauth-cookie-scoped,
  never registered in production) returns the same code the production
  flow would deliver; the code verifies through the normal path.
- **Auth OTP delivery is synchronous** — email through the Resend HTTPS
  template send, WhatsApp through the ONE shared sender (one
  `META_ACCESS_TOKEN`, one `WHATSAPP_PHONE_NUMBER_ID` for authentication
  and business alike); auth OTPs NEVER touch `message_jobs`. Business
  messaging keeps its durable pipeline unchanged.

## Object storage & email

- **Cloudflare R2 is the one object storage**: `fusionone-assets`
  (public, custom domain) for store branding; `fusionone-private` for
  `party-documents/…` (AES-256-GCM) and `payment-qr/…`. Branding identity
  is the immutable object key — there is no URL fallback; the
  `logo_url`/`signature_url` columns are inert migration history.
  Supabase is PostgreSQL only (`SUPABASE_DB_URL`).
- **Resend HTTPS is the only email transport**: security/OTP codes ride
  the template send; users-domain notifications (provisioning, setup
  reminders, admin reset notices) ride the text send — one transport
  client, responsibility-specific senders above it. No SMTP anywhere.
  Production fails closed at startup without Resend/R2 configuration.

## PDF / document model

- Every document has a backend-issued **version** (SHA-256 over the
  renderer revision ⊥ kind ⊥ object id ⊥ exact business snapshot) —
  resolvable WITHOUT rendering, exposed as `document.version` on detail
  responses and `X-Document-Version` on PDF responses.
- Browser viewing / Save / Print / Share and the WhatsApp worker use
  ONE acquisition ladder (`web/src/features/invoice/download.ts` /
  `documents.Compose*`): memory → IndexedDB **exact-version** blob →
  HTTP with `If-None-Match` (304 serves nothing; a 200 replaces the
  cache). A stale PDF can never be presented as current.
- Server rendering is bounded and deduplicated: LRU cache (128 entries
  / 32 MB) keyed by kind+id+version with single-flight. The browser
  cache is user-scoped (account isolation), bounded (200 entries /
  32 MB), and swept on every write.

## Alerts (the operational attention system)

All 14 alert types are mutation-maintained INSIDE the business
transaction (`private.maintain_*` functions; message-job alerts via a
trigger). Time behavior is future `visible_at` + read-time escalation —
no periodic business scanning. The app shell loads ONLY
`GET /api/alerts/summary` (`{count, unreadCount, highestSeverity}`, one
batched round trip) for the badge; groups and items load lazily,
cursor-paginated. Sensitive domains (users/integrations) are owner-only
with uniform 404. The notices runtime was fully retired at 0069.

## Read architecture (analytics · dashboard · reports) — REARCH-3

Real-time Analytics over authoritative business data — nothing
analytical is persisted (the FY closing snapshots are lifecycle
records, not analytics persistence):

- **Analytics**: purpose-built aggregate SQL per surface
  (`server/internal/domain/analytics/queries.go`) — filtering, FY
  scoping, period pushdown (concrete resolved bounds), grouping,
  ranking and bounding all in PostgreSQL; Go orchestrates
  (effective-FY resolution, period parsing, response composition).
  Every surface request is one pinned REPEATABLE READ read-only
  transaction (single-snapshot, like the retired one-RPC reads).
  Positions are as-at: current cross-FY outstanding for an open year;
  the frozen closing record for a closed year (ageing frozen at the
  FY end). The virtual-acquisition rule (PUR-TRD prefix OR all
  trade-in items) is expressed in SQL (`vpg`).
- **Dashboard**: a real-time read — today/this-month FILTER sums, the
  global in-stock valuation, the as-at outstanding position, and a
  recent-activity preview bounded IN PostgreSQL (per-source latest-N
  CTEs + UNION ALL + ORDER BY + LIMIT 5). The purchase register's
  interactive working set (search/supplier/status/sort) is
  server-evaluated with facet + filtered-total aggregates.
- **The ONE canonical paginated register contract**
  (`/api/analytics/{sales|money|purchase|inventory}/register`):
  bounded keyset pages in the `{items, page, fy, period}` envelope;
  summary metrics and detailed records are separate read concerns.
- **Reports**: detail reports read the authoritative tables directly
  with the actual requested filters (period pushdown — a one-day
  report never touches the rest of the FY); the Business Summary
  reuses the analytics aggregate query layer
  (`analytics.LoadReportAggregates/LoadReportPosition`). The retired
  generic `analytics_workspace` fold (and its redundant second full
  scan on every export) is gone; `parity_machinery_test.go` keeps the
  old-side engine of the parity oracle test-only until migration 0071
  (DROP FUNCTION) is applied, when the oracle is deleted with it.

## Messaging (WhatsApp)

- Manual sends are durable jobs: POST returns **202 + jobId** (never a
  delivery claim). The single behavior layer
  (`web/src/features/messaging/useManualMessageSend.ts`) shows neutral
  "Sending…" feedback, observes the job over SSE
  (`GET /api/message/jobs/{id}/stream`: auth → current durable state →
  changes-only updates → close at terminal), and reports ONLY the
  truthful terminal outcome. Re-clicking attaches to the existing
  equivalent job.
- Failures surface **product-level codes + safe text**
  (`WHATSAPP_TEMPLATE_UNAVAILABLE`, `WHATSAPP_SEND_FAILED`,
  `WHATSAPP_UNDELIVERABLE`, `WHATSAPP_DELIVERY_UNCLEAR`, …) mapped by
  the BACKEND (`messages/producterrors.go`). Raw Meta codes / WAMIDs /
  attempt counts appear only in Message History and server logs.
- Durable states — pending / processing / awaiting_delivery /
  succeeded / failed / cancelled / ambiguous — with leases
  (SKIP LOCKED), bounded retries, webhook HMAC (fail-closed), delivery
  dedupe by wamid, and ambiguous-send protection (never a blind
  retry). SSE disconnects change nothing durable; refresh and
  reconnect reconstruct from HTTP/durable state.

## Template contract

- The application's template contract is ONE source-controlled file:
  `server/internal/domain/messages/templates.json` (embedded by Go at
  build time). It contains application-owned facts only — NO approval
  status. **Meta is the authority** for whether a template exists /
  is approved: sends submit with the manifest's configured name and
  Meta's response is classified (the 132000 family fails terminally).
- The runtime template DB registry is GONE (migration 0059) — no
  sync, no provisioning, no local approval gate, no Templates UI.
- **Operator tool** (`tools/whatsapp-templates`): check what Meta
  actually has (`bun run check`), create only what's missing and only
  when explicitly asked (`--create-missing` / `--create <key>`,
  idempotent, duplicate-create races absorbed by re-reading Meta,
  never replaces existing templates, `--dry-run` to preview payloads).
  It reads the same manifest JSON and never touches PostgreSQL or the
  application runtime.

## Migrations (this refactor)

- `0059_drop_template_registry.sql` — drops `message_templates` + its
  index/policies/grants/publication membership after all runtime
  callers were removed.
- `0060_role_keyed_maintenance_escape.sql` — the maintenance escape
  (`fusionone.maintenance='on'`) now requires membership in the
  `fusionone_maintenance` group role (granted to the DB admin only)
  AND the GUC. The runtime app role can no longer bypass the
  closed-year/lifecycle guards by setting a session GUC.
- `0062`–`0064` — the authentication OTP schema (identity verification
  columns, `auth_transactions` + `auth_challenges`, session provenance,
  store branding keys). Applied history keeps its original filenames.
- `0065_final_auth_cleanup.sql` — the authentication cutover: revokes
  every still-live pre-MFA session (`revoked_reason='mfa_cutover'`),
  drops `auth_tokens`, and renames the retention function to
  `cleanup_auth_transactions`.
- `0066_canonical_auth_model.sql` — the canonical auth model completion:
  `auth_challenge_deliveries` (multi-transport delivery telemetry),
  `app_sessions.recent_verification_at` (backfilled from login MFA),
  and the preferred-channel invariant (a WhatsApp preference requires a
  verified phone, CHECK-enforced).
- `0067_alerts_schema.sql` — the mutation-maintained alerts architecture
  (one open row per condition occurrence, per-user states, the durable
  admin-email outbox). `0068` backfilled it; `0069` retired the old
  request-time notices runtime.
- `0070_analytics_read_indexes.sql` — the REARCH-3 read-architecture
  indexes (payments/ledger FY+date; the sale_items/purchase_items FK
  joins). `0071_retire_analytics_workspace.sql` drops the obsolete
  workspace fold function (0058 stays immutable history;
  `financial_year_closing_snapshot` is KEPT — the compact frozen-position
  read). 0070–0071 are pending application (the admin credential is
  currently unavailable); `RequiredSchemaVersion` moves to `0071` when
  they apply.
- One canonical process: apply with
  `bun database/tools/apply.ts --env <env-file>` (the environment file
  carrying the privileged `SUPABASE_DB_URL` DSN) against
  `database/migrations/` — the sole authoritative SQL migration
  history (no parallel production tree; REARCH-3 deleted them). The
  server verifies the schema floor at boot (`RequiredSchemaVersion`).

## Operational checks before TEST messaging verification

1. Run `bun run probe-claimer.ts` (database/tools). It lists every
   other session and flags potential external message-job claimers
   (`LISTEN message_job_ready`, SKIP-LOCKED claims). **If a claimer
   appears, do not run send-capable verification** — continue with
   non-send tests only.
2. Confirm SEND is unconfigured on this instance when real sends are
   not intended (empty `META_ACCESS_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` /
   `WHATSAPP_WABA_ID` in `server/.env` → the dispatcher stays
   disabled and reports it truthfully on `/api/status`).
3. Never send real customer messages from the TEST environment.
