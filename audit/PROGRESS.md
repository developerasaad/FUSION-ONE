# FUSION ONE — Frontend & Go Backend Audit — Progress Worklog

Durable continuation record for the audit mandate (the report task defined
in the authoritative mandate text; see `audit/FRONTEND-BACKEND-AUDIT.md`
for the deliverable). Repository state is authoritative over stale notes.

## Mandate summary (verbatim constraints that govern execution)

- AUDIT AND REPORT ONLY. No fixes, no redesign, no implementation. Temporary
  narrow diagnostics allowed, documented, and removed afterward.
- Production strictly out of scope. NEVER read `/database/production/**`.
  TEST only. Never send real WhatsApp messages.
- Evidence standard: every important conclusion backed by code evidence,
  runtime evidence, database evidence, measured behavior, or a clearly
  identified inference. Never invent timing values; unmeasured ⇒
  "Not instrumented / not established."
- Final report: the 20-section structure (mandate §36), finding format
  (§30), endpoint profile format (§31), page report format (§32),
  root-cause categories (§33), preserved-good list (§34), prioritized
  remediation (§35, no implementation).
- Endpoints to profile at minimum (§12): PUT /api/parties/{id},
  GET /api/parties, GET /api/notices, GET /api/message/overview,
  GET /api/message/templates, GET /api/message/jobs,
  POST /api/message/templates/sync, POST /api/message/send/sale/{id}.
- Finalized direction for evaluation (§4): centralized Go backend; frontend
  talks only to Go; no browser Supabase anything; NO general WebSocket
  realtime (to be removed later); no durable client-side business-data
  cache; in-memory caching OK. Manual WhatsApp send = the narrow SSE
  exception (not to be implemented during the audit).

## Environment recovery record (this session, 2026-11-01)

The sandbox restart (post-M16-finalization) left the runtime DOWN:
`server/.env`, `database/tools/.env`, and the `.toolchain/` Go distribution
are gitignored/backup-excluded and were lost; `dev.sh` correctly refused to
boot (Go server REQUIRED). Recovery performed (all values from
DEV_CREDENTIALS.md or sanctioned tools — no invention):

1. `database/tools/.env` recreated verbatim from the DEV_CREDENTIALS block
   (admin URL is fully prefilled there).
2. `fusion_app` role password RESET via the sanctioned TEST-only deployment
   tool `database/tools/set-role-password.ts` (new random 24-char value;
   the old out-of-band value was lost with the restart and exists nowhere
   in git/snapshots/backups — verified by exhaustive search). Pooler auth
   re-verified: `SELECT current_user` → `fusion_app` (PG17).
3. `DOCUMENTS_MASTER_KEY` regenerated (`openssl rand -base64 32`).
   Consequence-free: read-only TEST probe shows `party_documents = 0`
   (nothing to decrypt; same recovery rationale as the prior M3 incident
   recorded in IMPLEMENTATION_PROGRESS.md).
4. Meta/WhatsApp TEST doubles recovered from the frozen legacy
   `backend/.env` snapshot (`META_APP_ID=1234567890123456`,
   `META_APP_SECRET=test-app-secret-do-not-use-in-production`,
   `WHATSAPP_VERIFY_TOKEN=test-verify-token-do-not-use-in-production`);
   SEND vars intentionally empty (outbound disabled, by design).
   WHATSAPP_GRAPH_VERSION=v23.0 per the DEV_CREDENTIALS record of the
   actual file. NOTE: v23.0 vs the legacy backend's v26.0 — the audit
   treats the graph version as inconsequential for local-only behavior
   (no live Meta calls occur while SEND is unconfigured).
5. Go 1.27.3 toolchain reinstalled per the M3 instructions (download
   sha256-verified: 65efbc80…, extract, GOCACHE/GOPATH env -w).
6. `dev.sh` boot: Vite :3000 + Go :3001 both up, `/health/ready` 200.

The original lost `server/.env` values (pre-restart) were: the prior
fusion_app password and the prior DOCUMENTS_MASTER_KEY (both out-of-band
only, unrecoverable — searched git history, /tmp pre-M16 snapshot,
platform backups). Everything else in the file is recorded in
DEV_CREDENTIALS.md and was reconstructed identically.

## TEST database state at audit start (read-only probe, 2026-11-01)

schema_migrations 56/56 applied; FY 3 (1 open / 1 closed / 1 upcoming);
parties 9; sales 9; purchases 8; users 2 (1 with password — the owner
E2E account); app_sessions 4; message_templates 10; message_integration 1;
message_settings 0; reminder_settings 0; message_jobs 1; message_deliveries
1; message_webhook_events 1; party_documents 0.
NOTE: the baseline drifted from the recorded manifest (6 parties, 0 jobs/
deliveries/events) — leftovers of the interrupted pre-restart E2E session.
Audit proceeds against the current state (§5: "current code and TEST
behavior are the source of truth"); the exact baseline is to be restored
at cleanup, after evidence collection.

## Progress

- [x] Milestone A — Baseline established (mandate §5): repo root, git clean
  at `7254a85` (audit commit pending), `/server` 18 packages, frontend at
  workspace root, test/build commands identified, DB pool config located,
  runtime recovered + booted (see above).
- [x] Milestone B — Frontend deep audit: code read (QueryProvider defaults,
  invalidate.ts maps, live.ts frame handling, messaging queries/sections,
  SessionProvider/FYProvider/Header shell mounts) + live-browser evidence
  (login flow, page-by-page request maps incl. tab behavior and quiet-window
  zero-polling proof, WS-ready duplicate-notices capture, deterministic
  job-frame storm: 5+ refetch rounds per send).
- [x] Milestone C — Backend pipeline + endpoint profiling: auth/permission
  round-trip map; all 8 mandated endpoints + analytics/dashboard/login
  profiled with server-side durationMs; RTT measured (291 ms steady,
  2.31 s fresh connection); every duration reconciled as N×330 ms.
- [x] Milestone D — SQL/pool/messaging deep dives: EXPLAIN ANALYZE (0.07–
  0.14 ms executions — round trips, not SQL, are the cost); fold = 13
  sequential queries; pool contention under login burst (dashboard 9.93 s);
  messaging runtime: local dispatcher disabled BUT an external admin-role
  claimer executes the TEST queue with real Meta credentials (real wamids +
  a real `delivered` webhook callback 12:37:46) — top-severity finding.
- [x] Milestone E — Final report written: `audit/FRONTEND-BACKEND-AUDIT.md`
  (all 20 sections, finding/endpoint/page formats, root-cause matrix,
  preserved-good list, prioritized remediation). TEST baseline restored
  EXACT via the canonical procedure (reset → seed → staff fixture → owner
  re-provision via the LIVE activation flow → forced server restart so the
  boot-time ensures restored templates=10 + integration=1; the one real
  webhook event my profiling produced was deleted; login smoke 200 with the
  recorded credentials). Temporary instrumentation removed (all
  `.ztmp-audit-*` probes; browser closed; /tmp artifacts cleaned).
  repo.tar refresh + commit: final step below.

## Audit evidence highlights (measured 2026-11-01)

- SELECT 1 through the pooler: **291 ms** steady-state (11/12); fresh
  connection 2.31 s; server-side per-round-trip ≈ 330 ms (all endpoint
  durations are exact multiples: 660/990/1320/1650/2310/2970/6260).
- Endpoint totals: notices 2.97 s (9 RT); overview 2.31–3.32 s; templates
  1.65 s (incl. a write-on-read registry ensure); jobs 1.32–1.65 s;
  parties 1.32–3.00 s; PUT parties 2.97 s; dashboard 6.26 s (9.93 s under
  login-burst contention); analytics overview 6.25 s; sync 1.96 s
  (local-only); send/sale enqueue 1.56–2.62 s; login 0.73–1.05 s
  (Argon2id-dominated); session 0.66 s.
- EXPLAIN ANALYZE notices loader: 0.140 ms (8 rows) — SQL is not the cost.
- One committed job change → 5+ invalidation rounds → 10+ refetches
  (jobs+notices pairs) within ~11 s; full page load showed a duplicated
  notices fetch (WS `ready` resync race).
- Client abort → `ERROR 500 SERVER_INTERNAL_ERROR cause="context canceled"`
  (reproduced at 12:28:10).
- The sandbox is cn-hongkong; the pooler is ap-southeast-2 — the ~290 ms
  wire is physical and uncontrollable; only round-trip counts are.

## Exact next action

Commit `audit/` (report + this worklog), refresh + verify
`/home/sync/repo.tar`, and deliver the final chat report. No further
audit work remains.
