# FUSION ONE Current Frontend & Go Backend Audit

> Evidence-based audit of the CURRENT implementation, performed 2026-11-01
> against the live stack (Vite :3000 → Go `cmd/fusionone` :3001 → TEST
> Supabase pooler, schema 56). Every number below was measured this session
> (curl `time_total`, server `durationMs` access logs, `pg_stat_activity`,
> `EXPLAIN ANALYZE`, and real-browser network capture). Unmeasured items are
> marked "Not instrumented / not established". No fixes were implemented.

## 1. Executive Findings

1. **The dominant performance factor is database round-trip latency, not
   SQL, not React.** The sandbox runs in `cn-hongkong` while the TEST
   database pooler is `aws-0-ap-southeast-2` (Sydney): every query costs
   ~290–330 ms of network (measured: `SELECT 1` = 291 ms steady-state,
   11/12 samples). Every endpoint's total time reconciles exactly as
   `N × ~330 ms` where N = its sequential round trips. `/api/notices` =
   9 round trips = 2.97 s. `/api/dashboard` = 18 round trips = 6.26 s.
   The same queries execute in 0.07–0.14 ms on the database (EXPLAIN
   ANALYZE) — "query execution is fast but many network round trips make
   the endpoint slow" is the precise diagnosis (mandate §15's distinction).
2. **Every authenticated request pays 3 authorization round trips before
   its handler runs** (`Validate` session+user JOIN, `Touch` session
   last-seen UPDATE, `hasPermission` role_permissions join), ~1 s at this
   latency. The session+user resolution is one query (good); the
   permission check re-reads `public.users` a second time.
3. **The request storm is real, reproduced deterministically, and its
   mechanism is fully attributed**: one committed change to
   `message_jobs` → one realtime `changed` frame →
   `invalidateMessageJobCaches` invalidates 4 query families → every
   active observer refetches. One manual send's lifecycle produced **5+
   rounds of `GET /api/message/jobs` + `GET /api/notices` pairs (10+
   requests) within ~11 seconds**, exactly the "repeated within seconds"
   pattern from the mandate's logs. A full page load additionally showed
   a **duplicated `GET /api/notices`** caused by the WebSocket `ready`
   resync invalidating notices after the initial fetch completed.
4. **An external process is executing the TEST message queue with real
   Meta credentials.** Jobs created on this instance (whose own dispatcher
   is disabled — "ZERO outbound claims" warning) were claimed and executed
   within seconds by an external claimer connected as the `postgres` admin
   role (a `LISTEN message_job_ready` session since 11:32, webhook claim
   scans). Real wamids were returned and a **real Meta `delivered` webhook
   callback arrived at 12:37:46** for a send initiated during profiling.
   This is simultaneously a latent compliance hazard (real WhatsApp sends
   from TEST data) and the reason the local "outbound disabled" truth is
   wrong in practice.
5. **Client cancellation is misclassified as 500.** Aborting a dashboard
   request mid-flight produced `code=SERVER_INTERNAL_ERROR status=500
   cause="context canceled"` at ERROR level (reproduced on demand).
6. The frontend is **structurally sound**: one TanStack client, semantic
   central invalidation, tab-scoped lazy mounting (only the active
   Messaging tab mounts), no polling, no background/idle fetches (10 s
   quiet window measured zero requests), `refetchOnWindowFocus/Reconnect`
   disabled, in-memory cache only. The amplification comes from realtime
   invalidation fan-out, not from page mounting.
7. Login latency 0.7–1.05 s is Argon2id-dominated (expected security
   cost); login round trips are minor beside it.
8. The current manual-send UX **shows a success toast at queue time**
   ("Invoice queued" / "Already sending") — the exact behavior the
   finalized direction (§4/§26) prohibits. Job status is observed via the
   `jobsForRef` read + realtime invalidation; no SSE exists today.

## 2. Current System Execution Model

- **Browser → SPA (Vite :3000)**: React 19 + TanStack Query v5, one
  `QueryClient` (staleTime 5 min default, gcTime 30 min, retry 1,
  refetchOnWindowFocus/Reconnect false). All data flows through
  `apiFetch` (same-origin cookie JSON under `/backend/api/*`), the Vite
  proxy strips `/backend` → Go `:3001`. No Supabase from the browser.
- **Go server**: one bounded pgx pool (`MaxConns 8, MinConns 1`, lifetime
  30 m, idle 5 m, health check 30 s) shared by HTTP handlers, the
  messaging runtime, webhook processor, and recovery loop; two dedicated
  LISTEN sessions created outside the pool (`message_job_ready` only when
  SEND is configured — currently absent; `fusionone_realtime` always).
  Per-request auth: `RequireSession` (1 query: session JOIN users) +
  `Touch` (1 UPDATE) — permission-gated routes add `hasPermission`
  (1 query). Mutation services wrap `WithUserTransaction`:
  BEGIN + `set_config('app.user_id')` + `private.require_app_permission`
  + work + COMMIT.
- **Realtime**: `/api/realtime` WebSocket; server LISTENs on
  `fusionone_realtime`; migration-0053 triggers emit NOTIFY on committed
  changes to `message_jobs`, `message_deliveries`, `message_templates`,
  `message_integration`; the hub fans out `changed` frames; every
  (re)connect is greeted with `ready`; sessions revalidate every 30 s;
  client pings every 30 s; reconnect backoff 1 s→30 s.
- **Messaging runtime** (local instance): dispatcher started only when
  `SendConfigured()` (currently false → warning, no dispatcher, no
  job-ready LISTEN); webhook processor + recovery loop always run.
  **External claimer overrides this in practice** (Finding 4).

## 3. Frontend Architecture and Runtime Behavior

- Providers: `SessionProvider` (['auth-session'], 60 s stale +
  ['store','current']) → `AppShell` mounts `FinancialYearProvider`
  (['financial-years'], 60 s) + `useMessagingLive` (the one WebSocket) +
  `Header` (['notices'] via `useNotices`, 30 s).
- Messaging hooks (`features/messaging/queries.ts`): overview 15 s,
  settings 15 s, jobs (infinite) 15 s, job detail 15 s, templates 30 s,
  payment details 30 s. `jobsForRef` per business object 15 s.
- Central invalidation (`features/invalidate.ts`): every mutation goes
  through one helper owning the complete affected key set (e.g.
  `invalidateSales` → 10 families). Broad by design for lifecycle
  transitions; list-scoped for record edits.
- `live.ts`: `ready` → resync = invalidate `['messaging']`, `['message']`,
  `['notices']`. `changed` frame per table: jobs → overview + jobs +
  jobs-ref + notices (+ per-job detail key); deliveries → same via job
  id; templates → templates + overview; integration → overview.
- StrictMode is ON (dev): effects double-mount; `useMessagingLive`
  briefly opens two sockets on every full page load (server log:
  connect/disconnect pairs ~1 ms apart; both count toward
  `connections=N`).

## 4. Backend Architecture and Request Lifecycle

Chain: `recoverPanic → requestID → injectLogger → accessLog → bodyLimit`
→ Router dispatch → domain handler. `RequireSession`/`RequirePermission`
wrap handlers at registration. Access log records `durationMs`; request
ids propagate (`x-request-id` header + envelope).

## 5. Authentication and Authorization Runtime Cost

| Step | Round trips | Notes |
|---|---|---|
| `Validate` (session+user+role+status) | 1 | single JOIN — good |
| `Touch` (last_seen_at) | 1 | fire-and-forget UPDATE; WHERE throttles writes but the round trip still happens every request |
| `hasPermission` (gated routes) | 1 | re-reads `users` (2nd read of same row per request) |
| `WithUserTransaction` (mutations) | +2 | BEGIN + `set_config` |
| `require_app_permission` (mutations) | +1 | the PostgreSQL second line — must stay |
| COMMIT | +1 | |

Measured: `/api/auth/session` 660 ms = 2×330 (validate+touch, handler
returns cached principal). Permission-gated GETs: 990 ms before the
handler. `PUT /api/parties/{id}`: 2.97 s total = 3 auth + BEGIN +
set_config + require_app_permission + UPDATE + SELECT + COMMIT.
The same guarantee could be achieved with fewer round trips (e.g. fold
`hasPermission` into `Validate`'s JOIN, or Touch piggy-backed) — but per
mandate §27 no weakening of revocation/disable/immediate-access is
acceptable; any consolidation must preserve live per-request resolution.

## 6. Database Access and Connection Pool

- Pool: `MaxConns 8` shared by HTTP + messaging + webhook + recovery.
  LISTEN sessions are dedicated (outside the pool) — correct design.
- Measured latencies (tools → pooler, same network path as the server):
  steady-state `SELECT 1` = **291 ms** (11/12 samples, 1 outlier);
  fresh connection (TCP+TLS+auth+first query) = **2.31 s**; server-side
  per-round-trip ≈ **330 ms** (every endpoint duration is an exact
  multiple: 660/990/1320/1650/2310/2970).
- Contention: the login burst (6 parallel requests) inflated
  `/api/dashboard` from 6.26 s to **9.93 s** and `/api/notices` to 4.34 s;
  first-request-of-burst penalties (+1.65 s) match fresh pool-connection
  establishment (5×330 ms TLS+auth).
- 15-session pooler cap (documented previously) + `MaxConns 8` means a
  page-load storm serializes on connection acquisition. Raising MaxConns
  alone is not the fix (mandate §14): the round-trip count is.

## 7. Current WebSocket/Reactivity Audit

- Registered once at shell level; survives in-app navigation (never
  dropped); one connection per loaded document (StrictMode briefly two —
  server-observed connect/disconnect pairs).
- `GET /api/realtime status=101 durationMs=87137` in the log is the
  connection LIFETIME, not handshake latency (handshakes complete in
  ~0.6–0.9 s; the 3.2 s entry was a StrictMode double-mount window).
- Server cost per connection: a goroutine pair, a 30 s session
  revalidation (1 `Validate` query each = 330 ms), ping ticker; bounded
  queues with slow-client disconnect (1013). `MaxConnections` default 64.
  The LISTEN session is shared — the fan-out is O(connections) memcpy,
  no per-connection DB work on events. Realtime does NOT hit the pool on
  events; it does on revalidation.
- **Impact**: `ready` on every (re)connect invalidates messaging+message+
  notices — measured duplicate `notices` fetch on a full page load; each
  `changed` frame triggers 4-family invalidation — measured 5+ refetch
  rounds per job lifecycle. Under the finalized direction (general WS
  realtime to be removed later) all of this disappears with it.

## 8. Page-by-Page Request Map

Full page load (fresh document, all providers mount):

| Page | Requests |
|---|---|
| `/home` | auth/session, store, notices, financial-years, dashboard (dashboard 6.26 s; 9.93 s under login-burst contention) |
| `/messages?tab=history` | auth/session, store, notices, message/jobs, financial-years |
| `/parties` | + parties, **sales, purchases** (see §16/§24: the ledger loader fetches both full lists) |
| sale detail | session, store, FY, notices **×2 (duplicate — WS ready race)**, bank-accounts, payment-modes, sale, documents/sale (PDF), message/jobs (share strip) |

In-app navigation (cached shell queries reused — measured, one request
per surface): `/sales` → sales+payment-modes+bank-accounts (3);
`/purchases` → purchases (1); `/inventory` → inventory+purchase-eligibility
(2); `/payments` → payments (1); `/analytics` → analytics/overview+notices
(2); `/accounts` → accounts/transactions (1); `/messages` tabs → exactly
one family per tab (overview | templates+overview | settings |
payment-details | jobs). **No inactive-tab requests** (only the active
section mounts — measured while other tabs were visited). **No
idle/background requests** (10 s quiet window: zero). No polling.

Mutation/realtime-triggered: one `message_jobs` insert → 5+ rounds of
(jobs + notices) pairs in ~11 s (live capture). Template sync →
invalidates templates + overview (the mutation's onSuccess), then the
WS `changed` frames for the registry rows add more rounds.

Cancelled requests: browser document replacement aborts in-flight
fetches (the `apiFetch` signal is a timeout, NOT React-Query-cancellation
plumbed — queries cannot be cancelled by React Query; only page unload
aborts them).

## 9. Slow Endpoint Profiles

All server-side durations from access logs; client `time_total` in
parentheses. RT = sequential DB round trips at ~330 ms.

**GET /api/notices** — 2 970 ms (2.97 s); RT 9 (3 auth + 5 loader +
...); 5 sequential loader queries (sales, purchases, stock, proformas,
failed-jobs); loader SQL executes in 0.07–0.14 ms (EXPLAIN ANALYZE);
frontend call count 1 per page load + 1 per invalidation round (the
Header observer) — measured ×2 on full page loads, ×5+ per message-job
lifecycle.

**GET /api/message/overview** — 2 313–3 324 ms (2.31/3.32 s); RT 7:
messages_overview() RPC + integration telemetry + ensure-registry-rows
**write** + registry SELECT; first-hit +1.65 s (pool connection).

**GET /api/message/templates** — 1 651 ms (1.65 s); RT 5; includes the
same ensure-registry INSERT-ON-CONFLICT **write on every read**.

**GET /api/message/jobs?limit=50** — 1 322–1 652 ms; RT 4–5; single
keyset query; no deliveries attached (list contract).

**GET /api/parties** — 1 322–2 999 ms; RT 4 (+5 first-hit); single
unscoped SELECT.

**PUT /api/parties/{id}** — 2 966 ms (2.97 s); RT 9: 3 auth + BEGIN +
set_config + require_app_permission + UPDATE + SELECT + COMMIT.
Idempotent same-value rewrite measured (no rows changed semantically).

**GET /api/dashboard?fy=open** — 6 260 ms (6.26 s; 9.93 s under burst);
RT 18: 3 auth + fold 13 + outstanding 2. The fold is 13 sequential
unscoped queries (fold.go), then in-Go aggregation.

**GET /api/analytics/overview?fy=open** — 6 255 ms; same fold structure.

**POST /api/message/templates/sync** — 1 963 ms; RT 6; `NotConfigured`
(no external Meta call — provider doubles absent); ensure + registry
read + status reconciliation locally.

**POST /api/message/send/sale/{id}** — 1 560–2 625 ms; enqueue = 1–2
RT + 3 auth; conflict path (active equivalent) adds
`loadActiveEquivalent` (+possible poke). No document/PDF work in the
enqueue path (correct per mandate §18 — the expensive work belongs to
the worker, and in this environment it is performed by the external
claimer within seconds).

**POST /api/auth/login** — 731–1 046 ms; Argon2id-dominated (~0.7 s);
plus 2–3 RT.

**GET /api/auth/session** — 660 ms; RT 2. **GET /api/store** /
**financial-years** — 1 320–1 655 ms; RT 4–5.

## 10. Messaging Runtime Analysis

- UI/enqueue latency: §9 above (sub-3 s; the 202 + jobId contract is
  correct).
- Background execution: **not performed by this instance** (dispatcher
  disabled, truthful warning) — performed by the external claimer
  (Finding 4): job created 12:24:24 → submitted 12:24:35 (11 s), full
  lifecycle with real wamid; earlier job 12:21:58 → succeeded 12:22:25
  (27 s). Phase-level timings (composeStatePdfMs etc.) are instrumented
  in the executor but were NOT emitted by this instance — the executing
  worker's logs are not accessible. "Not instrumented / not established"
  for the external worker's phase breakdown.
- Webhook intake: a real `status: delivered` event arrived 12:37:46 and
  was processed (fail-closed HMAC path) within ~2 s.
- Template sync: local-only when Meta unconfigured (measured
  `notConfigured:true`, 1.96 s, no external call).

## 11. Context Cancellation / Error Handling

Reproduced: client abort at 2.0 s → server logs
`level=ERROR code=SERVER_INTERNAL_ERROR status=500 cause="context
canceled"` (requestId matched, durationMs=2002). Root cause: the DB-step
error wrapper maps any pgx error (including `context.Canceled` from the
request context dying on client disconnect) to `InternalError`. Normal
client disconnects should map to 499-equivalent semantics + INFO/WARN,
not ERROR/500. Also: React Query cannot cancel in-flight fetches (the
fetch signal is only a timeout), so query replacement does not abort
server work — combined with 3 s+ endpoints, abandoned work keeps
occupying pool connections until natural completion.

## 12. Frontend Caching and Persistence

- TanStack in-memory only: no localStorage/sessionStorage/IndexedDB of
  business data, no persisted query cache, no service worker. Complies
  with the finalized direction.
- staleTime: 5 min global; messaging family 15 s (deliberately "live");
  notices 30 s; templates/payment-details 30 s; FY/store/session 60 s.
- Invalidation breadth is the cost driver (§3/§7), not cache config.

## 13. Rendering / Bundle / Client CPU Issues

None material found at this data scale (≤ 12 devices / 9 sales); tables
render from cached arrays; the invoice viewer prewarms pdf.js on idle
(200 ms first-open saving, measured design intent); pdfjs-dist is a
dependency but loaded on demand; fonts self-hosted (4 Roboto weights).
No evidence of client-CPU-bound slowness; all observed latency is
network (§9). Not instrumented: profiling-level CPU sampling (not
warranted by the evidence).

## 14. SQL / Index / Query Plan Findings

- EXPLAIN ANALYZE (read-only, TEST): notices sales loader = **0.140 ms**
  (8 rows; nested loop + Memoize + parties_pkey index scan); count
  variant 0.071 ms. Indexes are adequate at this scale; no N+1 (the fold
  is 13 separate but set-based queries, not per-row loops).
- The problem category is F ("round-trip amplification"), not G
  ("slow SQL"): every query is milliseconds; the wire is 330 ms.
- One genuinely avoidable DB write on read paths:
  `ensureTemplateRegistryRows` (10-row INSERT..ON CONFLICT) runs on
  EVERY templates read AND inside overview (template counts) — +1 RT on
  both, plus write amplification on hot read paths.

## 15. Correctly Implemented Areas (preserve)

- Durable message-job semantics: partial-unique create-or-reuse, poke
  pull-forward, attempts budget, ambiguous-safety — the enqueue contract
  (202 + jobId, no success claim) is exactly right at the API layer.
- Session model: opaque tokens, digest-only storage, live per-request
  resolution, immediate disable/revocation — one JOIN, fail-closed.
- PostgreSQL second-line authorization (`app.user_id` +
  `require_app_permission`) in every mutation transaction.
- Transaction boundaries: explicit BEGIN/COMMIT with rollbacks; financial
  invariants DB-enforced (guards, partial uniques, triggers).
- Frontend: one QueryClient; central semantic invalidation; tab-scoped
  lazy mounting; no polling; no durable client cache; the WS `ready`
  resync concept (refetch heals missed events) is a sound pattern for
  as long as any realtime channel exists.
- Webhook: fail-closed HMAC over raw bytes; real `delivered` event
  processed correctly within ~2 s.
- Access logging with per-request `durationMs` + `requestId` + envelope
  propagation — sufficient to reconcile every latency this audit found.
- Realtime server design (dedicated LISTEN session, bounded queues,
  slow-client disconnect, revalidation) — well built for something the
  finalized direction will remove; the audit does not recommend keeping
  it, but nothing in it is defective.

## 16. Overengineering / Unnecessary Complexity

1. `ensureTemplateRegistryRows` on every read (write-on-read) — cost
   without value once rows exist (they are idempotent boot-time ensures
   too).
2. `messages_overview()` RPC (JSON scan) + separate telemetry read +
   separate registry read inside one overview call — 4 RT where the
   overview contract needs the same data (API-shape A/B candidate).
3. The parties ledger loader fetching full unscoped `/api/sales` +
   `/api/purchases` to compute dues client-side (both the list page and
   detail page) — the heaviest page-level amplification found (§8).
4. The fold's 13 unscoped queries per dashboard/analytics call —
   correct output, expensive shape at 330 ms/RT.
5. Touch UPDATE on every request — 1 RT for attribution with no
   security meaning (its own comment says so).
6. The general `/api/realtime` WebSocket itself — under the finalized
   direction it is slated for removal; today it is the amplification
   engine (§7). The manual-send SSE replacement is narrower and cheaper.

## 17. Root-Cause Matrix

| # | Issue | Evidence | Impact | Cause |
|---|---|---|---|---|
| 1 | All endpoints 1.3–6.3 s | §9 durations = N×330 ms; SELECT 1 = 291 ms | every page load | F (+B burst contention) |
| 2 | Storm: jobs/notices/overview/templates repeated within seconds | live capture 5+ rounds per job; notices ×2 on page load | perceived slowness, pool pressure | B (WS invalidation fan-out) + D |
| 3 | Login burst 9.9 s dashboard | 6 parallel fetches; +1.65 s fresh connections | first navigation | H (pool) × F |
| 4 | External claimer executes TEST queue with real credentials | real wamids; delivered webhook 12:37:46; admin-role sessions | compliance hazard; wrong runtime truth | environment/ops (out of repo scope; must be resolved operationally) |
| 5 | Client aborts logged ERROR 500 "context canceled" | reproduced 12:28:10 | misleading logs | K |
| 6 | API-shape costs (ledger unscoped lists; overview 4 reads; fold 13) | §16 | per-page latency | M/F |
| 7 | Dev outbox log rendering broken (`!BADKEY`) | dev.log sample | DX only | N (minor) |

## 18. Prioritized Remediation Sequence (no implementation)

1. **Reduce round trips per request** (user impact × frequency ×
   leverage, low risk): fold `hasPermission` into the session JOIN or
   combine Touch with Validate's connection; target 3 auth RT → 1.
   Measure: `/api/auth/session` 660 ms → ~330 ms; every gated GET −330 ms.
   Constraints: keep live per-request resolution (no caching of
   permissions across requests; mandate §27).
2. **Collapse overview/templates reads**: single query set (or SQL
   function) for overview (jobs RPC + telemetry + template counts) and
   drop ensure-on-read (boot-time only). Expected: overview 2.3 s →
   ~1.3 s; templates 1.65 s → ~1 s. Risk: low (pure read shape).
3. **Server-side dues for the parties ledger** (API-shape): one scoped
   endpoint (or reuse analytics outstanding) instead of two full lists
   per page. Expected: /parties drops 2 heavy requests (~3.9 s of work).
4. **Fold/dashboard**: combine the 13 fold queries into one SQL
   function (or few); even at 3–4 RT the dashboard goes 6.26 s → ~2 s.
   Risk: medium (must preserve exact outputs — the M12 parity harness
   guards this).
5. **Cancellation semantics**: map `context.Canceled` on client
   disconnect to a 499-class outcome at INFO/WARN, not ERROR 500; plumb
   React Query cancellation into fetch signals. Risk: low.
6. **Realtime removal** (already decided): remove the general WS +
   its invalidation fan-out; the manual-send SSE per §26 replaces the
   job-observation need. Removes Finding 2 entirely. Risk: medium
   (frontend messaging freshness becomes poll/refetch-on-mount only —
   acceptable per the finalized direction).
7. **Manual-send UX** (§26 finalized flow): 202 + jobId (already
   correct); remove the queue-time success toast; per-job SSE with
   terminal-state feedback. Risk: low.
8. **Pool sizing**: only after 1–4 (measure whether 8 is still
   contended); do not raise first (mandate §14).
9. **External claimer** (operational, outside the repo): identify and
   stop it, or formally designate it the TEST executor with documented
   credentials — the current state (admin-role, undocumented, real
   sends from TEST data) is unacceptable. Highest priority from a
   safety standpoint even though it is not a code change.

## 19. Expected Target Runtime Behavior

- Page loads: 1 request per visible surface, each ≤ ~1 s at this
  latency (1–3 RT), with first-load pool warm-up adding ~2 s once.
- Dashboard/analytics ≤ ~2 s (fold collapsed). Notices ≤ ~1.3 s.
- No repeated identical requests absent a user action; invalidation
  only on actual mutations the user performed.
- Cancellations logged as client disconnects; zero ERROR-level noise
  from normal navigation.
- Manual sends: enqueue ≤ 1 s; terminal-state feedback via the narrow
  per-job SSE; no success toast at queue time.
- (Exact numbers depend on the uncontrollable 290 ms wire; the
  architecture controls only RT counts.)

## 20. Open Questions / Unverified Areas

- The external claimer's identity, host, and credential provenance —
  established only by its DB sessions (admin role, `LISTEN
  message_job_ready` since 11:32) and its effects (real wamids, real
  webhook). Its executor phase timings are not accessible from here.
- Whether the seeded parties' phone numbers route to real devices (the
  wamids prove Meta accepted and delivered them; intent cannot be
  determined from here).
- Server-side timing phase breakdown below request granularity
  (authMs/dbMs split) — not instrumented; inferred from RT arithmetic
  (all durations reconcile as N×330 ms, which is strong but indirect).
- Production behavior: out of scope by mandate; nothing here was
  measured there.
