# FUSIONONE Database

The canonical migration chain and database documentation for FUSION ONE.

- **TEST** (Supabase project `egdrnhtmclvhsfjvhyam`) carries the full chain
  `0001–0074` (applied in order through tools/apply.ts; the Go server's
  required schema version is `0074_link_free_alert_outbox.sql`).
- **One canonical process** (REARCH-3): `database/migrations/` is the sole
  authoritative SQL migration history. There is no second production
  schema tree, no parallel restore path, and no production-migration
  runbook — the obsolete parallel trees (`legacy-data/`, `production/`,
  `production-migration/`, `PRODUCTION_MIGRATION.md`) were deleted;
  `git history` preserves them. Create and apply migrations ONLY through
  the ordered chain below.

## Layout

```
database/
  migrations/          # THE canonical chain — numbered, forward-only, applied
                       #   ONLY by tools/apply.ts (recorded in public.schema_migrations)
    0001–0015          # the original application baseline (extensions, schema,
                       #   functions/triggers, security/storage, roles, durable
                       #   messaging, trade-in/proforma, canonical RPCs,
                       #   validation/search, numbering)
    0016–0039          # the legacy application's evolution (party documents,
                       #   FY lifecycle + closing, canonical inventory model,
                       #   payment attribution, message-system rearchitecture,
                       #   payment-details final architecture, phone uniqueness)
    0040–0043          # Go reimplementation foundation: fusion_app runtime role,
                       #   Go authentication (roles/permissions catalog, sessions,
                       #   tokens, audit, require_app_permission), store/FY Go grants
    0044–0051          # Go domain grants: parties, search, inventory, purchases,
                       #   bill-number guard, sales/proformas, payments/accounts,
                       #   analytics/reports
    0052–0053          # messaging runtime grants + (0053: realtime NOTIFY
                       #   triggers, later removed by 0057)
    0054–0056          # FINAL CLEANUP: legacy browser policies/grants/RPCs and the
                       #   auth.users coupling retired; deny-all browser posture;
                       #   restrictive default privileges
    0057               # browser realtime NOTIFY machinery removed (the
                       #   /api/realtime WebSocket is gone; HTTP + per-job SSE
                       #   only; message_job_ready dispatcher wake-up kept)
    0058               # analytics workspace RPCs (R6): analytics_workspace(),
                       #   financial_year_closing_snapshot() and the now-retired
                       #   notices_feed() (the request-time fold/notices/closing
                       #   reads consolidated behind SECURITY INVOKER functions;
                       #   notices_feed was dropped by 0069 — see below)
    0059–0062          # template-registry authority removal (0059), the
                       #   role-keyed maintenance escape (0060), the legacy
                       #   object cleanup (0061) and the store branding keys (0062)
    0063–0066          # Auth V2: the channel-agnostic OTP model
                       #   (auth_transactions/auth_challenges/auth_challenge_
                       #   deliveries), pending-destination contact change
                       #   (0064), final legacy-auth cleanup (0065) and the
                       #   canonical auth model (0066: recent_verification_at,
                       #   preferred_mfa_channel CHECK, the dual-use session
                       #   provenance + step-up refresh)
    0067               # ALERTS SCHEMA: public.alerts / alert_user_states /
                       #   alert_email_deliveries (all RLS-enabled), the
                       #   private.* alert lifecycle helpers (upsert_open_alert,
                       #   resolve_alert, the domain-owned maintain_sale_alert /
                       #   maintain_purchase_alert / maintain_proforma_alert /
                       #   maintain_inventory_alerts / maintain_zero_stock_alert
                       #   / maintain_fy_ended_alert / maintain_user_alerts /
                       #   maintain_message_job_alert(s)), the visibility/
                       #   escalation ranks, the alert-recipient policy, the
                       #   email-outbox claim/complete/recover primitives, the
                       #   alerts.read + alerts.security.read permissions (and
                       #   the safe migration of every notices.read grant to
                       #   alerts.read). Indexes: idx_alerts_type_visible,
                       #   idx_alerts_group_open, idx_alerts_source,
                       #   uq_alerts_open_condition, uq_alerts_condition_
                       #   occurrence, idx_alert_user_states_user,
                       #   idx_alert_email_due, idx_alert_email_claim_expiry,
                       #   alert_email_deliveries_dedupe_key_key.
    0068               # ALERTS BACKFILL: the one-time, idempotent, domain-
                       #   specific backfill that establishes the current
                       #   eligible alert occurrences from existing business
                       #   records (overdue receivables/payables, old inventory,
                       #   aging trade-in stock, old proformas, the ended FY),
                       #   with future visibility (visible_at) for not-yet-aged
                       #   records. Email baseline policy: backfilled incidents
                       #   NEVER enqueue email (no historical flood).
    0069               # RETIRE NOTICES: drops public.notices_feed() (the
                       #   request-time full-scan detector), the notices.read
                       #   permission and its role grants, and the legacy
                       #   message_jobs_app_read RLS policy (0052's
                       #   message_jobs_app_all runtime policy remains the
                       #   trust boundary). Pre-drop dependency assertions
                       #   (no view/function/policy depends on the retired
                       #   objects) and post-drop verification (the canonical
                       #   alerts.read + alerts.security.read grants + the
                       #   alerts tables + their RLS posture all intact) are
                       #   transactional. The active runtime is alerts-only;
                       #   historical migrations 0051/0058 keep their notices
                       #   terminology because migration history is immutable.
    0070–0071          # REARCH-3: the analytics read-architecture indexes
                       #   (payments/ledger FY+date, the sale_items/purchase_items
                       #   FK joins) and the retirement of
                       #   public.analytics_workspace (0058 remains immutable
                       #   history; the closing-snapshot RPC is kept — the
                       #   compact frozen-position read).
    0072               # RESEND EMAIL OUTBOX: the template-based durable
                       #   alert_email_deliveries intent (claim fencing,
                       #   exhaustion-aware retry, the 24h idempotency-window
                       #   discipline, payload immutability) and the auth
                       #   delivery reservation states ('sending').
    0073               # EMAIL-ONLY AUTHENTICATION: phone_number becomes
                       #   ordinary profile text (phone_verified_at /
                       #   preferred_mfa_channel + the phone uniqueness and
                       #   shape-security constraints retired);
                       #   transaction-scoped email-ownership proofs
                       #   (verified_destination/verified_at), step_up/
                       #   email_change session binding
                       #   (initiating_session_id), the exact challenge
                       #   destination binding, the one-live-per-(user,purpose)
                       #   partial unique index, and the cutover (live
                       #   transactions cancelled, WhatsApp-MFA sessions
                       #   revoked, recent-verification cleared; historical
                       #   evidence preserved).
    0074               # LINK-FREE ALERT OUTBOX: the immutable first-attempt
                       #   idempotency anchor (first_attempted_at) + the
                       #   uncertainty latch (uncertain_attempt) with the
                       #   truthful accepted/failed/pending/quarantined
                       #   outcome vocabulary (accepted_at), the no-arg
                       #   enqueue_due_user_setup_emails() (system-alert
                       #   TITLE/MESSAGE admin oversight), and the safe
                       #   conversion of existing intents to the six
                       #   link-free template contracts.
  tools/               # the canonical migration + TEST-fixture tooling ONLY:
                       #   apply.ts (the runner), reset-test.ts,
                       #   seed-test-baseline.ts, staff-user-fixture.ts,
                       #   owner-password-reset.ts, job-terminal.ts,
                       #   baseline-check.ts, set-role-password.ts,
                       #   probe-claimer.ts, probe-pooler-role.ts, r2-verify.ts,
                       #   supabase-platform-shim.sql (the local/CI platform
                       #   emulation), verify-forward-0072.ts +
                       #   verify-forward-0073-0074.ts (the isolated
                       #   forward-migration verification harnesses)
                       #   (the point-in-time prodreconc/drill/message-tests
                       #   runbook tools were deleted with the parallel
                       #   trees at REARCH-3; git history preserves them)
```

## Architecture (enforced by the database, final state)

* **Identity**: `public.users` is the self-sufficient user table — email
  (canonical, unique — the ONLY login identity), Argon2id password hash,
  `user_type` role reference into the `roles` catalog (owner | user | NULL;
  NULL = unprovisioned = fail-closed), verified-contact columns
  (`email_verified_at`, optional `phone_number`/`phone_verified_at`) and
  `preferred_mfa_channel` (email | whatsapp; a WhatsApp preference cannot
  survive without a verified phone — CHECK, 0066). The legacy Supabase-Auth
  coupling (the `auth.users` FK, the provisioning trigger) was removed at
  0054; authentication is the Go server's email + password + OTP flow with
  opaque server-side sessions.
* **Sessions & challenges**: `app_sessions` (SHA-256 digests, expiry,
  revocation, provenance `auth_method`/`mfa_verified_at` plus the
  server-authoritative `recent_verification_at` — 0063/0066) and the
  channel-agnostic OTP model `auth_transactions` / `auth_challenges`
  (one active challenge per transaction; the same unexpired code is
  delivered through every verified transport) with
  `auth_challenge_deliveries` telemetry (0063/0066). The legacy
  single-use-link `auth_tokens` table was dropped by 0065. All sessions
  are validated live per request — blocked/roleless accounts lose access
  immediately.
* **Authorization**: two challenges. The Go permission middleware resolves
  the role live from `role_permissions`; every write transaction re-verifies
  via `private.require_app_permission(...)` (SECURITY DEFINER) with the
  transaction-local `app.user_id` context. The catalog is migration-seeded
  (`roles` / `permissions` / `role_permissions`), not application data.
* **Account status**: `public.users.status ∈ {active, blocked}`; the owner
  can never be blocked (CHECK); never-zero-active-owners (trigger);
  `display_name` trim normalization.
* **Shared data**: all authorized users share the same business dataset;
  there is no per-user business-data tenancy.
* **RLS + grants, final posture**: RLS stays enabled everywhere. The Go
  runtime connects as the least-privileged `fusion_app` role (NOBYPASSRLS,
  explicit per-table policies/grants from 0041–0053). The legacy browser
  roles (`anon`, `authenticated`) have NO policies and NO grants in the
  application schemas (deny-all, 0054), and default privileges no longer
  re-grant them. `service_role` retains only platform-managed storage
  access (unused by the application — Cloudflare R2 is the object store;
  Supabase is PostgreSQL only).
* **DB-native primitives** (kept deliberately — the genuinely
  concurrency-sensitive invariants): the bill-number claim helpers (under
  FY row locks), `lock_financial_year` / `lock_fy_covering_date`,
  `business_date`, the messaging SKIP LOCKED claim/recover/complete/advance
  primitives, the open-year write-guard trigger family, the FY lifecycle
  guard, inventory identity validation + sold-identity freeze, phone
  canonicalization triggers, the users invariants, and the internal
  `message_job_ready` NOTIFY trigger (the dispatcher wake-up). The business
  workflows themselves live in the Go server's transactions (ports of the
  RPCs that 0054 retired — see `IMPLEMENTATION_PROGRESS.md`).
* **Alerts** (the canonical operational-attention system, 0067–0069):
  `public.alerts` (one row per distinct open condition occurrence, with a
  stable `condition_key`, `group_key`, `domain`, `severity`, `visible_at`
  for future visibility, `escalate_at`/`escalated_severity` for read-time
  escalation, `amount` NUMERIC(12,2), structured `context` JSONB, and the
  `source_type`/`source_id` polymorphic ownership), `alert_user_states`
  (per-user `read_at`/`acknowledged_at`/`dismissed_at` — business
  resolution is global, user state is per-user), and `alert_email_deliveries`
  (the durable administrator-email outbox: dedupe key, due_at, claim lease,
  retry state, terminal outcome). All three are RLS-enabled. The
  `alerts.read` permission (owner + user) and `alerts.security.read`
  (owner-only) gate the read model — sensitive domains (Users/Security,
  System/Integrations) are owner-only and a non-owner cannot infer them
  through counts, severities, IDs, cursors or errors (RLS returns the same
  NOT_FOUND as for an unknown group). Domain-owned `private.maintain_*`
  SQL functions (one per business domain: sale, purchase, proforma,
  inventory, zero-stock, FY, user, message-job) are called inside the
  business transaction so the alert state commits atomically with the
  authoritative business mutation — there is no detached detection engine
  and no periodic business-data scan. Time-based conditions register
  `visible_at` in the future during the natural source operation (invoice
  creation, stock receipt, etc.); the indexed `WHERE visible_at <= now()`
  predicate includes them automatically when their date arrives, without a
  generator. The Go `alerts` package owns the read service (Summary, Groups,
  GroupItems with SQL-level keyset pagination, Get, MarkRead, Acknowledge,
  Dismiss), the messaging/security/system incident helpers
  (`OpenIntegrationIncident`, `ResolveIntegrationIncident`,
  `RecordAuthFailure`, `ResolveAuthFailures`, `EnqueueOwnerGrantEmail`,
  `FYClosingBlocked`) and the durable Resend template email worker (idempotent claim,
  bounded exponential backoff, restart recovery, incident consolidation
  for shared provider outages, loop suppression when Resend itself fails).
  The retired `public.notices_feed()` request-time detector and the
  `notices.read` permission/grants were dropped by 0069; the active runtime
  is alerts-only. Historical applied migrations keep their notices
  terminology (migration history is immutable).

## Applying the canonical chain

The runner (`database/tools/apply.ts`) takes the privileged migration DSN
ONLY through an explicitly supplied environment file — never the process
environment, never `database/tools/.env`:

```bash
# 1. Create the environment file carrying the privileged migration DSN
#    (a disposable local target here; a hosted project uses its pooler DSN):
printf 'SUPABASE_DB_URL=postgresql://postgres:<pw>@<host>:<port>/postgres\n' \
  > /tmp/migration.env
chmod 600 /tmp/migration.env

# 2. Apply the canonical chain through the explicitly supplied file
#    (add --production for production targets: TLS required, the restricted
#    fusion_app runtime role refused; --to=<filename> bounds the chain):
bun database/tools/apply.ts --env /tmp/migration.env

# 3. Remove the environment file when finished.
rm /tmp/migration.env
```

The runner applies `migrations/*.sql` in order and records them in
`public.schema_migrations`; credentials are never printed. `--fresh`
(additionally gated by `FUSIONONE_ALLOW_FRESH_RESET=yes` inside the same
environment file) may only target a verified disposable LOCAL test database
(a loopback host) — a hosted project can never be a `--fresh` target. The
TEST baseline procedure (reset → seed → staff fixture) is documented in
`IMPLEMENTATION_PROGRESS.md`.

## History

The original baseline was reconstructed (2026-10-02) from a full forensic
dump of the live TEST database — the authoritative current architecture —
NOT by replaying the archived patch history (the `reference/database/old/`
snapshot was removed after the reimplementation; git history preserves it).
The Go reimplementation (M0–M16, 2026-10-30 →
2026-10-31) evolved the chain additively to the final state; see
`IMPLEMENTATION_PROGRESS.md` for the per-milestone record.
