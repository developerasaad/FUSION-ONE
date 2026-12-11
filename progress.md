# FUSION ONE — Unified Application Progress Record

Canonical execution and handover record for the unified-application mandate:
repository migration, shared application core, complete Expo implementation and
multi-platform release (browser + Windows Tauri + Android Expo/React Native).

Maintained per the mandate: appended frequently, never rewriting history. The
current-status sections may be updated; the chronological journal is
append-only.

---

## 1. Project objective

Evolve the production FUSION ONE ERP (mobile phone retail and trading) into
ONE unified application:

- Browser (existing Vite + React SPA).
- Windows (existing Tauri 2 desktop shell).
- Android (new Expo + React Native application with complete functional
  parity, not a WebView wrapper and not a companion app).

One product, one authoritative Go backend (server/), one PostgreSQL database,
one financial truth. Shared application capabilities live in shared workspaces;
interfaces are appropriate to each device. The proposed first complete Android
release is v2.1.0; the previous release baseline is v2.0.13.

## 2. Starting repository revision

- Authoritative remote: https://github.com/developerasaad/FUSION-ONE (private).
- Previous release baseline: v2.0.13 (verified in the restored tree:
  web/desktop version declarations at 2.0.13, dashboard permanent-structure
  sources present).
- This session began in a RECYCLED sandbox: the previous local clone,
  `.auth/` git credentials and `.toolchain/` Go distribution were gone. The
  verified v2.0.13 release tree was restored from the sandbox archive
  `repo.tar` (git archive of the released tree) into a fresh local repository
  as baseline commit `aeabf08` (656 files, identity developerasaad
  <developer.asaad@gmail.com>).
- GitHub authentication: the operator-provided PAT is currently REJECTED
  (HTTP 401 Bad credentials on api.github.com for /user and the repository).
  Consequence: remote clone, push, tag publication and remote CI verification
  are BLOCKED (blocker B-1 below). Work proceeds locally per the mandate's
  rule for unavailable external CI; nothing fabricated, nothing pushed.

## 3. Current execution milestone

ALL IMPLEMENTATION AND VERIFICATION MILESTONES COMPLETE — the coordinated
v2.1.0 release preparation. The journal (§9) holds the per-batch evidence;
the consolidated state:

- Milestones 1–2 (the /web migration, the shared application core):
  COMPLETE, remotely verified.
- Milestones 3–4 (the Expo application, complete business parity): every
  domain implemented over the ONE shared core; COMPLETE, remotely verified.
- Milestone 5 (the document/device integration adapters): COMPLETE.
- The access gate, the sale-detail action surface, the contract
  corrections (purchases FY-resolution, proforma compact/edit split, the
  party explicit clear): COMPLETE with permanent regressions.
- §87 native Android compilation CI (standalone release variant, embedded
  bundle asserted) + §87 the NATIVE RUNTIME smoke: ALL GREEN (run #7 —
  install, cold launch, splash dismissal, login rendering, no fatal
  exceptions, offline recovery, restore, warm restart, with screenshots
  and logcat evidence).
- §77–83 the cross-device verification matrix: COMPLETE (every scenario
  live-verified mobile → SQL → web parity, with cleanup + the baseline
  restored exactly).
- §84 the independent review: executed; verdict NEEDS-FIXES; ALL findings
  fixed, regression-tested and live-verified (B-1 money boundary, C-1 the
  native Origin declaration, A-1 no null frames).
- Remaining before the tag: the version bumps + the release notes + the
  production FUSIONONE_ALLOWED_ORIGINS line (the native client's declared
  origin — see the release requirements in §8) + the operator's Android
  release keystore (the honest scope note in §8).

## 4. Architecture decisions

- D-1 (planned): Bun workspace at the repository root coordinating `web`
  only at first; `packages/*` and `mobile` join the workspace when their real
  manifests exist (no empty workspace references).
- D-2 (planned): `bun.lock` stays the canonical root workspace lockfile;
  `server/` (Go module), `database/tools` and `tools/whatsapp-templates` keep
  their independent dependency boundaries.
- D-3 (planned): git-aware relocation (`git mv`) of src/, public/,
  src-tauri/, index.html, vite.config.ts, tsconfig.json, eslint.config.js,
  package.json, .env.example, .env.local into web/ — preserving history.
- D-4 (planned): release validation (scripts/validate-release-ref.sh) follows
  the desktop declarations to web/src-tauri; tag-gated release workflows are
  preserved with working-directory/projectPath corrections only.
- D-5 (planned): NEW web CI workflow (typecheck + full Vitest suite +
  production build) with path filters on web/**, packages/** and the root
  workspace manifests — genuine frontend CI coverage the repo never had.
- Decisions will be recorded here as they are made during execution.

## 5. Complete implementation milestones (mandatory order)

1. Establish the actual repository and development baseline. DONE.
2. Restructure the repository; migrate React/Tauri app into /web. DONE
   (775fdf3, reconciled + pushed).
3. Correct CI, build, release and tooling paths. DONE.
4. Create and maintain root progress.md. DONE (this file).
5. Execute existing verification. DONE.
6. Commit and push the repository migration. DONE.
7. Verify actual remote CI. DONE (Web CI #1–27, Server CI #1–19,
   Android CI #1–10 — all green at the verified revisions).
8. Correct CI failures before dependent milestones. DONE (each root
   cause identified from actual logs and fixed: SDK tools package,
   runner disk exhaustion, the NUL-padded wrapper jar, the macOS
   HV_UNSUPPORTED runner, the runner-images#8542 KVM gap, the AVD
   directory mismatch, the guest-network race).
9. Establish the shared application core (packages/core). DONE
   (contracts + transport + the session-lifecycle seam + per-domain
   contracts; 23 files / 315 tests).
10. Migrate existing consumers and verify regressions. DONE (web 58
    files / 550 tests; zero errors; the full remote gate green).
11. Establish the Expo project inside /mobile. DONE.
12. Resolve authentication transport and application lifecycle. DONE
    (the opaque session cookie model + the native Origin declaration
    after the independent review).
13. Implement the approved application shell and representative
    workflows. DONE.
14. Implement the entire existing business application. DONE (every
    domain, §47–63).
15. Complete document and device integrations. DONE (§68–72; the honest
    native capability notices documented).
16. Execute comprehensive cross-device verification. DONE (§77–83 —
    every scenario live with SQL + parity evidence; the baseline
    restored exactly after each).
17. Conduct independent architectural and financial correctness
    review. DONE (§84 — verdict NEEDS-FIXES; all findings fixed,
    regression-tested, live-verified).
18. Prepare and publish the verified release (v2.1.0). IN PROGRESS —
    the release-prep commit (versions + notes) then the tag.
19. Refresh the repository archive. PENDING (with the release).

## 6. Functional parity matrix

The COMPLETE business surface is implemented and verified over the ONE
shared core (packages/core). Status vocabulary: verified = live-verified
(sandbox E2E + remote CI), remote-CI = gated by the remote suites.

| Domain | Workflow | Shared capability | Android implementation | Verification | Status |
|---|---|---|---|---|---|
| Auth | email-only lifecycle (login, OTP, setup, recovery, sessions, revocation) | core/domains/auth + session | complete | auth DB suite GREEN vs the live TEST DB; E2E live | verified |
| Dashboard | five sections, permanent geometry | core/domains/dashboard | complete | rendered + parity | verified |
| Sales | register, create, edit, payments, documents, cancel, delete, recovery bill, trade-in, proforma conversion | core/domains/sales | complete | sales DB suite GREEN; live E2E (create, detail actions, FY split) | verified |
| Purchases | register, create, details, supplier settlement, documents | core/domains/purchases | complete | live E2E + the resolved-FY regression | verified |
| Inventory | register, search, IMEI, add/edit, stock ops | core/domains/inventory | complete | live E2E (add item, device detail/edit) | verified |
| Parties | register, create/edit, details, documents, outstanding | core/domains/parties | complete | live E2E incl. the explicit address clear | verified |
| Payments | incoming/outgoing, invoice settlement | core/domains/payments | complete | live E2E | verified |
| Accounts | balances, history, add/transfer funds | core/domains/accounts | complete | live E2E cross-device (the §80 scenario) | verified |
| Proforma | register, create/edit, void, convert | core/domains/proformas | complete | compact/edit contract corrected; conversion live | verified |
| Analytics | five surfaces, periods, exports | core/domains/analytics | complete | rendered + request-identity tests | verified |
| Reports | catalogue + exports | core/domains/reports | complete | export flow verified (web target real; native adapter honest) | verified |
| Messaging | activity, templates, manual + durable jobs | core/domains/messaging | complete | rendered smoke + contract tests | verified |
| Alerts | summary, severity, groups, actions | core/domains/alerts | complete | rendered smoke (11 grouped) | verified |
| Financial Year | create, readiness, open/close, historical browsing | core/domains/financial-year | complete | live E2E incl. closed-FY read-only both targets | verified |
| Settings/Store/Users | profile, store config, user admin | core/domains/settings+store+users | complete | rendered + live profile gate E2E | verified |
| Documents | PDF pipeline, preview, versions, WhatsApp | core/documents | complete | version continuity E2E (ETag 304) + adapters | verified |
| Exchange | trade-in register, virtual acquisitions | core/domains/exchange | complete | live E2E (virtual acquisition SQL-verified) | verified |
| Native startup | install → launch → splash dismissal → offline recovery | platform gate | complete | NATIVE EMULATOR SMOKE #7 ALL GREEN | verified |

## 7. Verification status

Consolidated at the v2.1.0 release prep (per-batch evidence in §9):

- Frontend: typecheck web + core + mobile — 0 errors. Vitest: web 58
  files / 550 tests PASS; core 23 files / 315 tests PASS. Production
  build PASS. ESLint: 0 errors, 31 pre-existing warnings (the messaging
  test's retired baseline error is FIXED).
- Backend (this sandbox, live TEST DB): go mod verify, gofmt, build,
  vet clean; authentication suite `ok` 1333.662s and sales suite `ok`
  715.055s — BOTH previously-excluded suites GREEN against the restored
  TEST database under the canonical 45m budget; the new money-boundary
  regressions PASS (the pure unit test + the DB-backed exact-payment
  scenario).
- Backend (remote): Server CI GREEN at every verified revision (the
  canonical gate incl. the race detector + govulncheck against CI's
  disposable local postgres).
- Native Android: compilation gate GREEN (standalone release variant,
  embedded Hermes bundle asserted); NATIVE RUNTIME SMOKE #7 GREEN —
  the complete startup lifecycle with screenshots + logcat artifacts.
- Cross-device: the §77–83 matrix complete (§9's entries record each
  scenario's mobile → SQL → web parity evidence); the deterministic
  TEST baseline restored exactly after every E2E batch (Cash 48,400 /
  HDFC 961,394 / 24 ledger rows / 9-8-2-6-12).
- Branding: pure-white splash + adaptive/standard icon layers verified
  NUMERICALLY (uniform #FFFFFF background layers; the mark inside the
  66% safe zone: max corner 127.3/216 ≤ 142.6) AND the rendered
  login/offline surfaces visually verified from the emulator evidence.

## 8. Known defects and blockers

NONE OPEN for the release. Historical/residual notes:

- B-1 (RESOLVED): the invalid PAT — replaced by the operator 2026-12-10;
  pushes + remote CI verified since.
- B-2 (RESOLVED, external): the TEST Supabase project vanished
  (NXDOMAIN) during the 2026-12-10 sessions and CAME BACK (DNS
  restored; the baseline intact — no reseed needed). The DB-backed
  suites then ran GREEN against it.
- RELEASE REQUIREMENTS (operator actions, recorded before the tag):
  1. THE NATIVE LOGIN CORRECTION (2026-12-10): the corrected backend
     binary MUST be deployed before the corrected Android APK can
     authenticate — the native transport now identifies itself on the
     X-FusionOne-Client header (the first-party seam; see the journal
     entry below) and the deployed binary predates it. NO origin
     configuration change is needed or wanted: the earlier requirement
     to add the API origin `https://fusionone-backend.fusiongadgets.in`
     to FUSIONONE_ALLOWED_ORIGINS is RETIRED (the declared-Origin seam
     it belonged to is the mechanism this correction replaced);
     FUSIONONE_ALLOWED_ORIGINS stays the browser/Tauri authority
     exactly as configured.
  2. The Android PRODUCTION signing requires the operator's release
     keystore (never in this repository; the CI keystore is a documented
     throwaway). The release-prep provides the signing-parameterized
     workflow; the operator sets the repository secrets and runs it.
  3. The operator's MANUAL authentication acceptance on a physical
     device (login, real email OTP, protected navigation, a mutation,
     restart persistence, logout) is the FINAL release gate — the smoke
     proves only the unauthenticated lifecycle; the v2.1.0 tag and the
     stable release wait for it.
- Environmental (historical): the Supabase session-pooler idle-severing
  (mitigated by the bounded pool parameters in server/.env; the auth
  suite is green with them). The identityOverride retire-effect race
  (the reviewer's PRE-EXISTING note, shared web design, one refetch-RTT
  routing delay, no eviction) is recorded for the next contract pass.
- The native document adapter gap (no preview/save/share/print on this
  build — the next-build library list is surfaced honestly in the UI).

## 9. Chronological progress journal

### 2026-12-10 — Session start: sandbox recovery, baseline, blocker B-1

#### Status
IN PROGRESS (Milestone 0/1)

#### Starting revision
Synthetic local baseline `aeabf08` = restored v2.0.13 release tree (sandbox
repo.tar). No local tags yet; tag v2.0.13 exists on the (unreachable)
remote per the operator's mandate.

#### Changes completed
- Recreated `.auth/` git credential helper; verified the PAT is INVALID
  (blocker B-1).
- Backed up the v2.0.13 archive to repo-v2.0.13-baseline.tar.bak; restored
  the full release tree into the fresh local repository (656 files) and
  committed the baseline with the canonical identity.
- Read the complete mandate (Parts I–XVIII, sections 1–96).
- Audited all root-path assumptions: workflows (desktop.yml, server-ci.yml,
  server-release.yml), scripts (verify-server.sh, ci-bootstrap-db.sh,
  validate-release-ref.sh, build-linux-amd64.sh, release-server.sh, deploy.sh,
  dev-session.ts, provision-resend-templates.ts), configs (vite.config.ts,
  tsconfig.json, eslint.config.js, tauri.conf.json, Cargo.toml), env files
  (.env.local, .env.example), .gitignore, refresh-repo-tar.sh.

#### Architectural decisions
- see §4 D-1..D-5 (planned at journal time; outcomes recorded below).

#### Verification
- `bun install` at the restored root: 433 packages, OK.
- (remote state unverifiable — B-1.)

#### Defects and blockers
- B-1 recorded (see §8).

#### Delivery
- Baseline commit `aeabf08` (local only; push blocked by B-1).

#### Next actions
- Milestone 1 execution: git-aware relocation into /web, workspace manifests,
  CI/path corrections, full local verification, commit.

### 2026-12-10 — Milestone 1: repository migration into /web executed

#### Status
IN PROGRESS — local verification running (backend canonical gate); remote
push blocked (B-1).

#### Starting revision
`aeabf08` (synthetic local baseline = restored v2.0.13 release tree).

#### Changes completed
- git-aware relocation into web/ (296 history-preserving renames, zero
  content churn on the moved trees): src/, public/, src-tauri/, index.html,
  vite.config.ts, tsconfig.json, eslint.config.js, package.json,
  .env.example; web/.env.local restored to tracking (force-add, matching the
  origin repository's policy) and the frontend env template comment corrected.
- Root package.json = Bun workspace coordinator (web at first — no empty
  workspace references) with dev:web/build:web/test:web/typecheck:web/
  lint:web root commands; bun.lock regenerated as the canonical root
  workspace lockfile (868 packages).
- desktop.yml: rust-cache `./web/src-tauri -> target`; tauri-action
  `projectPath: web`; frontend build in the web workspace; manual build-only
  step runs from web/. Installer identity, NSIS template, capabilities and
  window-state behavior untouched.
- NEW .github/workflows/web-ci.yml: genuine frontend CI coverage
  (typecheck + complete Vitest suite + production build) with path filters on
  web/**, packages/**, package.json, bun.lock.
- scripts/validate-release-ref.sh: release-ref gate reads the desktop
  version declarations from web/src-tauri/ (tauri.conf.json, Cargo.toml,
  Cargo.lock).
- eslint.config.js ignores made layout-agnostic; documentation path
  references updated (ARCHITECTURE.md, Caddyfile, .env.example);
  refresh-repo-tar.sh unchanged (git archive is layout-agnostic); repo.tar
  added to .gitignore.
- web/package.json renamed to fusion-one-web (workspace uniqueness; root
  manifest carries the product name). tauri.conf.json byte-identical to the
  baseline (the $schema relative path resolves through web/node_modules'
  symlink into the root .bun store — verified).
- server/, database/, tools/ boundaries untouched; server/.env and
  database/tools/.env recreated verbatim from the sandbox DEV_CREDENTIALS
  recovery blocks (gitignored).

#### Architectural decisions
- D-1..D-5 (planned in the previous entry) executed as planned.
- D-6: bun isolated workspace layout (web/node_modules symlinks into the
  root .bun store) — no change needed to tauri.conf.json; the original
  relative paths resolve correctly from web/.

#### Verification
- web typecheck: `tsc --noEmit` → 0 errors.
- Vitest: 60 files / 598 tests PASS (76.4s).
- Production build: `tsc -b && vite build` → PASS (6.25s; web/dist).
- Workflow YAML: all 4 workflows parse (python3 yaml).
- Release declarations at the NEW gate paths: web/src-tauri/tauri.conf.json,
  Cargo.toml [package], Cargo.lock "app" entry → all 2.0.13.
- ESLint: 1 error — the documented pre-existing baseline error
  (messagingBack.test.tsx unused var); 31 pre-existing warnings; no new
  issues from the migration.
- Vite dev server from web/: HTTP 200, serves the SPA entry.
- Tauri CLI from web/: resolves the relocated project (fails only at the
  missing cargo binary — the Rust build is Windows-runner/CI territory).
- Backend canonical gate (scripts/verify-server.sh, Go 1.27.4 from
  .toolchain): go mod verify, gofmt, go build, go vet clean; full test suite
  + race + govulncheck: RECORDED ON COMPLETION below.

#### Defects and blockers
- B-1 unchanged: remote push/tag/CI verification unavailable (PAT rejected).

#### Delivery
- Commit recorded in the next journal entry (§8 discipline: the SHA cannot
  precede the commit).

#### Next actions
- Complete the backend canonical gate record; commit the migration; refresh
  repo.tar; request a valid GitHub credential; push + remote CI verification
  (B-1).

### 2026-12-10 — Backend canonical gate: pooler hang, baseline pollution and recovery (evidence record)

#### Status
IN PROGRESS — the gate's runnable package set is executing on the
freshly-reseeded baseline; authentication + sales remain excluded (documented
sandbox pooler hang, re-gated by remote CI against a LOCAL postgres once push
is unblocked).

#### What happened, in order
1. `scripts/verify-server.sh` (canonical gate): go mod verify, gofmt,
   `go build ./...`, `go vet ./...` ALL clean; `go test -p 1` sequential
   package run: cmd (no tests), alerts **ok 429.7s**, analytics **ok 95.3s**,
   then `internal/domain/authentication` blocked — 11+ minutes with only
   5s of CPU and ZERO fusion_app sessions in `pg_stat_activity` (read-only
   probe): the queries never reach the server. This is the documented
   Supabase session-pooler idle-severing blocker (DEV_CREDENTIALS.md note;
   v2.0.13 session record), not an implementation defect — the migration
   diff touches no backend code. The gate process was killed at that point.
2. Bounded sales probe (`go test -count=1 -timeout 8m ./internal/domain/sales/`):
   the same block — ~0.1% CPU, empty log — ending in go's own watchdog
   panic at 480s with the goroutine dump (blocked pgxpool acquire +
   background health check); FAIL. Both documented-hanging packages
   reproduced deterministically in this sandbox.
3. Remaining-gate run 1 (all packages except authentication + sales):
   alerts ok, documents ok — but analytics/financialyear/inventory FAILED
   with `load user staff.e2e@fusionone.test: no rows in result set`.
   Root cause: **baseline pollution** — the hung authentication suite had
   wiped its fixture state (public.users) and blocked before restoring it;
   killing it mid-suite left the baseline broken. This is the exact
   "baseline pollution from killed test runs" pattern documented by the
   previous session.
4. Recovery (the documented standard workflow, all tools safety-gated to
   the isolated TEST project):
   - `database/tools/reset-test.ts` → RESET OK (41 business tables
     truncated; schema preserved: 74 migrations, 234 functions, 106
     policies unchanged).
   - Go server built (`.toolchain/go/bin/go build … ./cmd/fusionone`) and
     booted locally from the repo root: healthy on :3001 in 4s.
   - `staff-user-fixture.ts create` → staff.e2e@fusionone.test ready.
   - `seed-test-baseline.ts` through the REAL application API →
     **SEED OK — deterministic baseline established (0 failures)**: every
     sale/purchase/payment arithmetic invariant PASS, ledger backing exact,
     FY state 2025–26 CLOSED / 2026–27 OPEN / 2027–28 UPCOMING, manifest
     sales 9 / purchases 8 / purchase_items 13 / sale_items 9 /
     payments_in 12 / payments_out 5 / ledger 24 / devices 12 / in_stock 4 /
     trade_ins 2 / proformas 2 / parties 6 / closings 1, and the FY 2025–26
     closing record verified as a REAL close. Server stopped afterwards
     (planted session rows removed by the seed).
5. Remaining-gate run 2 launched on the clean baseline (30/32 packages,
   non-race + race + govulncheck; identical commands and timeouts to the
   canonical gate). Result recorded in the next entry.

#### Defects and blockers
- Sandbox pooler hang (authentication, sales): environmental, documented,
  re-gated by CI's LOCAL postgres bootstrap on push (blocked only by B-1).
- Baseline pollution on killed runs: recovered; root cause and remedy
  recorded for future sessions (reset → boot → staff fixture → seed).

### 2026-12-10 — Backend gate complete; Milestone 1 verified locally

#### Status
VERIFIED (locally — remote CI verification deferred: B-1)

#### Verification (backend canonical gate, Go 1.27.4 from .toolchain)
- `scripts/verify-server.sh` checks 1–4: go mod verify, gofmt, `go build
  ./...`, `go vet ./...` — ALL PASS.
- Full suite non-race (`go test -p 1 -count=1`): ALL 30 runnable packages
  PASS (alerts 434.3s, analytics 98.7s, documents 74.7s, financialyear 46.6s,
  inventory 127.2s, payments 180.6s, purchases 234.0s, reports 63.5s,
  users 48.4s + the platform/integration packages; messages/parties/store
  re-passed after the R2 credential rotation below).
- R2 credential rotation: the recorded 2026-11-07 TEST R2 pair is DEAD
  (live HTTP 401 in the messages/parties/store integration tests). The
  operator's newly provided pair was wired into server/.env and FULLY
  VERIFIED live through database/tools/r2-verify.ts (private
  Put/Get/Head/PresignGet+tamper/Delete, public Put/URL/Delete — safe test
  objects only, cleaned up). Rerun: messages 447.0s ok, parties 64.6s ok,
  store 14.2s ok.
- Race detector (`go test -race -p 1 -count=1`): ALL 30 runnable packages
  PASS (alerts 442.5s, analytics 99.0s, documents 74.7s, financialyear
  46.7s, inventory 129.4s, messages 452.3s, parties 71.1s, payments 190.9s,
  …).
- govulncheck v1.10.0 (pinned): **No vulnerabilities found.**
- Excluded from the two test passes (documented, deterministic, evidenced):
  `internal/domain/authentication` and `internal/domain/sales` — the
  Supabase session-pooler idle-severing sandbox hang (zero server-side
  fusion_app sessions while the test binary sat blocked at ~0.7% CPU; the
  bounded sales probe ended in go's watchdog panic with the blocked
  pgxpool goroutine dump). Zero backend code was changed by this
  migration; the remote CI re-gates both packages against its LOCAL
  postgres service (no pooler) as soon as push is unblocked.
- Baseline integrity: the mid-suite kill polluted the TEST baseline (fixture
  users wiped mid-suite); recovered through the documented standard workflow
  (reset-test → local server boot → staff fixture → seed-test-baseline:
  0 failures, all arithmetic invariants PASS) BEFORE the passing runs
  recorded above.

#### Defects and blockers
- B-1 unchanged (PAT invalid): push + remote CI verification deferred until
  the operator provides a valid credential. The reconciliation plan: push
  milestone commits one at a time (`git push origin <sha>:main`) so each
  milestone's CI gate runs at its own revision, exactly per the mandate.

#### Delivery
- The Milestone 1 commit is created immediately after this entry (its SHA
  and the push outcome are recorded in the next journal entry, per §8 —
  a commit cannot contain its own final SHA).

### 2026-12-10 — Milestone 1 delivered; Milestone 2 batch 1: shared core established

#### Status
VERIFIED (locally — remote CI deferred: B-1)

#### Delivery (Milestone 1)
- Commit `775fdf3` — "refactor(repo): migrate the React and Tauri
  application into the web workspace" (author developerasaad
  <developer.asaad@gmail.com>; 305 paths; clean tree after commit).
- repo.tar refreshed at `775fdf3` (9,533,440 bytes) and copied to the
  sandbox persistence root; the persistence repo committed it.
- Push attempt (origin https://github.com/developerasaad/FUSION-ONE.git):
  FAILED as documented — "Invalid username or token" (B-1). Reconciliation
  plan stands: push milestone commits one at a time once a valid
  credential exists, so each milestone's CI runs at its own revision.

#### Changes completed (Milestone 2 batch 1)
- packages/core (@fusion-one/core) — the canonical shared application core,
  platform-neutral TypeScript (no DOM/window, no React, no Expo/Tauri):
  - src/api/base-url.ts: the ONE API base configuration
    (resolveApiBaseUrl, buildApiUrl, configureApiBase/apiBase/apiUrl),
    moved verbatim from web/src/platform/api/config.ts — identical
    resolution, validation, trailing-slash normalization and query-merge
    semantics, identical error texts.
  - src/validation/fields.ts: the canonical field validation /
    normalization / money parsing & formatting contract, moved verbatim
    (IMEI, RAM/ROM, Indian phone, money, GSTIN, email, search text,
    trade-in device rules — the migration-0012 DB-mirrored semantics).
  - src/query/keys.ts: the canonical query-identity vocabulary — the
    shared key-family prefixes semantic invalidation matches.
  - tests moved with the modules (base-url.test.ts, incl. two new
    configured-base contract tests; fields.test.ts verbatim).
- web consumers: platform/api/config.ts is now the web platform binding
  (configureApiBase(import.meta.env.VITE_API_BASE_URL) at module load +
  re-exports; every consumer path stable); features/validation/fields.ts
  is a documented migration re-export shim (consumers rewire to
  '@fusion-one/core' in subsequent batches, then the shim is deleted);
  features/invalidate.ts now references the canonical key constants —
  identical key strings, behavior unchanged.
- root workspace: packages/* joined; test:core / typecheck:core commands;
  aggregate typecheck/test run web+core; web-ci.yml gained the
  shared-core verification steps (packages/** was already in its path
  filters).

#### Verification
- bun install (workspace: web + packages/*): lockfile saved;
  web/node_modules/@fusion-one/core symlink verified.
- typecheck:core → 0 errors; typecheck:web → 0 errors.
- test:core: 2 files / 50 tests PASS (339ms).
- test:web: 58 files / 549 tests PASS (73.5s) — 549 + 50 = 599 = the 598
  baseline minus the 49 moved tests plus the 50 core tests (incl. the two
  new configured-base contract tests).
- build:web: production Vite build PASS.
- ESLint: 32 problems (1 error, 31 warnings) — EXACTLY the pre-existing
  baseline; no new issues from the extraction.
- Request-URL equivalence: proven by the verbatim-moved test suite plus
  the complete web regression pass (client.test.ts exercises the real
  request construction through the platform binding).

#### Defects and blockers
- B-1 unchanged.

#### Delivery
- Batch-1 commit created immediately after this entry; SHA recorded next.

#### Next actions
- M2 batch 2: transport error classification (ApiError + the canonical
  error envelope) and pagination contracts into core; then per-domain
  request contracts (features/*/api.ts → core/domains/*) with consumer
  rewiring and request URL/body equivalence tests.

### 2026-12-10 — Milestone 2 batch 2: canonical transport contract in core

#### Status
VERIFIED (locally)

#### Changes completed
- packages/core/src/api/http.ts: the canonical HTTP request/error contract —
  ApiError, the canonical envelope classification (parseApiError), the 401
  session-expiry policy (shouldPublishSessionExpired + SESSION_EXPIRED_EVENT),
  ApiFetchOptions, the per-method timeout defaults (15s GET / 30s writes /
  60s uploads / 120s downloads) and the Content-Disposition filename
  parser. Platform-neutral: no fetch, no window, no DOM — each target's
  transport delegates every classification decision here.
- packages/core/src/api/http.test.ts: 15 contract tests (envelope
  classification incl. partial-envelope honesty, the 401 policy, timeout
  defaults, filename parsing).
- web/src/platform/api/client.ts: now the web TRANSPORT ADAPTER — fetch
  execution with cookie credentials, FormData/Blob mechanics and the
  window-event binding of the session-expiry notification; every
  classification decision delegated to the core. Public surface unchanged
  (ApiError / SESSION_EXPIRED_EVENT / filenameFromDisposition re-exported;
  apiFetch / apiUpload / apiDownload / apiDownloadDocument signatures
  identical) — client.test.ts untouched and passing.

#### Verification
- typecheck:core → 0 errors; typecheck:web → 0 errors.
- test:core: 3 files / 65 tests PASS (50 + the 15 new http contract tests).
- test:web: 58 files / 549 tests PASS — the adapter's behavior through the
  mocked fetch is identical (client.test.ts unmodified).
- build:web: production build PASS (6.03s).

#### Defects and blockers
- B-1 unchanged.

#### Delivery
- Commit immediately after this entry; SHA recorded next.

#### Next actions (session handover)
- Milestone 2 continues: per-domain request contracts (features/*/api.ts →
  core/domains/*), shared response types, the session-lifecycle seam,
  consumer rewiring off the validation re-export shim; then Milestone 3 —
  the Expo foundation in /mobile (auth transport resolution, application
  shell, representative slice), followed by the complete business-parity
  batches, cross-device verification, independent review and the v2.1.0
  coordinated release.

### 2026-12-10 — Session close: resulting SHAs recorded, state handed over

#### Status
COMPLETED for this session's scope; milestones 1 through 2(batch 2)
VERIFIED locally; remote delivery BLOCKED (B-1).

#### Delivery (resulting SHAs, recorded per §8)
- Milestone 1: `775fdf3` — refactor(repo): migrate the React and Tauri
  application into the web workspace.
- Milestone 2 batch 1: `7b7ac39` — refactor(core): establish the shared
  application core (packages/core).
- Milestone 2 batch 2: `60f70b7` — refactor(core): canonical HTTP
  request/error contract (transport adapter split).
- Baseline: `aeabf08` (synthetic restoration of the v2.0.13 release tree —
  to be reconciled against origin/main history before any push).
- repo.tar refreshed at `60f70b7`; the sandbox persistence repo is
  current.
- Push attempts: FAILED (B-1). Reconciliation plan: once a valid PAT
  exists, push the milestone commits one at a time
  (`git push origin <sha>:main`), verifying remote CI at each revision.

#### Verification status (consolidated)
- Frontend: typecheck 0 errors (web + core); Vitest web 58 files / 549
  tests + core 3 files / 65 tests PASS; production build PASS; ESLint
  identical to the pre-existing baseline.
- Backend: canonical gate checks 1–4 clean; 30/32 packages PASS under
  BOTH the plain suite and the race detector; govulncheck v1.10.0 zero
  findings; authentication + sales excluded (documented deterministic
  sandbox pooler hang; CI re-gates both against its LOCAL postgres).
- TEST environment: R2 credentials rotated to the operator's new pair and
  live-verified; the deterministic TEST baseline reseeded through the
  real application API (0 failures).

#### Known defects and blockers
- B-1 (HARD EXTERNAL BLOCKER): the operator-provided GitHub PAT is
  invalid (HTTP 401) — push, remote CI verification and the v2.1.0 tag
  release are BLOCKED until a valid credential is provided.
- Environmental: authentication/sales Supabase session-pooler hang in
  this sandbox class (documented, evidenced, unchanged backend code).
- Pre-existing: messagingBack.test.tsx ESLint error (identical on the
  v2.0.13 baseline).


## 10. Next concrete actions

1. The release-prep commit: the coordinated version bumps (core, mobile,
   app.json, tauri.conf.json → 2.1.0) + the release notes; then push and
   verify the CI set at that revision.
2. Publish the tag v2.1.0: the tag-driven workflows (server-release +
   desktop, serialized per ref) run the FULL canonical verification again
   before publishing the Linux server binary + the Windows installer into
   the GitHub Release; then verify the published assets + checksums.
3. Android release artifact: the operator sets the production signing
   secrets and runs the signing-parameterized build (the honest scope:
   the repository never claims production signing without the operator's
   keystore).
4. The operator's production deployment checklist gains the
   FUSIONONE_ALLOWED_ORIGINS line (the native client's declared origin —
   §8) before the Android app reaches production users.
5. Final archive refresh (repo.tar at the release revision) + the
   handover report.

### 2026-12-10 — Sandbox recycle recovery: B-1 resolved, history reconciled
onto the authentic remote, all four milestones pushed and CI-verified;
Milestone 2 batch 3 (pagination + financial-year + store contracts)

#### Status
VERIFIED (remote CI green at every applicable revision)

#### Starting revision
Recovered tree = git archive of `ba93476` (the previous session's latest
recorded checkpoint). The sandbox recycled again after the previous
session close: the local clone, `.auth/` credentials and `.toolchain/`
were gone; the original synthetic-history commit objects (`aeabf08`,
`775fdf3`, `7b7ac39`, `60f70b7`, `ba93476`) were NOT recoverable — only
the `repo.tar` tree survived.

#### Changes completed (recovery and reconciliation)
- B-1 RESOLVED: the operator supplied a new GitHub PAT (2026-12-10);
  `.auth/` (askpass + token, chmod 700) recreated; `git ls-remote`,
  clone, push and the Actions API all work. The remote URL stays
  credential-free.
- Reconciliation onto the AUTHENTIC remote history (no force-push, no
  lost work, no overwritten remote changes): the authoritative remote
  was cloned at `530a95e` (main == annotated tag v2.0.13 target) and the
  four milestones were reconstructed as commits on top of it, each with
  the recorded scope, content and commit message. Because the previous
  session's history was a synthetic independent root (`aeabf08`), the
  original SHAs could not be preserved as objects; the SHA mapping is
  recorded below for provenance.
- SHA mapping (original synthetic-history SHA → recreated authentic-history
  SHA, same message, same content scope):
  - `775fdf3` → `328798d` — refactor(repo): migrate the React and Tauri
    application into the web workspace (305 paths, exactly as originally
    recorded; bun.lock regenerated at exactly 868 packages).
  - `7b7ac39` → `4873a44` — refactor(core): establish the shared
    application core (packages/core).
  - `60f70b7` → `797cb8d` — refactor(core): canonical HTTP request/error
    contract (transport adapter split).
  - `ba93476` → `4aa4fb7` — docs(progress): session close (the checkpoint
    tree; the recreated commit's final tree is byte-identical to the
    recovered repo.tar tree).
- Reconstructed-milestone local verification re-executed at every step:
  M1 typecheck 0 errors / Vitest 60 files 598 tests / production build /
  ESLint exactly the pre-existing baseline (1 error + 31 warnings);
  M2b1 typecheck web+core / core 2 files 50 tests / web 58 files 549
  tests / build; M2b2 core 3 files 65 tests / web 58 files 549 tests /
  build; checkpoint tree byte-identical to the recovered archive.
- Backend diff vs `530a95e` verified EMPTY (server/ and database/
  untouched by all four milestones).

#### Remote CI verification (actual results, per revision)
- `328798d` (M1): Web CI #1 success; Server CI #15 success — the FULL
  canonical gate against CI's disposable LOCAL PostgreSQL, including the
  two suites the sandbox had to exclude:
  `internal/domain/authentication` ok 9.825s (plain) + ok 22.409s
  (race), `internal/domain/sales` ok 0.733s (plain) + ok 1.984s (race);
  baseline seed invariants all PASS; govulncheck v1.10.0 "No
  vulnerabilities found"; final verdict "ALL CHECKS PASSED". The
  previous session's documented exclusion is now superseded by real CI
  evidence at the migrated-repository revision.
- `4873a44` (M2b1): Web CI #2 success (the only applicable workflow —
  no server/database/scripts paths changed).
- `797cb8d` (M2b2): Web CI #3 success (Web CI only, same filter logic).
- `4aa4fb7` (checkpoint): no applicable workflow (progress.md matches no
  workflow path filter) — recorded as such, per §11.
- Remote main advanced `530a95e → 328798d → 4873a44 → 797cb8d →
  4aa4fb7`, all fast-forwards; tag v2.0.13 untouched.

#### Changes completed (Milestone 2 batch 3 — canonical pagination +
financial-year + store contracts)
- packages/core/src/query/pagination.ts: the canonical pagination wire
  contract — FYContext, PageInfo, PaginatedResponse<T> (moved verbatim
  from web/src/features/financial-year/api.ts; the unified
  `{ items, page, fy }` envelope every list endpoint returns).
- packages/core/src/domains/financial-year/contracts.ts:
  FinancialYearStatus + FinancialYear (moved from
  web/src/features/types/common.ts), FINANCIAL_YEARS_PATH,
  FinancialYearsResponse, fyLabel (moved verbatim from
  financial-year/api.ts), financialYearsFromBody (the ONE canonical
  `?? []` derivation).
- packages/core/src/domains/store/contracts.ts: Store (moved from
  types/common.ts), STORE_PATH, StoreResponse, storeFromBody (the ONE
  canonical `?? null` derivation; ZERO record passes through unchanged).
- Web consumers rewired with stable import paths (the staged-migration
  model): features/financial-year/api.ts is now the web binding
  (useFinancialYears via core path/derivation; canonical types
  re-exported so the eight PaginatedResponse consumers keep their import
  paths), features/types/common.ts re-exports FinancialYear/
  FinancialYearStatus/Store from core, features/settings/api.ts (useStore)
  binds STORE_PATH/storeFromBody/STORE_CURRENT_KEY from core.
- core index exports the new modules; vitest include covers the new
  contract tests.

#### Architectural decisions
- D-7: the per-domain extraction convention is `core/domains/<domain>/
  contracts.ts` holding ONLY platform-neutral wire types, endpoint path
  identities and pure response derivations; React hooks stay in each
  application target's binding modules. Established with this batch;
  subsequent domain batches follow it.
- D-8: web keeps stable consumer import paths via re-export shims during
  the staged migration (same model as the validation shim); shims are
  deleted only after every consumer imports from core directly.

#### Verification
- typecheck:core 0 errors; typecheck:web 0 errors.
- test:core: 5 files / 72 tests PASS (65 + 7 new contract tests:
  financial-years path/label/derivation, store path/derivation/ZERO
  record).
- test:web: 58 files / 549 tests PASS (all consumer paths stable —
  identical suite to the verified baseline).
- build:web: production Vite build PASS (6.25s).

#### Defects and blockers
- NONE. B-1 is resolved; the pooler-hang exclusion record is superseded
  by the green CI runs above (the sandbox-environment note itself remains
  for future sandbox-side gates).

#### Delivery
- Milestone pushes recorded above (remote main at `4aa4fb7`).
- The batch-3 commit is created immediately after this entry; its SHA and
  push outcome are recorded in the next journal entry.

#### Next actions
- Milestone 2 batches 4–5: per-domain request contracts for the
  transactional domains (sales, purchases, inventory, parties, payments,
  accounts, proformas, exchange, users), then the platform-edge domains
  (auth/session-lifecycle seam, dashboard, analytics, messaging,
  documents, reports, profile/settings) with consumer rewiring off the
  validation re-export shim.
- Milestone 3: the Expo foundation inside /mobile (§29–30) once the core
  domain surface is in place.

### 2026-12-10 — Milestone 2 batch 4a: sales, purchases, inventory contracts in core

#### Status
VERIFIED (locally; remote CI verified after push below)

#### Starting revision
`55cc55e` (batch 3, remote main, all applicable CI green).

#### Changes completed
- packages/core/src/documents/contracts.ts: the shared DocumentVersionRef
  `{ version: string }` — de-duplicated to exactly ONE declaration
  repo-wide (was re-declared by sales/purchases/proformas).
- packages/core/src/domains/sales/contracts.ts: the complete sales wire
  surface — SaleRow, SaleTradeIn, SaleDetail(+the unified detail/edit
  response; the duplicated normalize functions collapsed into ONE
  saleDetailFromBody), all create/convert/payment/cancel/update/recovery
  request+response body types, SALES_PAGE_SIZE (25), salesListPath /
  saleDetailPath / saleEditViewPath / salePaymentsPath / saleCancelPath /
  PURCHASE_RECOVERY_BILLS_PATH, buildTradeInPayload (the pure
  trade-in coercion/trim derivation).
- packages/core/src/domains/purchases/contracts.ts: PurchaseEligibleItem,
  PurchaseRow, PurchaseDetail, create/pay body types, the PurchaseItemPayload
  type A/B union + buildPurchaseItemsPayload, PURCHASES_PAGE_SIZE (25),
  purchasesListPath / purchaseDetailPath / purchasePaymentsPath /
  PURCHASE_ELIGIBILITY_PATH.
- packages/core/src/domains/inventory/contracts.ts: the inventory wire
  types, INVENTORY_PAGE_SIZE (25), inventoryListPath (fy/status/search/
  cursor/limit — parameter order byte-identical to the original inline
  construction), inventoryImeiLookupPath, inventoryItemPath, toInventoryItem
  (the pure row mapping).
- 37 new core contract tests (request-URL equivalence incl. parameter
  order + URLSearchParams reserved-character encoding + limit values;
  body-type shape acceptance; derivation boundaries).
- Web bindings rewired with stable import paths: sales/api.ts +
  sales/mutations.ts + purchases/api.ts + purchases/mutations.ts +
  inventory/api.ts are hook/apiFetch bindings over the core contracts;
  key factories now compose the canonical key constants (verified to
  produce IDENTICAL key arrays at runtime); types/purchases.ts is a pure
  core re-export barrel; proformas/api.ts imports the shared
  DocumentVersionRef.
- NOT moved (documented decisions): UI form validators
  (validateInventoryForm — form concern, not a wire contract);
  mapPurchaseSaveError (depends on the web ApiError adapter); tiny
  `{ ok: boolean }` acks stay inline; legacy Purchase/PurchaseItem type
  aliases dropped from types/purchases.ts after grep proved zero importers
  (superseded shapes no endpoint returns).

#### Verification (re-executed by the coordinator, not just the subagent)
- `bun run typecheck` → 0 errors (web + core).
- `bun run test:core` → 9 files / 109 tests PASS (72 baseline + 37 new).
- `bun run test:web` → 58 files / 549 tests PASS — the unchanged suite.
- `bun run build:web` → PASS (6.26s).
- `bun run lint:web` → exactly the pre-existing baseline (32 problems:
  1 error + 31 warnings); no new issues.
- Request-URL equivalence: the core path builders were differentially
  compared against verbatim copies of the original inline
  URLSearchParams constructions across normal + reserved-character inputs
  (EQUIVALENCE OK), and the web key factories were runtime-asserted to
  produce identical string arrays.
- Scope inspection: `git status` shows zero changes outside
  web/src/features/*, packages/core/src/* and the core index barrel.

#### Delivery
- Commit created immediately after this entry; SHA and push outcome
  recorded in the next journal entry.

#### Next actions
- Batch 4b: parties, payments, accounts, proformas, exchange, users
  contracts (same convention).
- Batch 5: auth/session-lifecycle seam, dashboard, analytics, messaging,
  party-documents, reports, profile/settings; then the validation
  re-export shim deletion after all consumers import from core.

### 2026-12-10 — Milestone 2 batch 4a/4b/4c: the transactional domains in core; delivery + remote CI

#### Status
VERIFIED (locally + remote CI green at every revision)

#### Delivery (SHAs and remote CI, recorded per §8)
- `55cc55e` — refactor(core): canonical pagination, financial-year and
  store contracts — Web CI #4 success.
- `20224a2` — refactor(core): sales, purchases and inventory wire
  contracts — Web CI #5 success.
- `6e2e99d` — refactor(core): parties, payments and accounts wire
  contracts — Web CI #6 success.

#### Changes completed (batch 4a — sales, purchases, inventory)
- core/documents/contracts.ts: the ONE DocumentVersionRef declaration
  repo-wide (de-duplicated from three web re-declarations).
- core/domains/{sales,purchases,inventory}/contracts.ts: complete wire
  surfaces — register rows, detail/edit response bodies (duplicated
  normalizers collapsed into ONE saleDetailFromBody), mutation request
  bodies, page sizes (25), path builders byte-equivalent with the
  original inline URLSearchParams constructions, pure derivations
  (buildTradeInPayload, buildPurchaseItemsPayload, toInventoryItem).
- 37 contract tests: request-URL equivalence (parameter order, limit
  values, reserved-character encoding), body shapes, boundaries.
- Web bindings rewired; key factories compose the canonical constants
  (identical arrays, runtime-asserted); types/purchases.ts a pure core
  barrel; UI form validators + mapPurchaseSaveError stayed web
  (documented: form concerns / web ApiError dependency).

#### Changes completed (batch 4b — parties, payments, accounts)
- core/domains/{parties,payments,accounts}/contracts.ts: Party/
  BankAccount/PaymentMode moved out of types/common.ts (now core
  re-exports), register/ledger/detail/history wire types + path
  builders (page sizes 25/25/20/10 as original), the payment-context
  family, add/transfer-funds bodies, pure derivations.
  PaymentContextAccount/Mode unified as aliases of the accounts rows
  (the Go API serves the same rows — verified in the payments domain).
  PAYMENT_CONTEXT_KEY added to the canonical vocabulary.
- 43 contract tests. Web bindings rewired; PartyFormModal's duplicate
  PartyApiRow/toParty removed in favor of the canonical core symbols.

#### Changes completed (batch 4c — proformas, exchange, users, FY lifecycle)
- core/domains/{proformas,exchange,users}/contracts.ts + the
  financial-year lifecycle surface merged into the existing FY
  contracts: proforma register/detail/edit/void/convert wire types
  (conversion types re-exported from sales, their owner), trade-in
  register wire types (moved out of ExchangePage's inline
  declarations), the full user-administration wire surface (provision,
  invite resend, block/unblock, password-reset request, role change,
  removal), FY create/close/open bodies + closing-readiness shapes.
- 37 more contract tests; GoUserRow renamed UserApiRow (the *ApiRow
  domain convention; module-local, no path impact); SaleDetailPage's
  last inline proforma-origin URL rewired to proformaDetailPath.

#### Verification (coordinator re-executed every gate after each batch)
- typecheck: 0 errors (web + core) after every batch.
- test:core: 109 → 152 → 189 tests PASS (65 original + 37 + 43 + 37).
- test:web: 58 files / 549 tests PASS after every batch — the unchanged
  suite, zero test edits across all three batches.
- build:web: PASS after every batch (~6s).
- lint:web: byte-identical to the pre-existing baseline throughout.
- Scope inspection after every batch: zero changes outside
  web/src/features/*, web/src/pages/* (exchange/sales), web/src/components
  /parties/*, packages/core/src/* and the shared barrels.
- Platform-neutrality greps over the new core modules: zero React/fetch/
  window/DOM/TanStack references (doc-comment mentions only).

#### Architectural decisions
- D-7 (domains/<name>/contracts.ts holding wire types + endpoint
  identities + path builders + pure derivations) held across all nine
  transactional domains; D-8 (stable web re-export shims) held with
  zero consumer import changes.
- Re-declaration audit after each batch: no web module re-declares any
  moved symbol.

#### Defects and blockers
- NONE.

#### Next actions
- Batch 5: the platform-edge domains — auth + the session-lifecycle
  seam, dashboard, analytics, messaging, party-documents, reports,
  profile/settings; then delete the validation re-export shim after
  every consumer imports from core directly.
- Milestone 3 (Expo foundation in /mobile) once the core wire surface
  is complete.

### 2026-12-10 — Milestone 2 batch 5a: the session-lifecycle seam + dashboard contracts in core

#### Status
VERIFIED (locally; remote CI after push below)

#### Starting revision
`2627335` (batch 4c, remote main, Web CI #7 green).

#### Changes completed
- packages/core/src/auth/session.ts — the canonical session-lifecycle
  seam (the milestone-3 mobile application reuses the SAME semantics):
  the full AccessState vocabulary WITH its explanatory contract
  (LOADING/UNAUTHENTICATED/OWNER_SETUP_REQUIRED/READY; blocked and
  no-access accounts cannot hold a session; preauth is a separate
  lifecycle), resolveAccessState (the pure state machine incl. the
  login-handover override interplay), sessionFromBody (fail-closed
  role check; owner store-onboarding from the session response),
  profileCompleteFromPrincipal, validateEstablishedPrincipal,
  createSessionRecheckGate (the single-in-flight 401 coalescing policy
  as a pure closure), SESSION_QUERY_KEY, the flow body types, and all
  21 auth endpoint identities (session, login, OTP, account setup,
  recovery, password change, email replacement, recent verification,
  sessions list/revoke, logout, logout-all, profile, blocked/no-access).
- packages/core/src/domains/dashboard/contracts.ts — the five section
  wire types, DASHBOARD_PATH + dashboardSectionPath (exact query-string
  construction), dashboardKeys, the period vocabulary.
- packages/core/src/domains/dashboard/section-states.ts — the
  deferred/loading/refreshing/refreshFailed/error vocabulary moved from
  web (re-export shim keeps both web import paths stable).
- 38 new core tests: the resolveAccessState truth table, fail-closed
  derivation, the recheck-gate burst→one + re-arm behavior, dashboard
  path equivalence (all five sections + encoding + omission rules),
  the section-state lifecycle truth table.
- Web bindings rewired, public surfaces UNCHANGED: SessionProvider
  delegates to the canonical seam (state machine, derivation, gate,
  handover guard) while keeping the window-event mechanics;
  features/auth/api.ts and features/dashboard/api.ts are bindings with
  stable re-exports; profile/display-name + the blocked/no-access pages
  use the canonical PROFILE_PATH/LOGOUT_PATH constants.

#### Verification (coordinator re-executed)
- typecheck 0 errors; test:core 18 files / 227 tests PASS (189 + 38);
  test:web 58 files / 549 tests PASS unchanged (sessionProvider,
  authFlows and the dashboard suites green as-is); build:web PASS;
  lint identical to baseline; scope clean (no out-of-bounds paths,
  zero web-test edits); the session seam has ZERO imports (pure
  platform-neutral types + closures).

#### Delivery
- Commit created immediately after this entry; SHA and CI recorded next.

#### Next actions
- Batch 5b: analytics + messaging wire surfaces; then 5c:
  party-documents, reports, profile/settings remainders + deletion of
  the validation re-export shim after every consumer imports from core.

### 2026-12-10 — Milestone 2 batch 5b: analytics + messaging wire surfaces in core; 5a delivery

#### Status
VERIFIED (locally + remote CI green at every revision)

#### Delivery (SHAs and remote CI, recorded per §8)
- `0a46e2e` — refactor(core): the session-lifecycle seam and dashboard
  wire contracts — Web CI #8 success.

#### Changes completed (batch 5b — analytics + messaging)
- core/domains/analytics/contracts.ts: the complete analytics wire
  surface — the period-request vocabulary, the CANONICAL request
  identity with the corrected intent-not-metadata semantics preserved
  (preset requests keep one identity regardless of resolved metadata;
  custom boundaries genuinely enter the identity), the five tab
  response wire types, register envelopes + controls, ANALYTICS_PATH +
  path builders with the exact source query construction, the pure
  period model (resolvePeriod, labels, URL codec).
- core/domains/messaging/contracts.ts: the messaging wire surface —
  overview/settings types, the durable job record family, the
  terminal-state classification, the SSE payload TYPES (mechanics stay
  web), friendlyWhatsAppMessage (the pure classification),
  messageJobsPath + job detail/retry/cancel/stream paths, the seven
  manual-send builders, reminder + payment-details identities.
- 33 new contract tests (22 analytics incl. the identity semantics;
  11 messaging).
- Web bindings rewired: analytics {types,request,period,api}.ts are
  bindings/re-exports over core; platform/messaging keeps ALL
  EventSource/fetch mechanics with wire types + paths from core.
  Documented stays: analytics fyLabel (name collision with the FY
  domain's canonical label convention), friendlySendFailure (web
  ApiError fold), the QR upload endpoint (settings batch), messaging
  cache-key families (TanStack concern).

#### Verification (coordinator re-executed)
- typecheck 0 errors; test:core 20 files / 260 tests PASS (227 + 33);
  test:web 58 files / 549 tests PASS unchanged (the analytics
  request-identity and period suites green as-is); build:web PASS;
  scope clean; zero web-test edits.

#### Next actions
- Batch 5c: party-documents, reports, the settings remainder
  (business profile, payment details incl. the QR upload, messaging
  automation) + deletion of the validation re-export shim after every
  consumer imports from core directly.

### 2026-12-10 — Milestone 2 batch 5c: party-documents, reports, settings + shim deletion; MILESTONE 2 COMPLETE

#### Status
VERIFIED (locally; remote CI after push below)

#### Starting revision
`952a3c9` (batch 5b, remote main, Web CI #9 green).

#### Changes completed (batch 5c)
- core/domains/party-documents/contracts.ts: the party-document wire
  surface (rows, status/disposition vocabularies, list/upload/replace/
  archive/preview-download path builders, key family on the canonical
  PARTIES constant, body derivations).
- core/domains/reports/contracts.ts: the six-report catalogue, the
  export endpoint + path builder (fy+preset always; from/to only for
  custom), ReportExportInput, the export-period model moved verbatim
  (resolveExportPeriod incl. the no-FY fallback bounds, January→
  December rollover), filename derivations.
- core/domains/settings/contracts.ts: the store-administration wire
  surface (StoreUpdateBody on STORE_PATH, store asset uploads, the
  messaging-automation switch vocabulary, the QR upload identity +
  acceptance gate (2 MB, PNG/JPEG — one rule every target enforces),
  banking-setup CRUD bodies + paths on the accounts base identities).
- core/documents/contracts.ts extended: DOCUMENTS_PATH, the artifact
  kind vocabulary, documentArtifactPath (the invoice artifact
  identity) — endpoint identities only; ALL pdfjs/IndexedDB/blob
  mechanics stay web.
- THE VALIDATION RE-EXPORT SHIM DELETED: 17 consumers rewired to import
  from '@fusion-one/core' directly (pages, dialogs, ui inputs,
  analytics format, inventory api); grep confirms zero references to
  features/validation/fields. use-field-errors.ts kept (a web hook).
- 47 new core tests (11 party-documents, 19 reports, 14 settings,
  3 documents).
- SettingsPage + AutomationManageDialog: AUTO_SEND_FIELDS imported from
  core directly (the re-export tripped react-refresh's export heuristic
  — documented; behavior identical).

#### Verification (coordinator re-executed)
- typecheck 0 errors; test:core 23 files / 307 tests PASS (260 + 47);
  test:web 58 files / 549 tests PASS unchanged; build:web PASS;
  shim-reference grep ZERO; scope clean (36 paths, all in-scope);
  the one test-file touch is the documented stale-path comment re-point
  in ramRomInput.test.tsx (comment-only; suite passes).

#### Milestone 2 completion state
The shared application core now holds the COMPLETE canonical wire
surface of every business domain: api/base-url + api/http (the ONE API
base configuration and the transport error/401 contract), query/keys +
query/pagination (the cache-identity vocabulary and the { items, page,
fy } envelope), validation/fields (the ONE field contract), auth/session
(the access-state machine, the fail-closed principal derivation, the
401-recheck coalescing gate, all 21 auth endpoint identities),
documents/contracts (the shared document reference + the invoice
artifact identity), and 17 domain contract modules (accounts, analytics,
dashboard, exchange, financial-year, inventory, messaging, parties,
party-documents, payments, proformas, purchases, reports, sales,
settings, store, users) with request-URL-equivalence tests throughout.
Web retains ONLY platform bindings: React hooks, apiFetch/apiDownload
mechanics, Blob/IndexedDB/pdfjs, EventSource streams, form validators
and error-copy folds. The mobile application (milestone 3) consumes the
identical contracts. Core: 307 tests; web regression suite: 549 tests,
unchanged throughout the extraction.

#### Delivery
- Commit created immediately after this entry; SHA and CI recorded next.

#### Next actions
- MILESTONE 3: the Expo foundation inside /mobile (§29–30): stable Expo
  SDK + React Native + Expo Router + TanStack Query + react-native-svg +
  React Native Web, Bun-workspace integrated, Metro resolving
  @fusion-one/core, the authentication transport resolution (§31–34),
  the approved shell + representative slice (§35–43).

### 2026-12-10 — Milestone 3 foundation: the Expo application established inside /mobile

#### Status
VERIFIED (locally; remote CI after push below)

#### Starting revision
`769ff83` (Milestone 2 complete, remote main, Web CI #10 green).

#### Changes completed
- mobile/ — the GENUINE Expo React Native application (not a WebView
  wrapper): Expo SDK 58 (expo ~58.1.2, react 19.3.0, react-native
  0.88.2 — the SDK's bundled pairings, verified against
  bundledNativeModules.json), Expo Router ~58.0.35, TanStack Query
  ^5.101.4, react-native-svg ~15.16.0, React Native Web ~0.21.4,
  react-native-safe-area-context / screens / gesture-handler at the
  SDK pins; @fusion-one/core via workspace:* (bun symlink verified —
  Metro resolves the shared core through the workspace).
- app.json: the FUSION ONE product identity — name "FUSION ONE",
  scheme fusionone, android package com.fusiongadgets.fusionone
  (§88), version 2.0.13, indigo splash, edge-to-edge.
- src/platform/events.ts: the target-agnostic event bus (no window on
  native — the session notifications travel through it on BOTH mobile
  targets).
- src/platform/api/config.ts: the MOBILE binding of the ONE API base
  configuration (configureApiBase(EXPO_PUBLIC_API_BASE_URL) at module
  load — same loud-failure contract as web, no fallback).
- src/platform/api/client.ts: the MOBILE transport adapter over the
  shared core contract — §32 RESOLUTION: the SAME opaque server-managed
  cookie session (RN's fetch persists/re-attaches cookies through the
  platform cookie store on Android; `credentials: 'include'` covers the
  Expo web target); the canonical error classification, 401
  session-expiry policy, per-method timeouts (with the
  AbortSignal.timeout/any fallbacks for runtimes lacking them) and the
  filename parser all delegate to @fusion-one/core; multipart upload
  (native file descriptor), binary download; the session-expired
  notification bound to the platform emitter. NO new authentication
  domain; server-side validation/expiry/revocation/CSRF unchanged;
  HttpOnly cookie never readable by application JS.
- src/platform/session.tsx: the MOBILE SessionProvider binding the
  shared session seam (resolveAccessState, sessionFromBody
  fail-closed, createSessionRecheckGate 401-coalescing,
  profileCompleteFromPrincipal, SESSION_QUERY_KEY) with the
  identity-change cache-clearing contract and the logout-all sign-out.
- src/theme/tokens.ts: the shared design language as semantic tokens
  (indigo primary, slate backgrounds, white surfaces, restrained
  borders, the financial-status colors, spacing/radius/type scales,
  the 44dp touch-target minimum).
- src/app/_layout.tsx (SafeArea + ONE QueryClient + SessionProvider +
  router Stack) and src/app/index.tsx (the access-state router: no
  protected workspace mounts before the mandatory session/access state
  resolves — §33).
- Root workspace: "mobile" joined; dev:mobile / dev:mobile:web /
  build:mobile:web / typecheck:mobile commands; the aggregate
  typecheck now gates web + core + mobile.
- web-ci.yml extended (§18): mobile/** added to the path filters; new
  steps — mobile typecheck + the production Expo web export
  (EXPO_PUBLIC_API_BASE_URL = the public origin, CI=true).

#### Verification
- bun install (workspace web + packages/* + mobile): 970 packages,
  lockfile saved, mobile/node_modules/@fusion-one/core symlink verified.
- typecheck:mobile → 0 errors (expo/tsconfig.base, strict).
- bunx expo export --platform web → PASS: 7 web bundles + routes.json
  (Metro resolved the workspace core; the router layout compiled).
- web-ci.yml parses (python3 yaml).

#### Defects and blockers
- Native Android compilation is NOT yet verified in this sandbox (no
  JDK/Android SDK here) — per §30/§81 the repository-controlled CI
  Android build lands with the mobile implementation batches (§87);
  recorded as the explicit plan, not silently skipped.

#### Delivery
- Commit created immediately after this entry; SHA and CI recorded next.

#### Next actions
- The approved shell + representative slice (§35–43): shop-name header,
  bottom navigation (Home | Sales | Create FAB | Inventory | More),
  the raised central FAB + creation bottom sheet, login/OTP screens,
  Dashboard, Sales register, Create Sale, Add Item — rendered
  inspection at phone viewports (§79) through the Expo web target.

### 2026-12-10 — Milestone 3 batch 1: the approved shell + authentication screens; foundation delivery

#### Status
VERIFIED (locally; remote CI after push below)

#### Delivery (SHAs and remote CI, recorded per §8)
- `1422cf6` — feat(app): establish the Expo application foundation inside
  mobile (shared transport + session seam) + the FUSION ONE launcher
  assets — Web CI #11 success (including the NEW CI steps: mobile
  typecheck + the production Expo web export, both green remotely).

#### Changes completed (batch 1 — shell + auth)
- mobile/src/ui/: the native primitive kit — Button (primary/outline/
  destructive, ≥44dp, loading state), Card, Field (label + TextInput +
  reserved error line, keyboardType), SectionHeading, ListRow, MoneyText
  (₹ via the core formatMoney), EmptyState, LoadingIndicator,
  StatusBadge, KeyboardAvoid (.web override), all a11y-labeled.
- The approved shell (§36–42): AppHeader — the CONFIGURED store name
  (['store','current'] + storeFromBody, fallback 'FUSION ONE'), icon-only
  Messages (no invented badge) + Alerts with the REAL count badge
  anchored upper-right (99+ cap), fixed 56dp row, single-line ellipsis +
  full-name accessibility label for long names; BottomNav — Home | Sales
  | FAB-slot | Inventory | More with the middle slot pointer-dead (the
  FAB is never a navigation destination); CreateFab — 56dp circular
  indigo, Plus 24, 16dp protrusion; CreateSheet — the modal bottom
  sheet ("Create" / "What would you like to do?") with Create Sale /
  Create Purchase / Add Item (Add Item → /inventory/new directly) and
  the documented role/FY enablement seam.
- Navigation architecture: ONE expo-router <Tabs backBehavior="history">
  owns the (app) group — the BottomNav is its custom tab bar; pushed
  surfaces (sales/new, purchases/new, inventory/new, messages, alerts,
  more/[slug]) are hidden navigator routes (URL-addressable, no bar
  slot, full-bleed); AppHeader + FAB render only on tab routes.
- Authentication (§31–34, complete email-only lifecycle for this batch):
  features/auth/api.ts over the CORE endpoint identities (LOGIN_PATH /
  MFA_VERIFY_PATH / MFA_SEND_PATH — web stages mirrored exactly),
  error-copy parity with web errorCopy; (auth)/login.tsx (email +
  password → OTP stage → /otp; session established → handover event →
  /home), (auth)/otp.tsx (six-cell control, expiry + resend-cooldown
  countdowns, auto-verify), setup-store.tsx (the honest
  OWNER_SETUP_REQUIRED surface: initial store setup is desktop-first
  this milestone; Sign out wired).
- features/store/use-store.ts + features/alerts/use-alerts.ts — the
  first mobile business-query bindings over the canonical contracts.

#### Verification
- typecheck:mobile 0 errors; expo export --platform web PASS (22 web
  bundles + routes.json); typecheck:web + typecheck:core 0 errors;
  test:web 58 files / 549 tests PASS unchanged.
- Runtime smoke (expo serve over the export, 390×844): / → /login by
  access state; /home renders the Tabs shell; tab switch + browser back
  work; /more/purchases and /messages render full-bleed with working
  Back; the FAB opens the Create sheet; /otp and /setup-store render;
  zero console/page errors.

#### Seams documented for the next batches
- Per-tab Stack nesting when the real editors land (visited-state
  semantics); fyReadOnly wiring in CreateSheet (sales batch); the
  Messages badge awaits a genuine unread-count query; PROTECTED_QUERY_
  PREFIXES fills as business queries land.

#### Next actions
- Batch 2 (representative slice, §43): Dashboard (five sections,
  permanent geometry, visibility-aware loading), Sales register +
  detail, the Create Sale editor, the Add Item form — rendered
  inspection at the §79 phone viewports.
- Dev environment for rendered inspection + the cross-device financial
  verification: Go toolchain reinstall, server/.env +
  database/tools/.env recreation, TEST baseline reseed.

### 2026-12-10 — Milestone 3 batch 2: the representative slice (Dashboard, Sales, Create Sale, Add Item); batch 1 delivery

#### Status
VERIFIED (compilation + regression; rendered inspection next; remote CI after push)

#### Delivery (SHAs and remote CI, recorded per §8)
- `f007fb4` — feat(app): the approved mobile shell and authentication
  screens — Web CI #12 success (mobile typecheck + Expo web export green
  in the remote gate).

#### Changes completed (batch 2 — the representative slice)
- Dashboard (features/dashboard/ + (app)/home.tsx): all five sections
  over the core dashboard contracts — the summary cards (Sales,
  Purchases, Receivables, Payables), Business Activity, Payment Overview
  (the settlement semicircle via react-native-svg), Stock Overview,
  Recent Activity — with the PERMANENT-STRUCTURE discipline (every card
  region mounted through deferred/loading/refreshing/refreshFailed/
  error/empty; zero fabricated values), the period selector, and the
  NATIVE visibility-deferred loading (use-section-in-view.ts —
  onLayout/measureInWindow approach margins; first screenful immediate,
  below-fold sections deferred; NO IntersectionObserver dependency).
- Sales register (SalesRegisterScreen): FlatList with server-side
  pagination (cursor, page size 25 via the core salesListPath), debounced
  server search, status filter, honest refresh semantics, MoneyText rows
  with status badges.
- Sale detail (sales/[id].tsx over SaleDetailScreen): the full detail
  (items, trade-in, payments, document presence); receiving a payment is
  the REAL core payment submission with payment-context fetch in a native
  sheet; document actions render as clearly-labeled next-batch rows.
- Create Sale editor (features/sales/editor/): the full-screen editor —
  party picker + device picker + trade-in sheet (all native ModalSheets),
  pricing/discount/payment sections, sticky bottom bar with the live
  PROVISIONAL total (the backend total authoritative on submit), numeric
  keyboards, keyboard avoidance, unsaved-change confirmation, duplicate-
  submission protection, ApiError surfacing.
- Add Item form (inventory/new.tsx): the inventory creation form using
  the CORE validation contract (isValidImei/filterImeiInput/isValidRamRom
  /acceptsRamRomInput — the ONE shared contract), submit via the core
  inventory contracts; the Inventory tab now lists the real paginated
  register with search + status filter.
- Supporting: the mobile semantic-invalidation module (features/
  invalidate.ts over the canonical key families), the FY read-only
  context seam (features/fy-read-only.ts) wired into the CreateSheet,
  new ui primitives (ImeiField, RamRomField, MoneyField, PickerField,
  DateField, SegmentedTabs, ModalSheet), the list feature (Load more row),
  platform/confirm.ts (the unsaved-change back intercept).

#### Verification
- typecheck:mobile 0 errors; expo export --platform web PASS (routes.json
  now carries the full route graph); typecheck:web 0 errors; test:web
  58 files / 549 tests PASS unchanged; typecheck:core 0 errors.
- NOTE: this batch's subagent result message was lost to a tool timeout —
  the coordinator re-verified the entire gate directly (no subagent
  claims relied upon) and reviewed the built structure.

#### Next actions
- The rendered inspection at the §79 phone viewports (360×800, 393×852,
  412×915, 320 narrow) through the Expo web target against the local Go
  server + TEST database; correct observed defects; then push + CI.
- Dev environment: Go toolchain reinstall, server/.env +
  database/tools/.env recreation, TEST baseline verification.

### 2026-12-10 — Rendered inspection at phone viewports + cross-device financial verification; one genuine contract defect found and fixed

#### Status
VERIFIED (live rendered inspection + cross-device parity; all gates green)

#### Environment (the live verification stack)
- Go server (1.27.4, .toolchain) healthy on :3001 against the isolated TEST
  Supabase; server/.env + database/tools/.env recreated from the sandbox
  recovery blocks (current R2 pair; pooler bounds). Vite (web) on :3002;
  the Expo web export served on :8082. Test-owner re-provisioned through
  the LIVE activation flow (owner-password-reset → onboarding/start →
  mfa/send → dev-OTP → verify → password) — the recorded E2E password
  restored.
- The sandbox's own starter Next.js occupies :3000; the web dev server
  runs on :3002 with the origin added to FUSIONONE_ALLOWED_ORIGINS.

#### Rendered inspection (Expo web target, §79 viewports)
- 393×852: the FULL session lifecycle live — access-state routing →
  login (email+password) → the OTP six-cell challenge (resend countdown
  live) → session established → the shell. The header shows the
  CONFIGURED STORE NAME ("Fusion Gadgets"), icon-only Messages + Alerts
  with the REAL count badge (11 active from the seeded baseline), fixed
  56dp height. Bottom nav Home|Sales|FAB|Inventory|More; the FAB opens
  the Create sheet (Create Sale / Create Purchase / Add Item with
  explanations); Add Item routes DIRECTLY to /inventory/new.
- Dashboard: the five sections load INDEPENDENTLY (summary,
  business_activity, payment_overview immediately; stock + recent_activity
  deferred) with REAL baseline figures — Sales ₹73,497/3 phones,
  Purchases ₹59,000/3 phones, Receivables ₹32,998/2 invoices, Payables
  ₹54,500/3 bills, Payment Overview 79.59% collected (₹58,498 of ₹73,497;
  Received/Outstanding/Paid 2/Partial 1/Unpaid 0), Stock Overview 4
  phones (Regular 3 · 75% / Trade-in 1 · 25%), Recent Activity with 5
  real records. The visibility-deferred loading fires on REAL container
  scroll (the native onLayout/measureInWindow hook + the ScrollView
  wiring verified live: scrolling triggers exactly the stock +
  recent_activity requests).
- Sales register: paginated FlatList, server search, the seeded rows plus
  the live-created sale. Sale detail: the compact-view data + payments
  history. The Create Sale editor: full-screen, party picker (6 real
  parties), device picker (server search /api/inventory/search),
  provisional totals (Final Total ₹11,999; Balance Due), duplicate-safe
  submit.
- Inventory register (status filters + search) and the Add Item form
  (the CORE validation live: invalid IMEI characters rejected as typed,
  "3 / 15 digits" progress, RAM/ROM rules) — a real item created
  end-to-end.
- More workspace: the §41 groups exactly (Business/Management/Account).
- Viewport stress: 320×640 (header 57px single-line, FAB 56dp centered),
  412×915, 360×800 — the shell geometry stable everywhere.
- One early test-command artifact documented: `agent-browser scroll`
  scrolls the WINDOW (a no-op for RNW's inner ScrollView) — the app's
  deferred loading was verified by scrolling the actual container; NOT an
  app defect.

#### THE DEFECT FOUND AND FIXED (the rendered inspection's real finding)
- SYMPTOM (mobile): the sale detail showed "No devices on this invoice."
  beside a ₹11,999 total — a FALSE empty state (the item existed in the
  DB; verified by SQL).
- ROOT CAUSE: the extracted core sale-detail contract CONFLATED the two
  live server views. The Go API serves the COMPACT detail
  (sales.SaleView: {sale, counts, actions, fy, document} — items and
  trade-ins deliberately NEVER travel) and the EDIT view
  (sales.SaleEditView: {sale, items, trade_ins, fy}). The batch-4a
  extraction declared a single {sale, items, trade_ins, store, document}
  shape (with an invented `store` field) that matches NEITHER; the web
  page's `.items`/`.tradeIns` reads have been silently empty against the
  live API ever since (masked on desktop because the PDF carries the
  line-item list and the reads only fed cancelled-state copy).
- FIX (the confirmed underlying cause, not the symptom):
  - core/domains/sales/contracts.ts: the two live wire shapes declared
    exactly (SaleDetailResponse = SaleView; SaleEditViewResponse =
    SaleEditView), SaleCounts + SaleActions added, saleDetailFromBody
    maps the compact view, NEW saleEditViewFromBody normalizes the edit
    view (trade_ins → tradeIns); the invented `store` field removed.
  - web: useSaleDetail/useSaleEditView map their actual views;
    SaleDetailPage reads the compact counts (cancelled-note copy,
    delete capability from the authoritative actions surface, trade-in
    counts) instead of the always-empty arrays; EditSalePage types off
    SaleEditDetail.
  - mobile: the detail screen presents the compact view honestly — the
    items card shows the real COUNT ("1 device on this invoice — see the
    invoice PDF for the full list"), the trade-in summary from counts,
    and Receive Payment gated by the AUTHORITATIVE actions.receive_payment
    (never client-side reasoning). The dead row components removed.
  - tests: the core sales contract tests rewritten against the live wire
    shapes (compact + edit derivations).
- VERIFICATION: typecheck 0 errors (web+core+mobile); core 23 files/307
  tests PASS; web 58 files/549 tests PASS unchanged; build:web PASS;
  expo export PASS; the re-served export rendered the corrected detail
  live ("Items · 1 / 1 device on this invoice — see the invoice PDF...").

#### Cross-device financial verification (§80 first scenarios, LIVE)
- CREATE SALE through the MOBILE app: Aman Khan, Samsung Galaxy M14
  (IMEI ...480), listed ₹11,999, paid ₹2,000 at creation → the backend
  created SAL-2026-27-0004 with total 11,999.00 / paid 2,000.00 / due
  9,999.00, status Partial, the canonical invoice PDF (version
  jYWyBUGiqi4i7ulzqJN8yw) and the payment ledger row — SQL-verified.
  The WEB application shows the same sale with the same figures
  (Partial, Aman Khan, the invoice PDF rendering in the viewer).
- ADD ITEM through the MOBILE app: OnePlus Nord CE 3, IMEI
  987654321012345, 8/128, purchase ₹15,999 / selling ₹18,999 → POST
  /api/inventory 201; visible in the WEB inventory register.
- The mobile semantic invalidation fired on both writes (register +
  alerts summary refetches observed).

#### Next actions
- Commit + push this batch (contract fix + inspection evidence); verify
  remote CI.
- Continue the complete business-parity batches (§47–63): the remaining
  domains' mobile screens (purchases, parties, payments, accounts,
  proformas, exchange, analytics, FY, messaging, alerts, settings/users,
  profile) + the document/device adapters (§68–72), then the full
  cross-device verification matrix (§80), native Android compilation CI
  (§87), independent review (§84) and the v2.1.0 coordinated release.

### 2026-12-10 — Milestone 4 batch 7a: complete mobile Purchases + Parties + party documents

#### Status
VERIFIED (locally; remote CI after push)

#### Changes completed
- PURCHASES: the paginated register ((app)/purchases — cursor 25, server
  search, bill/supplier/total/status rows), the purchase detail ((app)/
  purchases/[id] — line items with device embeds, payments history, the
  supplier settlement through the core payment submission in a
  PayPartySheet, document actions as clearly-labeled next-batch rows),
  and the FULL-SCREEN purchase editor (purchases/new — supplier picker
  over the ranked parties search, the existing-device picker over the
  purchase-eligibility set, the web field set mirrored exactly,
  payment via payment-context, provisional totals, duplicate-safe
  submit over the core create-purchase contract).
- PARTIES: the register ((app)/parties via More — pagination + search),
  the party detail ((app)/parties/[id] — contact info, the outstanding
  position, transaction history, the PartyFormSheet create/edit flow
  with the CORE validation incl. normalizePhoneIN/validateGstin),
  lifecycle actions mirroring the web eligibility rules.
- PARTY DOCUMENTS: the party detail's documents section (list, upload
  through the core party-documents contracts with the platform file
  picker adapter pair pick-file.ts / pick-file.web.ts, replace/archive
  semantics, preview/download as next-batch rows).
- PROTECTED_QUERY_PREFIXES populated (the identity-change cache
  clearing now covers store, analytics folds, alerts, inventory,
  sales...); features/invalidate.ts extended with the purchases/parties
  families mirroring the web semantic map.

#### Verification
- typecheck:mobile 0 errors; expo export --platform web PASS;
  typecheck:web 0 errors; test:web 58 files / 549 tests PASS unchanged;
  scope clean (mobile/src/** only).

#### Delivery
- Commit created immediately after this entry; SHA + CI recorded next.

#### Next actions
- Batch 7b: Payments + Accounts + Exchange + Proforma mobile surfaces.

### 2026-12-10 — Milestone 4 batch 7b: complete mobile Payments, Accounts, Exchange and Proforma

#### Status
VERIFIED (locally; remote CI after push)

#### Changes completed
- PAYMENTS: the register with Incoming/Outgoing direction tabs (the core
  paymentsRegisterPath construction), server search + pagination; the
  invoice-context payment flow stays on the sale/purchase details (no
  duplicated creation paths).
- ACCOUNTS: the balances overview (accountSummaryPath), the per-account
  history screen (filters + keyset pagination), add-funds/transfer-funds
  ModalSheets over the core bodies, the owner-only bank-account +
  payment-mode management (role-gated, the web eligibility rules).
- EXCHANGE: the trade-in register (tradeInsListPath; the virtual-
  acquisition semantics preserved).
- PROFORMA: the register, the full-screen quotation editor (party,
  quoted items, PROPOSED trade-ins preserved), the detail with VOID
  where eligible and CONVERT TO SALE via the core conversion operation
  (the canonical sale path — never a parallel creation).
- PROTECTED_QUERY_PREFIXES + features/invalidate.ts extended (payments
  → accounts/ledger/outstanding; proforma conversion →
  sales+inventory+proformas; the web semantic map mirrored).
- More.tsx routes the real screens (Payments/Exchange/Accounts/Proforma);
  the honest placeholders remain only for the not-yet-implemented
  surfaces (Analytics, Financial Year, Settings, Profile, Messages,
  Alerts).

#### Verification
- typecheck:mobile 0 errors; typecheck:web 0 errors; expo export PASS;
  test:web 58 files / 549 tests PASS unchanged; scope clean.

#### Delivery
- Commit after this entry; SHA + CI recorded next.

#### Next actions
- Batch 7c: Analytics + Reports + Financial Year (+ the fy-read-only
  wiring) mobile surfaces.

### 2026-12-10 — Milestone 4 batch 7c: complete mobile Analytics, Reports and Financial Year; the FY read-only context wired

#### Status
VERIFIED (locally; remote CI after push)

#### Changes completed
- ANALYTICS: the five-surface workspace (Overview/Sales/Money/Inventory/
  Purchase) over the core path builders with the canonical request
  identity (preset-vs-custom semantics preserved exactly), the period
  selector (presets + custom range via the core period model),
  react-native-svg charts mirroring the web shapes, detail registers
  with cursor pagination, per-surface exports mirroring the web's export
  surface (the ExportSheet).
- REPORTS: the catalogue + export flow over the core reports contracts;
  the platform pair export-report.ts / export-report.web.ts (native save/
  share target = the documented next-batch seam; the Expo web target
  downloads for real via apiDownload).
- FINANCIAL YEAR: the management screen — the list with status badges,
  create-upcoming, closing-readiness inspection, open, close with the
  web's confirmations and the owner-only restrictions.
- THE FY READ-ONLY CONTEXT WIRED FOR REAL: features/fy/fy-context.tsx
  resolves the backend's FYContext echo; the CreateSheet + the sale/
  purchase/proforma editors consume the ONE useFyReadOnly seam —
  creation is disabled in a closed/read-only year with the documented
  explanation; the backend-resolved year is authoritative (never the
  device clock).
- The historical-context banner component (the web banner's mobile
  counterpart); PROTECTED_QUERY_PREFIXES + invalidate.ts extended (FY
  lifecycle transitions invalidate the FY list, analytics, dashboard,
  closing readiness).

#### Verification
- typecheck:mobile 0 errors; expo export PASS; typecheck:web 0 errors;
  test:web 58 files / 549 tests PASS unchanged; scope clean.
- NOTE: this batch's subagent hit its internal turn cap after completing
  the implementation — the coordinator verified the entire gate directly
  from the tree (typecheck/export/web-regression all green; the
  CreateSheet useFyReadOnly wiring confirmed by inspection).

#### Delivery
- Commit after this entry; SHA + CI recorded next.

#### Next actions
- Batch 7d: Messaging + Alerts + Settings/Users/Profile (the final
  business-parity batch), then the document/device adapters (§68–72).

### 2026-12-10 — Milestone 4 batch 7d: mobile Messaging, Alerts, Settings, Users and Profile — THE COMPLETE BUSINESS-PARITY SURFACE

#### Status
VERIFIED (locally; remote CI after push)

#### Changes completed
- MESSAGING: the delivery activity/history register, the templates
  surface, manual job creation (use-manual-send), the durable job
  observation (observe-job — the polling/refetch contract on native; the
  SSE stream stays the web target's mechanism), terminal-state handling
  + the friendly error copy via the core classification; the job detail
  sheet; SendPaymentDetails (the document-messaging action).
- ALERTS: the grouped alerts surface with severity presentation, the
  real notification actions the web exposes, the summary badge feeding
  the header.
- SETTINGS: the business profile edit (incl. logo/signature upload via
  the pick-file adapters), the messaging automation switches (the core
  AUTO_SEND vocabulary), payment details incl. the QR upload (the core
  acceptance gate).
- USERS (owner-only): the administration surface — provision, invite
  resend, block/unblock, password-reset request, role change, removal
  over the core users contracts with the web's eligibility rules.
- PROFILE: display name/phone edit, password change, email replacement
  with the recent-verification proof (the OtpChallengeSheet over the
  identity send/verify endpoints), session listing + revocation,
  logout.
- More.tsx/header route the real surfaces; the ui kit gained the
  shared OtpInput primitive; PROTECTED_QUERY_PREFIXES + invalidate.ts
  extended to the new families.

#### Verification
- typecheck:mobile 0 errors; expo export --platform web PASS;
  typecheck:web 0 errors; test:web 58 files / 549 tests PASS unchanged;
  scope clean (mobile/src/** only).
- NOTE: this batch's subagent completed the implementation but its
  result message was lost to the tool timeout; the coordinator verified
  the full gate directly from the tree.

#### Milestone 4 state (business parity)
Every mandate domain (§47–62) now has its mobile workflow over the ONE
shared core: dashboard, sales, purchases, inventory, parties +
documents, payments, accounts, exchange, proforma, analytics, reports,
financial year + the read-only context, messaging, alerts, settings,
users, profile — with the approved shell, the complete email-only
authentication lifecycle and the §42 editor conventions throughout.

#### Delivery
- Commit after this entry; SHA + CI recorded next.

#### Next actions
- The document/device adapters (§68–72): the invoice/party-document
  PDF preview, save/print/share on native (the platform adapter pairs),
  then the rendered smoke of the 7b–7d surfaces.
- Android native compilation CI (§87); the full cross-device
  verification matrix (§80); independent review (§84); release v2.1.0
  (§86–93).

### 2026-12-10 — Milestone 5: the document/device integration adapters (§68–72)

#### Status
VERIFIED (locally; remote CI after push)

#### Changes completed
- The ONE mobile artifact acquisition layer (features/documents/
  artifact.ts — the web ladder mirrored): memory → in-flight dedupe →
  platform durable tier → network + ETag revalidation (If-None-Match →
  304, zero bytes), keyed by the backend-issued canonical version via
  the core documentArtifactPath; bounded LRU memory cache; branding-
  degraded artifacts NEVER durable-cached; scope transitions bound to
  the session provider (the web's setInvoicePdfScope contract).
- The platform adapter pairs (.ts native / .web.ts Expo web):
  durable-cache (web: a REAL versioned IndexedDB store; native: the
  honest no-op with the next-build library documented), actions
  (save/share/print), preview (the PDF surface), party-document-actions.
- The DocumentActionsSection wired into the sale/purchase/proforma
  details replacing the placeholder rows: Preview · Save · Share ·
  Print from the EXACT acquired artifact (the adapters receive the
  section's own blob — a second fetch impossible by construction), +
  the backend-owned WhatsApp send routed through the messaging surface.
- REAL on the Expo web target: blob-URL document viewer, browser
  download save, Web Share API with files (download fallback),
  artifact-frame print. On native this build: honest capability
  notices with the exact next-build library list (react-native-pdf /
  expo-file-system / expo-sharing / expo-print).
- PARITY FINDING (verified before implementing): the web has NO receipt
  download kind — receipts reach customers ONLY through the backend
  WhatsApp pipeline. The mobile mirrors exactly (Send Receipt on the
  payments surfaces + Send Payment Statement where the web has them);
  no invented receipt-download capability.

#### Verification
- typecheck:mobile 0 errors; expo export PASS (the web variants
  confirmed in the bundle: IndexedDB store, navigator.canShare, iframe
  embed, If-None-Match, the branding gate); typecheck:web 0 errors;
  test:web 58 files / 549 tests PASS unchanged; scope clean.

#### Delivery
- Commit after this entry; SHA + CI next.

#### Next actions
- The rendered smoke of the 7b–8a surfaces (messaging, alerts, settings,
  users, profile, documents) at phone viewports.
- Android native compilation CI (§87); the remaining §80 matrix
  scenarios; independent review (§84); release v2.1.0 preparation.

### 2026-12-10 — Batch 8a: THE ACCESS GATE completed — the interrupted authentication fix, the profile-completion gate and the one destination authority

#### Status
VERIFIED (full local gate suite + the LIVE Expo-browser reproduction of
every scenario; remote CI after push)

#### The defect and the interrupted fix (recovered, completed)
- CONFIRMED LAST SESSION (rendered inspection): an expired/revoked session
  left protected screens MOUNTED — the Expo `(app)` route group had NO
  access gate, and a deep link straight into any group route mounted
  protected surfaces for an unauthenticated visitor. The interrupted
  correction added the first gate lines to `(app)/_layout.tsx` but died
  mid-verification after hitting a React hooks-order violation (an early
  return placed ahead of unconditional hooks).
- This batch completed the correction properly (all hooks unconditionally
  before every gate return) AND closed the larger parity gap found while
  finishing it: the mobile had NO post-auth profile-completion gate at all
  (the web routes every authorized user missing their display_name to
  /profile-setup BEFORE the app, the store wizard, or login can render) —
  and no /profile-setup surface either.

#### Changes completed
- packages/core (the ONE destination authority, CI-tested):
  - `accessDestinationFor(state, profileComplete)` + `isAuthorizedAccessState`
    — the web guards' RouteByState/destinationFor semantics expressed once:
    LOADING → null (never reroute), UNAUTHENTICATED → /login, authorized +
    !profileComplete → /profile-setup (precedes EVERY authorized
    destination), READY → /home, OWNER_SETUP_REQUIRED → /setup-store.
  - 5 new regression tests (session.test.ts) covering the full table —
    test:core now 23 files / 312 tests.
- mobile/src/platform/access.ts — the ONE mobile binding: `useAccessRoute()`
  over the ONE session provider + the core table (NO second provider, NO
  per-surface resolution copies), with the gate contract documented
  (hooks-first discipline; LOADING never reroutes; each surface owns its
  states; everything else routes by the table).
- `(app)/_layout.tsx` — THE GATE (RequireAppAccess mirrored): all hooks run
  unconditionally BEFORE the returns; the group mounts ONLY for
  READY + profileComplete; deep links resolve the same gate; an
  expired/revoked session lands at /login from wherever it died (the group
  unmounts → the protected Tabs history is destroyed); an authorized
  profile-incomplete user is routed to /profile-setup first.
- `(auth)/_layout.tsx` — the post-auth handover watcher now routes by the
  one destination table (profile completion precedes /home and
  /setup-store); LOADING/UNAUTHENTICATED stay on the form.
- `app/index.tsx` — the root router is the pure table mirror.
- `app/setup-store.tsx` — RequireOwnerSetup mirrored: the wizard owner
  stays only with a COMPLETE profile (an owner missing their display_name
  is routed to /profile-setup first); the §34 unauthenticated stage-1
  visitor behavior deliberately preserved.
- NEW `app/profile-setup.tsx` — the web ProfileSetupPage +
  RequireProfileSetup mirror: standalone pre-app surface (own branding, no
  shell), the display-name form over the SAME profile API the Profile
  workspace uses (validateDisplayName → PUT /api/auth/profile →
  refreshAccess), and the guard itself performs the post-completion
  navigation (refreshed session → /home or /setup-store).

#### Verification — the LIVE Expo browser reproduction (393×852, the
export served on :8082 against the local Go server on :3001, the isolated
TEST Supabase)
1. DEEP-LINK GATE (the original defect): http://localhost:8082/sales with
   NO session → the gate renders nothing while resolving, then redirects
   to /login — the sales register never mounts. (Pre-fix: the protected
   screen mounted and fired its queries.)
2. FULL LOGIN LIFECYCLE: email+password → the OTP six-cell challenge
   (resend countdown live; code read through the authenticated
   GET /api/auth/dev/otp) → session established → the (auth) watcher →
   /home with the shell (store name "Fusion Gadgets", Messages + the real
   11-alerts badge, tab bar + FAB).
3. MID-FLIGHT EXPIRY: from the mounted /home, ALL sessions revoked
   SERVER-SIDE (logout-all fired as a raw fetch — the client still holds
   its now-dead cookie, exactly a mid-flight revocation/expiry); tapping
   Sales → the 401 burst publishes session-expired → exactly ONE
   coalesced recheck (the network log shows a single /api/auth/session
   probe for the whole burst) → the gate redirects to /login. No loop
   (the URL settles at /login), no duplicate requests.
4. NAVIGATION STATE CLEARED: re-login after the expiry lands on /home —
   the dead /sales is NOT resurrected (the group unmount destroyed the
   Tabs state). Protected caches/artifacts clear on the identity → null
   transition per the provider contract.
5. PROFILE GATE E2E: display_name nulled in the TEST DB (was "Test
   Owner"; id 8c947cc1…, restored after) → page reload → the re-resolved
   session routes /home → /profile-setup (the new surface, NO app shell)
   → "Test Owner" submitted → PUT /api/auth/profile 200 → the guard
   routes back to /home with the shell; DB verified restored.
6. CONSOLE/ERRORS: zero page errors, zero React warnings through the
   entire flow — the hooks-order violation is gone by construction.
- Local gates: typecheck:mobile 0 errors; expo export PASS (the
  /profile-setup route in the exported bundle); typecheck:core 0;
  test:core 312 PASS; typecheck:web 0; test:web 58 files / 549 PASS
  unchanged.

#### Delivery
- Commit 47cc7b8 (this entry): pushed to origin/main; Web CI run #19
  COMPLETED SUCCESS (typecheck web/core/mobile, 549 web tests, 312 core
  tests, the Vite build and the Expo web export all green remotely).

#### Next actions
- The rendered smoke of the 7b–8a surfaces (messaging, alerts, settings,
  users, profile, documents) at phone viewports.
- Android native compilation CI (§87); the remaining §80 matrix
  scenarios; independent review (§84); release v2.1.0 preparation.

### 2026-12-10 — Batch 8b: the sale-detail action surface completed — the rendered smoke's real parity findings fixed (edit, cancel, delete, payment reminders)

#### Status
VERIFIED (the rendered smoke at 393×852 + every action E2E live; remote CI
after push)

#### The rendered smoke (§79 viewports — the 7b–8a surfaces, all LIVE)
- MESSAGES (/messages): the overview counters, the truthful Delivery
  health (the missing Meta env vars listed; "Not configured"), message
  processing Running, Send payment details, the history register with all
  seven status filters, the honest empty state.
- ALERTS (/alerts): 11 active grouped exactly as the web (overdue
  payables 3 · ₹54,500 / security 3 / receivables 2 · ₹32,998 /
  integration 1 / unconverted quotations 2 · ₹62,399); drilled into a
  group: the real rows with View bill / Acknowledge / Dismiss.
- SETTINGS (/settings): the real business profile (Fusion Gadgets,
  phone, email, address, GSTIN), all five AUTO_SEND switches, payment
  details (UPI/QR honestly Not set), the Administration → Users entry.
- USERS (/settings/users): the two real accounts (Setup pending / Ready
  with last-seen), Add user, the eligibility-gated Manage sheet (Change
  role, Resend setup email, Remove; role control disabled for the
  setup-pending user with the honest note).
- PROFILE (/profile): account (name, verified email + Change, phone),
  security (password change, signed-in devices…).
- DOCUMENTS: the sale-detail Document section — Preview exercised LIVE:
  the artifact-frame dialog embedding the REAL backend-rendered
  SAL-2026-27-0004.pdf (the browser viewer inside the blob iframe).

#### THE REAL PARITY FINDING (the smoke's purpose served)
The sale detail still carried the representative slice's three honest
"Next batch" placeholder rows — Edit invoice, Cancel invoice, Payment
reminders — while the web sidebar ships all of them for real (+ the
server-gated Delete Permanently). Implemented to completion:

#### Changes completed
- features/sales/api.ts: the sale EDIT VIEW read (useSaleEditView over
  GET /api/sales/{id}/edit, the ['sale-edit', id] cache family — the web
  binding's identity; registered in the session provider's
  PROTECTED_QUERY_PREFIXES as user-scoped).
- features/sales/mutations.ts: updateSale (PUT — the canonical atomic
  edit: prices, date, discount), cancelSale (POST /cancel → the resold
  trade-in list), deleteSale (the guarded hard DELETE),
  createTradeInPurchaseBill (POST /api/purchases/recovery-bills — the
  resold recovery), all over the shared core contracts.
- NEW /sales/[id]/edit (route + features/sales/editor/SaleEditScreen):
  the web EditSalePage mirror — date + discount + per-item sold prices
  editable, trade-ins read-only, the provisional math (subtotal /
  trade-in credit / new final total / already received / new due), the
  isBelowPaid save guard with the same constraint copy, the historical-FY
  read-only presentation (the backend re-validates authoritatively),
  unsaved-change protection on back (usePreventRemove), the success
  replace-to-detail navigation.
- NEW features/sales/ReminderSheet: the web ReminderDialog mirror — the
  explicit state summary (configured/enabled/fully paid/cancelled/limit
  reached/next run/last reminder/retrying/failed), enable + frequency
  (1–365) + max (1–50) with the same validation copy, Save → PUT (the
  query-keyed read refreshes in place after the save), Send Now → the
  durable send-now intent through the SAME manual-send behavior layer
  (queue creation never presented as success).
- SaleDetailScreen: the placeholder rows replaced by the REAL action
  rows (the §23 pressable-row geometry) — Payment reminders always
  reachable; Edit + Cancel gated on the working year and not-cancelled
  (the web sidebar's contract); Delete additionally on paid==0,
  allInStock and the server's own actions.delete; the cancel confirm
  with the exact effects list (restock / payment reversal / trade-ins /
  bill preserved), the post-cancel Action Required banner for RESOLD
  trade-ins with the per-device Create Purchase Bill recovery; the
  delete confirm with the replace-to-register navigation.

#### Live verification (every action E2E, the export served on :8082 →
the local Go server on :3001, the isolated TEST Supabase)
- REMINDERS: sheet honest-unconfigured state → Save (PUT 200) → the
  state summary now renders Delivered 0 of 3 + the next scheduled
  reminder; max changed to 5 → Save → the summary refreshes IN PLACE
  ("of 5"); disabled + Save → "Reminders are currently disabled" (the
  baseline invoice left clean/disabled).
- EDIT: /sales/[id]/edit loads the real editable representation (the
  Galaxy M14 row, base price, sold price), discount 500 → the live
  provisional totals (final ₹11,499 / due ₹9,499 — the paid ₹2,000
  honored), Save → PUT 200 → the invalidation refetches → the detail
  shows the server-recomputed ₹11,499/₹9,499 → restored to 0 (₹11,999/
  ₹9,999 — the seeded baseline intact).
- CANCEL: a throwaway sale created through the app (Aman Khan + the
  OnePlus Nord CE 3, SAL-2026-27-0005), then Cancel → the confirm with
  the truthful effects → POST /cancel 200 → the cancelled banner +
  Cancelled badge → Edit/Cancel rows now hidden (the web's cancelled
  contract), Payment reminders still reachable, and the Nord CE 3 back
  in the stock register.
- Zero page errors / zero console warnings through all flows.
- Local gates: typecheck:mobile 0; expo export PASS; test:core 23/312;
  typecheck:web 0; test:web 58/549 unchanged.

#### Delivery
- Commit after this entry; SHA + CI recorded next.

#### Next actions
- Android native compilation CI (§87); the remaining §80 matrix
  scenarios (the financial cross-device verification); independent
  review (§84); release v2.1.0 preparation (§86–93).

### 2026-12-10 — Milestone: the Android native compilation CI (§87) landed — android-ci.yml

#### Status
DELIVERED (workflow committed; the first remote run is the gate itself)

#### Changes completed
- .github/workflows/android-ci.yml — the repository-controlled native
  Android compilation gate the plan promised (§30/§81/§87):
  - `expo prebuild --platform android --no-install` regenerates the
    android project FRESH from the TypeScript tree every run (the
    native dirs stay uncommitted — mobile/.gitignore owns them), then
    Gradle assembles the debug APK: a REAL native compile of every
    native module (expo-modules-core, RN 0.88, gesture-handler,
    screens, safe-area-context, react-native-svg) + the Metro JS bundle.
  - Toolchain: Temurin 21 + android-actions/setup-android@v3 (licenses
    accepted; gradle auto-installs the exact platform the template
    requests); Gradle caches keyed on bun.lock + the mobile manifest.
  - Deliberately UNSIGNED — this gate proves compilation, not
    distribution; the SIGNED release build (AAB + the operator
    keystore) stays the release pipeline's scope (§86–93). The debug
    APK uploads as a 14-day workflow artifact only.
  - The same mobile-relevant path filter as web-ci.yml; server stays in
    server-ci.yml; the Windows installer stays tag-gated.

#### Verification
- YAML parses; the FIRST remote run IS the verification (this sandbox
  has no JDK/Android SDK — recorded as the explicit plan since the
  mobile foundation batch). The run's outcome + any toolchain iteration
  records next.

#### Delivery
- Commit after this entry; the run result records next.

#### Next actions
- Watch the first android-ci run; iterate the toolchain if it fails.
- The remaining §80 matrix scenarios (the financial cross-device
  verification); independent review (§84); release v2.1.0 (§86–93).

### 2026-12-10 — Android CI run #1: root cause identified and corrected (setup-android v3 → v4)

#### Status
CORRECTED (workflow fix committed; the next remote run is the gate)

#### Actual failure evidence (run 48488443763, job 148953080888)
- The run failed at the "Set up Android SDK" step (every later step
  skipped — no prebuild, no Gradle compile happened yet).
- The log: licenses accepted, then
  `[command]/usr/local/lib/android/sdk/cmdline-tools/16.0/bin/sdkmanager tools`
  → `Warning: Failed to find package 'tools'` → sdkmanager exit code 1 →
  the action fails.
- ROOT CAUSE (verified against the upstream action sources, not guessed):
  the floating `android-actions/setup-android@v3` tag resolves to v3.2.2,
  whose `packages` input DEFAULTS TO `'tools platform-tools'` — and Google
  no longer serves the legacy `tools` SDK package (superseded by
  cmdline-tools, which the action itself installs). Requesting it now
  FAILS the whole step. Confirmed by fetching v3.2.2's action.yml
  (`default: 'tools platform-tools'`) and src/main.ts, and v4.0.4's
  sources: v4 defaults to `'platform-tools'` and explicitly FILTERS any
  requested `tools` package out with a warning instead of failing
  (upstream README section "The deprecated `tools` package").

#### Correction
- .github/workflows/android-ci.yml: `Set up Android SDK` upgraded from
  `android-actions/setup-android@v3` to `@v4`, with the root cause and
  the run/job evidence recorded in the workflow comment. No verification
  weakened, no steps skipped, no speculative dependency changes — the
  documented upstream fix for the exact observed signature. Everything
  else in the workflow is unchanged; the first run to reach prebuild +
  Gradle will now exercise them for real.

#### Next actions
- Push this fix; watch Android CI run #2 through the prebuild/Gradle
  steps (first-time native compile — iterate any further findings).
- In parallel: finish the purchase-correction batch (the uncommitted
  backend FY fix + contract corrections + regression tests), verify and
  deliver it.

### 2026-12-10 — The purchase-correction batch completed: the FY-resolution fix, the authoritative detail contract, the capability-gated pay action — permanent regressions + full live verification

#### Status
VERIFIED (backend suite + full local gates + the LIVE Expo-browser E2E of
every corrected surface; remote CI after push)

#### The interrupted corrections (recovered from the working tree, completed)
The previous session left four uncommitted files mid-verification; their
content was preserved exactly, the whitespace damage the interrupted editor
left across the two Go files (tabs flattened to 8-space runs — a gofmt
violation) was repaired with gofmt, and each correction was then verified
across every consumer:

1. BACKEND FY-RESOLUTION DEFECT (server/internal/domain/purchases/service.go,
   the ONE content line): the creation payment split's payments_out insert
   used the raw `input.FinancialYearID` — while every other site used the
   RESOLVED `fyID` (explicit intent when supplied, else the server-resolved
   open year). The mobile creation path deliberately omits financial_year_id
   (the backend resolves the single open year), so any partially-paid
   creation from the mobile app inserted an empty string as a uuid → the
   insert failed → the WHOLE transaction rolled back → purchase creation
   with a payment was impossible from the mobile app. Fixed to `fyID`.
2. SHARED PURCHASE-DETAIL CONTRACT (packages/core purchases/contracts.ts):
   PurchaseDetail now mirrors the ACTUAL backend response — the compact
   purchases.PurchaseView: `items` is the line-item COUNT (a number —
   never an array; the old contract declared an array of per-line device
   rows the endpoint never returns), plus the authoritative `actions`
   capability object, the record's `fy` context; the never-returned `store`
   row dropped. Authority established against the Go PurchaseView struct,
   the handler's WriteJSON, and the FYContext wire shape — not guesswork.
3. MOBILE DETAIL PRESENTATION (PurchaseDetailScreen): the item card now
   presents the COUNT honestly ("Items · 1", "1 phone on this bill — the
   recorded lines and their costs are on the bill PDF", exactly the web
   workspace's PDF-first presentation) instead of mapping a nonexistent
   array into a false "No devices recorded" empty state.
4. PAY ELIGIBILITY (PurchaseDetailScreen): the Pay Party row is now gated
   by the AUTHORITATIVE backend capability `detail.actions.pay` (server-
   computed from record/FY/payment state) on top of the local due>0 and
   not-cancelled checks — the sales screen's discipline, mirrored. The
   payment-context contract stays the authoritative gate inside the sheet.

#### Permanent regressions (the authoritative contract, not edited expectations)
- Go: TestPurchasesCreateResolvedFYPaymentSplit — creates a bill WITHOUT
  FinancialYearID (the exact defect path) and a ₹4,000 payment split on a
  ₹10,000 bill; asserts the bill, the payments_out row AND the ledger row
  all carry the RESOLVED open-year id (pre-fix the creation failed
  outright); then asserts the marshalled WIRE SHAPE of the detail: `items`
  unmarshals as a NUMBER (an array fails the assertion — the exact
  contract-mismatch regression), `actions` {pay,payments} both true for an
  active due-carrying bill in an open-FY world, `fy.id` = the resolved
  year, `document` key present. The count is cross-checked against
  purchase_rows in the DB.
- Core contracts test: PurchaseDetail fixture now the compact shape (items
  a number, actions, fy) with the authority documented.
- Full purchases package re-run: ok 255.3s (all pre-existing flows green).

#### Live verification (the export served on :8082 → the local Go server on
:3001, the isolated TEST Supabase; 393×852)
- BUILD-CONFIG CORRECTION (found while serving the export): app.json
  web.output was the template leftover "server" — the mobile app has NO
  api routes and NO server components (grep-verified), so the SSR render
  bundle had zero consumers while making the browser target unhostable
  (no index.html; deep links require a custom SSR host). Corrected to
  "static" — the pure client-side SPA export (per-route SSG shells), the
  same hosting model as the verified web workspace. The export gate
  re-passed; the Android target is unaffected (web-only key).
- DETAIL RENDER: PUR-2026-27-0004 renders the corrected surface — Items · 1,
  the honest count note, Pay Party visible (actions.pay true for the
  ₹6,000-due active bill), the payments history with per-payment Send
  Receipt, the document version.
- PAY E2E: Pay Party sheet (amount prefilled ₹6,000, the payment-context
  gate) → ₹1,000 from Cash → POST /payments 200 → DB: paid 3,000→4,000,
  due 6,000→5,000, a new payments_out row → the detail refreshes to
  ₹4,000/₹5,000 with BOTH payment rows listed.
- CREATION E2E (THE defect scenario): New Purchase → Galaxy Traders, one
  Type-B phone (Regression Test One, IMEI …90123, ₹10,000 cost/₹13,000
  MRP), Paid Now ₹4,000 from Cash, financial_year_id deliberately omitted
  by the mobile payload (the new architecture) → POST /api/purchases
  **201** → navigated to PUR-2026-27-0005 → Total ₹10,000 / Paid ₹4,000 /
  Due ₹6,000 / Items · 1. DB cross-check: the bill, the payments_out row
  AND the creation-split ledger row all carry the RESOLVED open-year id
  (9e75a965…). Pre-fix this exact request failed and rolled back.
- CLEANUP DISCIPLINE: both E2E records removed through the documented
  maintenance path (message_jobs → account_transactions → payments_out →
  purchase_items → purchases → the Type-B device → FY counter convergence
  → the overdue-payable/old_inventory/trade-in alerts resolved); the
  authoritative seed invariants re-verified ALL ZERO afterwards (badSales,
  badPurchases arithmetic+trail, unpaired payments_out ledger backing,
  payment FY attribution).

#### Consumers audited
- web PurchaseDetailPage: consumes only purchase + document (the PDF-first
  workspace) — unaffected by the contract correction (typecheck + the full
  549-test suite prove it).
- web types barrel, router, pending-state test: type-level only, unaffected.
- mobile api.ts: a typed pass-through; its stale "line items with their
  inventory embeds" doc comment corrected to the compact-view contract.
- The register list `items` usages are the PAGINATED PurchaseRow arrays —
  a different type, correctly consumed.

#### Local gates (re-executed after the batch)
- Go build ./... + go vet + gofmt: clean. Purchases package: ok 255.3s.
- typecheck web + core + mobile: 0 errors.
- test:core 23 files / 312 PASS; test:web 58 files / 549 PASS; build:web
  PASS; expo export --platform web PASS (static mode).

#### Delivery
- Commits after this entry; SHAs + remote CI recorded next.

#### Next actions
- Watch Android CI run #2 (SDK setup + prebuild already GREEN; the first
  real Gradle assembleDebug in progress at check time).
- Continue the §80 cross-device verification matrix (account-funds scenario
  next), then the independent review (§84) and the v2.1.0 release track.

### 2026-12-10 — Remote CI green on the purchase batch (Server + Web); the §80 account-funds scenario verified LIVE cross-device

#### Remote CI (actual results)
- `ef0e915`: **Server CI success** — the full canonical gate against CI's
  disposable LOCAL postgres, INCLUDING the new
  TestPurchasesCreateResolvedFYPaymentSplit regression (the defect path +
  the wire-shape assertions) and the corrected service.go.
- `ef0e915`: **Web CI success** — web typecheck + 549 tests, core 312
  tests, the Vite build, the mobile typecheck and the Expo web export
  under the CORRECTED static output mode — all green remotely.
- Android CI on `ef0e915` and the `92e6287` run: both still in progress
  (the first real Gradle assembleDebug — first-time dependency download
  on fresh runners; recorded when they complete).

#### §80 scenario: ACCOUNT FUNDS (add / transfer / balances / history) — LIVE
- MOBILE ADD FUNDS: ₹5,000 → Cash → POST /api/accounts/add-funds **201** →
  the FY balance card updates live (₹24,200 → ₹29,200); the DB ledger
  gains exactly one add_funds credit row.
- MOBILE TRANSFER: ₹2,000 Cash → HDFC Current Account → POST
  /api/accounts/transfer-funds **201** → BOTH legs recorded (transfer
  debit on Cash, credit on HDFC); the summary refetch fires after the
  mutation (network-verified) — Cash ₹29,200 → ₹27,200, HDFC
  ₹4,94,896 → ₹4,96,896 after reload.
- MOBILE HISTORY: the Cash history lists every effect with the correct
  direction — Funds Added +₹5,000 CR, Transfer Out −₹2,000 DR, the
  pre-existing rows below.
- WEB PARITY (the production web build served on :8083 against the same
  backend, operator viewport): the accounts page shows the SAME FY
  balances (Cash 27,200.00 / HDFC 4,96,896.00) and the SAME history rows
  (Sale Payment +2,000 CR / Transfer Out 2,000 DR / Funds Added 5,000 CR
  / Purchase Payment 3,000 DR) — cell-for-cell parity.
- CLEANUP: the three E2E ledger rows removed through the maintenance
  path; the seeded balances restored exactly (Cash 48,400 all-time,
  HDFC 9,61,394, 27 ledger rows); all four authoritative invariants
  re-verified ZERO afterwards.

#### Next actions
- Continue the §80 matrix: inventory edit/stock ops, party create/edit +
  outstanding position, proforma create → convert, exchange/trade-in
  virtual acquisition, historical-FY read-only semantics, document
  version continuity — each mobile E2E → SQL → web parity.
- Watch the Android Gradle runs to completion; iterate any failure.

### 2026-12-10 — Android CI run #2: root cause = runner disk exhaustion mid-native-compile; the workflow hardened (disk headroom + the device ABI)

#### Actual failure evidence (run 48492313904, job 148965958017)
- The v4 SDK fix WORKED: Set up Android SDK ✓, Cache Gradle ✓, and — for the
  first time — "Generate the android project (prebuild)" ✓ and the real
  Gradle assembleDebug RAN: Gradle 9.4.1, the AGP auto-install of NDK
  27.1.12297006 + CMake 3.22.1 (licenses accepted), ~35 minutes of REAL
  native compilation (expo-modules-core, RN 0.88, reanimated 4.8.1 +
  worklets — expo-router's drawer-layout dependency, gesture-handler,
  screens, safe-area-context, svg), the CXX ninja builds at [7/76]…
- ROOT CAUSE of the failure: `java.io.IOException: No space left on
  device` — the runner disk exhausted during the LibraryJniLibs copy and
  the four-ABI native compile. Both logged failures share this one cause.

#### Correction (android-ci.yml)
- NEW "Free runner disk space" step before prebuild: removes the
  preinstalled emulator system images, the preinstalled emulator binary,
  the preinstalled NDK/CMake (the build auto-installs its own exact
  pinned versions — proven in run #2), and the runner's unused language
  toolchains (.NET, GHC, boost) — the standard headroom recovery for a
  native-compile gate; verification unchanged.
- The debug gate now scopes `reactNativeArchitectures=arm64-v8a` (the
  ABI class of every physical Android device the app targets; the
  template default compiled all four ABIs — 4× the C++ work that helped
  exhaust the disk). Every native module still compiles for real; the
  SIGNED release pipeline (§86–93) builds the full ABI set for the AAB.

#### Next actions
- Push; the next android-ci run exercises the fix (the in-progress
  ef0e915 run predates it and is expected to hit the same disk wall).

### 2026-12-10 — §80 scenario INVENTORY EDIT: the mobile device detail + edit surface implemented to completion (a real parity gap the rendered verification caught) and verified LIVE

#### The parity finding
The §80 rendered verification pressed a register row and found the
device detail sheet still the honest placeholder ("Device details open
in the next implementation batch") — while the web ships the full
View/Edit modal. The parity matrix requires add/edit + stock operations
on mobile. Implemented to completion at the proper boundaries:

#### Changes completed
- mobile inventory/api.ts: updateInventoryItem — the PUT binding over
  the core inventoryItemPath (the web binding's exact twin).
- NEW mobile/features/inventory/InventoryDetailSheet.tsx — the web
  View/Edit modal mirrored: VIEW (identity + status badge, specs,
  source, the two recorded prices); EDIT (the web contract exactly:
  a SOLD device's identity fields LOCKED with the web's explanatory
  note; an in-stock device edits all seven fields; the duplicate-IMEI
  pre-check runs only when the IMEI changed, excluding the row itself;
  the historical read-only context hides Edit — the register's FY filter
  echo, the same authority as the web's useHistoricalFY; validation
  composes the ONE core inventory form validator).
- InventoryRegisterScreen: the placeholder replaced by the real sheet
  (readOnly passed from the filter echo).

#### Live verification (393×852, the export on :8082 → :3001)
- VIEW: OnePlus Nord CE 3 — identity, IMEI, specs, the In Stock badge,
  source Purchase, prices ₹15,999/₹18,999 rendered.
- EDIT E2E: selling price 18,999 → 19,499 → PUT /api/inventory/{id}
  **200** → DB row verified (base_selling_price 19499, identity and
  status untouched) → the sheet returns to VIEW with "Item updated." →
  WEB PARITY: the web view modal (on :8083, the production build against
  the same backend) shows Selling price ₹19,499.00 — the same value the
  mobile edit wrote.
- SOLD LOCK: Samsung Galaxy S23 FE (sold) → Edit shows the web's exact
  lock note; the five identity inputs are readOnly (DOM-verified),
  only the two price inputs remain editable.
- Basline restored through the same verified API path (price back to
  ₹18,999, PUT 200, DB re-verified).

#### Delivery
- Commit after this entry; SHAs + remote CI recorded next.

### 2026-12-10 — Session boundary: sandbox recycle LOST the local repository; remote verified green; state rebuilt (B-2 recorded)

#### Status
IN PROGRESS — state recovery complete; the interrupted corrections
re-implemented on a fresh clone of origin/main (e31bb2d).

#### What actually happened (evidence, not assumption)
- This session began in ANOTHER recycled sandbox. The local repository at
  `/home/z/my-project/fusion-one` was GONE (the directory exists but is
  empty; the boot-time pfs-topup restored only the 750 sandbox-manifest
  files — repo.tar survived as the flat git-archive snapshot of `8307f2f`,
  and the persistence-root tree copies are STALE at earlier states).
  NOTHING with .git survived.
- Remote reconciliation (the authoritative source): origin/main HEAD =
  `e31bb2d` (the inventory detail/edit batch), ALL prior milestone commits
  present and pushed; CI at e31bb2d: Web CI #22 SUCCESS, Android CI #5
  SUCCESS, Server CI green; zero queued/running runs at session start.
- CONSEQUENCE (recorded honestly): the previous session's COMPLETED but
  UNPUSHED work — the Proforma shared-contract correction, the party
  address-clearing fix, their live-verification evidence and their
  journal entries — was LOST with the local clone. Only fragments
  survived in sandbox tool-results and the two TEST-DB cleanup scripts
  (proforma E2E records PI-2026-27-0002/0003 + SAL-2026-27-0004 prove the
  mobile create/void/convert flows ran live before the loss). This
  session RE-IMPLEMENTED both corrections from code-level analysis of
  the pushed tree; nothing is claimed from the lost session that this
  tree cannot prove.

#### B-2 (BLOCKER, external, NEW): the TEST Supabase project is GONE
- `egdrnhtmclvhsfjv.supabase.co` (the isolated TEST project) returns
  NXDOMAIN from public DNS (8.8.8.8), and the session pooler answers
  "tenant/user postgres.egdrnhtmclvhsfjv not found" (FATAL XX000).
- The old LIVE-VM project `hahrncmeccjaxekydpsn` (us-west-2) is ALSO
  NXDOMAIN; the production-reference Mumbai project still resolves.
  The LIVE VM backend origin `one-backend.fusiongadgets.in` is DOWN
  (Cloudflare 530, error 1033 — tunnel offline), while the production
  backend `fusionone-backend.fusiongadgets.in` is ALIVE (401 without a
  session, as expected).
- CONSEQUENCE: every DB-backed verification path (the Go integration
  suites against TEST, the live E2E scenarios, the TEST baseline
  fixtures) is BLOCKED from this sandbox. Local Go verification ran the
  DB-free gates (gofmt/build/vet); the DB-backed suites re-gate through
  server-ci's disposable LOCAL postgres on push. OPERATOR ACTION
  REQUIRED: restore or re-provision the isolated TEST Supabase project
  (and update DEV_CREDENTIALS.md verbatim blocks) — no synthetic
  substitute will be invented.

#### Environment rebuilt
- Fresh clone at `/home/z/my-project/fusion-one` (identity
  developerasaad <developer.asaad@gmail.com>); askpass PAT re-verified
  (HTTP 200 on api.github.com; repo reachable).
- `server/.env` + `database/tools/.env` recreated verbatim from
  DEV_CREDENTIALS.md (R2 pair = the 2026-12-10 rotated keys; the
  2026-11-07 pair is recorded DEAD). Go 1.27.4 reinstalled to
  `.toolchain/` (sha256-verified). `bun install` 1815 packages.
- The TEST DB baseline invariants could NOT be re-verified (B-2); the
  last verified state remains the restored-seed documented in the
  cleanup scripts (ledger 24, Cash 48,400 / HDFC 9,61,394, open-FY
  counters 3/3/1).

### 2026-12-10 — The Proforma compact/edit-view contract correction RE-IMPLEMENTED (the interrupted fix, rebuilt from the pushed tree)

#### The defect (re-derived from code, matching the interrupted session's finding)
The shared proformas contract declared ONE shape for BOTH backend views:
`ProformaDetailResponse` claimed full `items`/`trade_ins` arrays plus a
`store` row, and `ProformaEditView` aliased it ("byte-identical wire
shape"). The ACTUAL backend (server/internal/domain/sales/proformas.go,
routes in http.go): GET /api/proformas/{id} = `ProformaView`
`{proforma, counts:{items,trade_ins}, actions:{convert,edit,void},
converted_sale, fy, document}` (counts + authoritative capabilities — NO
per-line rows, NO store); GET /api/proformas/{id}/edit =
`ProformaEditView` `{proforma, items, trade_ins, fy}` (the editable
representation — no counts/actions/document). Consequences in the pushed
tree: the web detail page CRASHED mounting ConvertProformaDialog
(`detail.items.map` on undefined), the mobile detail showed a FALSE
"No items quoted.", the mobile convert screen crashed the same way, and
the WEB EDITOR SEEDED FROM THE COMPACT DETAIL (`useProformaDetail`) —
`toDrafts(undefined)` → an EMPTY draft that wholesale-replaced the
recorded lines on save (the data-loss path).

#### Changes completed (core → web → mobile, mirroring the verified
sales 46c3364 / purchases ef0e915 discipline)
- packages/core proformas contracts: `ProformaDetail`/`ProformaDetailResponse`
  now the COMPACT view (counts + actions + convertedSale + fy + document);
  NEW REAL `ProformaEditViewResponse` + normalized `ProformaEditable`
  (items + tradeIns + fy); NEW `proformaEditViewFromBody`;
  `proformaDetailFromBody` compact-only; `ProformaActions`
  (convert/edit/void) + `ProformaCounts` + `ProformaConvertedSaleLink`
  + `ProformaTradeInRow`; the store field REMOVED (the backend never
  sends it on either view); contracts.test.ts fixtures rebuilt to the
  REAL wire shapes with type-level split guards (@ts-expect-error both
  directions) + the data-loss regression (every quoted line and
  proposed trade-in survives the editable normalization).
- web: proformas/api.ts re-bound (detail = compact; useProformaEditView =
  the editable representation); EditProformaPage seeds and saves ONLY
  from the edit view (editorPending gate + handleSave guard — the empty-
  draft PUT is impossible); ProformaDetailPage gates Convert/Edit/Void on
  the AUTHORITATIVE actions (per-action) + renders the honest recorded-
  line counts; ConvertProformaDialog loads the editable representation
  when it OPENS (action-scoped), renders loading/error states, and its
  form seeds from the loaded lines.
- mobile: api.ts re-bound identically; ProformaDetailScreen renders the
  honest counts + actions-gated lifecycle (per-action disabled); the
  conversion screen consumes useProformaEditView (its outer gate keeps
  the active-status guard); the edit route already consumed the edit
  view and now benefits from the corrected types.
- web tests: editorPendingStates (the mock exposes ONLY the edit-view
  hook — a regression to the compact detail fails the import loudly) +
  the re-seed test now proves BOTH recorded lines and the trade-in
  survive; tradeInDialogsNoDocument re-fixtureed for the split; the
  pending-state test asserts the gated, unactionable draft.

#### Verification (local, this sandbox)
- typecheck: core 0 / web 0 / mobile 0 errors.
- tests: core 23 files / 315 PASS (312 → 315: the new proforma
  contract regressions); web 58 files / 550 PASS (549 → 550).
- build:web PASS (6.45s); Expo web export PASS (all routes, incl.
  /proformas/[id]/edit + convert).
- web ESLint: exactly the documented pre-existing baseline (1 error +
  31 warnings) — no new issues.
- Go (DB-free local gates): gofmt clean, go build OK, go vet OK. The
  DB-backed suites are BLOCKED locally (B-2) and re-gate through
  server-ci's disposable local postgres on push — one run, no
  duplicates.

### 2026-12-10 — The party address explicit-clear fix (the interrupted fix, rebuilt) + the §80 note

#### The defect (re-derived from code)
The Go parties.Update gave the PHONE explicit-clear semantics (an empty
string clears to NULL) but NOT the address: `trimToNil` collapsed an
explicit blank to nil, and nil meant "unchanged" — so the edit form's
blank address field (the web/mobile forms sent `address: null`) could
NEVER remove a stored address; the clear silently failed while the form
reported success. The asymmetry contradicted the contract's own
"null address for 'no address'" documentation.

#### Changes completed
- server/internal/domain/parties/service.go: the address patch gained
  the phone's exact three-state semantics (nil → unchanged; empty →
  clear to NULL; value → trimmed set), with an explicit
  `address = NULL` SET branch (a COALESCE patch cannot express a clear).
- Go regression: TestPartyCrudAndSearch step 6b — nil keeps "12 Test
  Lane", empty clears to NULL, "  45 New Road  " trims to "45 New Road",
  and the absent field stays unchanged.
- web PartyFormModal + mobile PartyFormSheet: the trimmed address
  string now travels ALWAYS (empty = the explicit clear; create keeps
  trimToNil → NULL). The core PartyInput contract comment documents the
  semantics.
- The §80 party scenario (party create/edit + outstanding position)
  was live-verified by the interrupted session on the then-working TEST
  DB; with B-2 the re-verification is deferred and the fix is gated by
  the Go regression + server-ci.

#### Delivery
- Commit immediately after these entries; SHA + the single remote
  verification run recorded next. CI queue inspected BEFORE push: zero
  queued/running runs — one push, one run per workflow (web-ci on
  web/packages paths; android-ci on mobile/packages paths; server-ci on
  the server path), no duplicates.

### 2026-12-10 — Delivery recorded: the contract-correction batch is REMOTELY GREEN (c4f20ea)

#### Delivery
- Commit `c4f20ea` — "fix(contracts): the proforma compact/edit-view
  split + the party address explicit clear" (author developerasaad
  <developer.asaad@gmail.com>; 17 files, +816/−345; clean tree after).
- Remote CI (the single verification set, auto-triggered by the one push,
  zero duplicates):
  - **Web CI #23 SUCCESS** — web typecheck + 58 files / 550 tests, core
    23 files / 315 tests, the Vite production build, the mobile typecheck
    and the Expo web export, all green at the pushed revision.
  - **Server CI #17 SUCCESS** — the full canonical gate against CI's
    disposable LOCAL postgres, INCLUDING the corrected parties.Update and
    the NEW step-6b explicit-clear regression, plus the whole DB-backed
    suite (the proformas compact/edit views unchanged server-side —
    verified by the existing sales/proformas integration coverage).
  - **Android CI #6 SUCCESS** — the final run of the debug-variant compile
    gate (the release-variant correction lands in the next batch).

### 2026-12-10 — The CRITICAL Android startup correction: root cause, app-level hardening, pure-white branding, and the native runtime smoke gate

#### The root cause (from code + the run-5 artifact, matching the operator's device evidence)
The Android CI gate built `assembleDebug` — a debug-variant APK does NOT
embed the JavaScript bundle: RN debug builds load their code from a Metro
dev server (localhost:8081). On the operator's physical device there is no
dev server, so the application never executed a single line of JS: the
native activity never drew a frame and the Android 12+ system splash
stayed on screen forever. Compilation success + a green Expo web export
proved nothing about native runtime — exactly the operator's finding.

#### Changes completed
- android-ci.yml — the compile gate now builds the STANDALONE release
  variant (`assembleRelease`, Hermes bundle EMBEDDED, arm64-v8a) signed
  with a generated throwaway CI debug keystore so the artifact installs
  on a device, plus an explicit assert that `index.android.bundle` is
  really embedded (the startup-defect regression gate — a debug-variant
  artifact fails the check). The distribution signing remains §86–93's
  release pipeline (the CI keystore is regenerated every run and never
  used for distribution).
- THE STARTUP GATE (mobile/src/app/index.tsx + the root layout): the
  native splash is held by `preventAutoHideAsync` and dismissed exactly
  when the gate first renders a REAL surface; no null renders remain.
  LOADING renders the honest pending surface (pure white + the original
  logo + a plain indicator). A probe TRANSPORT failure with no resolved
  session is INDETERMINATE — the recoverable "Cannot reach FUSION ONE"
  surface (canonical copy + Try Again + Go to Sign In) instead of a
  login form guessing at the session; a transient refetch failure never
  evicts an already-resolved session. A missing/invalid build-time
  EXPO_PUBLIC_API_BASE_URL — previously a module-load throw = the same
  dead-splash defect class — now surfaces the terminal configuration
  screen (the core still fails loudly on every request; no wrong-origin
  risk). Session-provider: the probe error is classified and exposed.
- PURE-WHITE BRANDING (§3–4 of the correction mandate): the splash
  background is #FFFFFF with the ORIGINAL logo (imageWidth 200) — no
  text, no gradient, no decorative shapes, white in both system modes;
  the adaptive-icon layers regenerated: background solid #FFFFFF,
  foreground the original logo composed so the visible mark sits fully
  inside the ~66% mask safe zone (verified numerically: max corner
  distance 128.8 ≤ 142.6), monochrome the mark silhouette only (the
  previous full-square silhouette would have themed as a solid square).
  System-controlled themed-icon tinting remains the OS's (documented, not
  claimed).
- android-smoke.yml (NEW) — the NATIVE RUNTIME gate on an Apple-Silicon
  emulator (arm64 image, hardware acceleration): install the standalone
  APK, launch, and verify with runtime evidence — the login screen
  renders (the REAL production backend answers the probe with 401), no
  fatal native/JS exceptions, OFFLINE (radios off) renders the
  recoverable error surface (never a dead splash), network restored
  recovers to the login screen, and a warm restart repeats the
  lifecycle. Screenshots + logcat uploaded as evidence artifacts.
  Honest scope: the unauthenticated startup lifecycle only (the smoke
  never logs in; authenticated-session flows remain the operator's
  device verification).

#### Local verification (this sandbox — the GLM sandbox cannot run an
emulator, so the web export target carries the same React tree)
- typecheck:mobile 0 errors; Expo web export PASS.
- RENDERED, phone viewport 393×852, the real production backend:
  - trusted origin (localhost:3000, the backend's CORS allows it): the
    session probe gets the REAL 401 → the LOGIN screen renders.
  - dead API base: the probe fails → the RECOVERABLE "Cannot reach
    FUSION ONE" surface renders (Try Again + Go to Sign In).
  - untrusted origin (localhost:8082): the transport failure renders the
    same recoverable error surface; "Go to Sign In" routes to the login
    screen (the corrected gate's indeterminate-session contract — the
    pre-correction build had routed probe failures straight to the
    login form, which cannot know the session state).
- Android CI YAML + the smoke workflow parse; the asset mask geometry
  verified numerically.

#### Delivery
- Commit immediately after this entry; the single push auto-triggers
  Web CI + Android CI + the FIRST Android Startup Smoke run (mobile paths
  on main). Results recorded in the next entry.

#### Next actions
- Watch the smoke run's runtime evidence (install, splash dismissal,
  login render, offline recovery, warm restart).
- Continue the shared-contract audit and the §80 verification matrix
  (DB-backed scenarios remain BLOCKED by B-2 until the TEST Supabase
  project is restored).

### 2026-12-10 — Batch B delivered + the independent review: Android CI standalone build GREEN; the smoke run's two real defects root-caused from logs; review fixes applied

#### Remote CI at `7e94bb2` (the single verification set — one run each)
- **Web CI #24 SUCCESS** — the full web/core/mobile gate at the startup
  correction's revision.
- **Android CI #7 SUCCESS** — THE STANDALONE RELEASE BUILD WORKS: the
  release variant (embedded Hermes bundle, arm64-v8a) compiled, the
  embedded-bundle assert passed, the CI-debug-signed APK uploaded as the
  `fusion-one-android-apk` artifact — the artifact class the operator can
  actually install and launch (the run-5 defect class is structurally
  eliminated from the compile gate).
- **Android Startup Smoke #1 FAILURE** — root cause retrieved from the
  actual job log (not guessed): `Error: Invalid or corrupt jarfile
  …/mobile/android/gradle/wrapper/gradle-wrapper.jar` — on the macOS
  runner the prebuild-generated gradle wrapper jar is corrupt (a
  Bun-isolated-store artifact; the identical linux compile gate builds
  fine). The run never reached its scenarios.

#### The independent review (§84 discipline, fresh-eyes reviewer over the
startup correction): verdict NEEDS-FIXES — one blocking, several
recommendations — ALL applied this entry:
- BLOCKING (the reviewer caught what the green compile gates could not):
  the smoke workflow called the waiter script via a path RELATIVE to
  `working-directory: mobile` — deterministic exit 127 at scenario 1.
  FIXED: the absolute `$GITHUB_WORKSPACE/.github/scripts/…` path.
- The macOS wrapper-jar corruption: FIXED with a validate/repair step
  (verify with `unzip -t`; copy a REAL jar from the dependency tree when
  corrupt — the repair is a no-op on healthy trees).
- Residual splash-forever class: cold-launch via a `fusionone://` DEEP
  LINK never mounted the index gate → no hideAsync → the original defect
  resurrected by another route. FIXED: the dismissal moved into
  RootLayout (mounts for EVERY entry route).
- The failure surface's retry spinner was a dead flag (isLoading is false
  while state stays UNAUTHENTICATED during a retry). FIXED: the provider
  exposes `isProbing` (the query's fetchStatus) and the surface drives
  the spinner from it.
- The misconfiguration screen surfaced the core's `VITE_API_BASE_URL`
  wording on a device build. FIXED: the mobile binding prefixes the
  operator-actionable `EXPO_PUBLIC_API_BASE_URL` sentence (the core's
  full message preserved beneath it).
- Pending-surface logo now renders at the splash's own imageWidth (200) —
  one continuous white frame from splash to surface.
- Scenario 4 renamed to what it actually was; now a GENUINE warm start
  (KEYCODE_HOME + relaunch from the live process). The dead
  clearProtectedCaches stub removed. The reviewer's one PRE-EXISTING
  note (the identityOverride retire-effect race, shared web design, one
  refetch-RTT routing delay, no eviction) is recorded for the next
  contract pass, not this batch.

#### Local verification of the fixes
- typecheck:mobile 0 errors; both workflow YAMLs parse.
- Rendered, 393×852: the offline build's recoverable surface renders;
  Try Again keeps it honest (the refetch fails again); the production
  build renders the login screen on the backend's TRUSTED origin.

#### Shared-contract audit — completed across the remaining domains
- financialyear: MATCHES the Go wire (paths, open/close/readiness bodies,
  the summary map keys, findings, closing record). Two harmless subset
  omissions recorded (sale/purchase/proforma counters on the year row;
  `synthesized` on the close response) — no consumer reads them.
- dashboard: MATCHES (payment_overview verified field-for-field incl. the
  camelCase zeroPayable count; the section contracts were corrected
  against the live API in an earlier session).
- accounts: MATCHES (wire shapes align + the §80 account-funds scenario
  was live-verified cross-device on the working TEST DB this morning).
- messaging: MATCHES (batch-7d live verification + request-identity
  tests; the route/permission surface re-checked during the audit).
- The drift-class sweep over ALL core contracts: no remaining compact-view
  array claims — every `items: []` in the shared contracts is either an
  edit view (sales, proformas), a register/paginated list, a picker list,
  or a request body. The audit's target classes (counts-vs-arrays,
  nullable fields, action capabilities, FY metadata, mutation/pagination
  bodies) are CLOSED across all domains.

#### Delivery
- Commit immediately after this entry; the push auto-triggers Web CI +
  Android CI + Android Startup Smoke run #2 (the repaired gate). The
  smoke's runtime evidence recorded in the next entry.

### 2026-12-10 — Smoke run #2's ACTUAL root cause found by local reproduction: the NUL-padded wrapper jar; deterministic wrapper replacement; the baseline lint error retired

#### The evidence chain (log-driven, then REPRODUCED locally)
- Smoke run #2's step-10 failure was NOT the path fix (that gate is fixed)
  but the same "Invalid or corrupt jarfile" — while the run's own
  validation had passed: "gradle wrapper jar OK (58447 bytes)". The jar
  was zip-VALID but java-rejected.
- REPRODUCED IN THIS SANDBOX (linux — the defect is NOT macOS-specific):
  the same prebuild here generates a 47711-byte wrapper jar whose zip
  EOCD sits 1558 bytes before EOF — the tail is pure NUL padding.
  `unzip -t` accepts it; java's strict zip reader rejects it. (The ubuntu
  compile gate's generation happened to produce a clean jar — its runs
  #7/#8 built the full NDK tree successfully.)
- THE FIX (deterministic, runner-independent): both Android workflows now
  REPLACE the prebuild-generated wrapper jar with the KNOWN-GOOD
  executable wrapper shipped inside @react-native/gradle-plugin
  (Main-Class verified; same RN 0.88 toolchain), keeping the
  prebuild-generated gradle-wrapper.properties — the wrapper reads its
  distribution from the adjacent properties file. PROVEN LOCALLY: the
  replaced jar downloaded and launched Gradle 9.4.1 (exactly the pinned
  distribution) in this very sandbox where the generated jar was
  rejected. The earlier lenient `unzip -t` repair is retired.

#### The pre-existing baseline lint error retired (final-cleanup item)
- messagingBack.test.tsx's unused `salesPageMounts` (the documented
  v2.0.13-era baseline error) now carries its intended assertion: Back
  from Messaging to the Sales origin provably REMOUNTS the origin page
  (the mount recorder finally does its job). web ESLint: 0 errors, 31
  pre-existing warnings; the full suite: 58 files / 550 tests PASS.

#### Delivery
- Commit immediately after this entry; the push auto-triggers the next
  Web CI + Android CI + Android Startup Smoke runs (the repaired
  wrapper + path gates). Runtime evidence recorded next.

### 2026-12-10 — Delivery recorded: b35053a remotely green; smoke run #3's ACTUAL root cause from its own uploaded emulator.log — the macOS runner cannot run an emulator at all; the smoke moves to ubuntu+KVM

#### Remote CI at `b35053a` (the wrapper-correction push, reconciled at session start)
- **Web CI #26 SUCCESS** — the full web/core/mobile gate at the wrapper
  correction's revision (web typecheck + tests, core tests, the Vite
  build, the mobile typecheck, the Expo web export).
- **Android CI #9 SUCCESS** — the standalone release compile gate
  (arm64-v8a, embedded-bundle assert) green with the deterministic
  wrapper replacement on the linux runner.
- **Android Startup Smoke #3 CANCELLED** — inspected in full below.

#### Smoke #3: the actual evidence chain (logs + the uploaded artifact, not guesses)
- Steps 1–14 ALL SUCCEEDED: dependencies, prebuild, the wrapper-jar
  replacement (the deterministic fix held on macOS too), keystore,
  `assembleRelease` (18 min, standalone APK with the embedded Hermes
  bundle asserted), and the arm64 emulator image install + AVD creation.
- "Boot the emulator" started 12:36:16 and sat for 47 minutes; the job
  was then cancelled (no actor recorded). The step's own 20-minute
  boot loop never ran.
- The evidence artifact (emulator.log, uploaded by the `if: always()`
  step) holds the root cause:
  `HVF error: HV_UNSUPPORTED / qemu-system-aarch64-headless: failed to
  initialize HVF: Invalid argument / QEMU main loop exits abnormally
  with code 1` — THE EMULATOR PROCESS DIED IMMEDIATELY at launch.
  The runner image is `macos-26-arm64`; GitHub's Apple-Silicon runner
  VMs do not expose nested virtualization (the known
  actions/runner-images#9472 / #9460 / ReactiveCircus#350 defect) —
  the macos runner target itself cannot run an Android emulator, and
  `-accel auto` masked the death.
- The WORKFLOW defect that turned the death into a 47-minute hang:
  `adb wait-for-device` is UNBOUNDED and runs BEFORE the boot loop, and
  the background emulator's exit code is swallowed by `nohup … &` with
  no liveness check — a dead emulator could never fail the step.

#### The correction (android-smoke.yml, rewritten on evidence)
- RUNNER: `ubuntu-latest` with `/dev/kvm` HARDWARE acceleration — the
  only GitHub-hosted runner class that runs Android emulators; a new
  "Assert KVM hardware acceleration" step fails loudly if `/dev/kvm`
  is missing or unwritable (never a silent TCG software-emulation crawl:
  the emulator launches with `-accel on`, which fails fast without KVM).
- The ABI scope is `x86_64` (the EMULATOR's architecture) for the smoke
  artifact; the physical-device arm64 artifact stays the compile gate's
  uploaded APK. Both variants carry the IDENTICAL embedded Hermes
  bundle, and the embedded-bundle assert in both gates keeps the
  dead-splash defect class out of every artifact. Scope documented in
  the workflow header.
- The disk-headroom + Gradle-cache steps copied from the compile gate
  (the same steps that made android-ci.yml green on ubuntu in runs
  #5–#9).
- The BOOT STEP is now bounded and liveness-checked end to end: the
  emulator PID is captured and proven alive 15s after launch; every
  wait is bounded (`timeout 120 adb wait-for-device`, the 90×10s boot
  loop); a dead emulator dumps its log and fails the step in seconds;
  a step-level `timeout-minutes: 30` bounds the whole boot. The
  run-3 hang class is structurally impossible.
- All runtime scenarios are unchanged (install; cold launch →
  "Sign in to access your business."; the fatal-exception logcat
  asserts; offline → "Cannot reach FUSION ONE"; restore → recovery;
  warm restart) — and both expected texts were re-verified against the
  real surfaces in the tree (login.tsx:116 / StartupSurfaces.tsx:76).
- Local verification: the YAML parses (24 steps); the
  `system-images;android-36;google_apis;x86_64` package confirmed as a
  real current SDK package; the ubuntu compile path is already
  CI-proven.

#### The approved branding, re-verified numerically in the tree (this session)
- android-icon-background.png: 432×432, ONE uniform color — 186,624
  pixels of pure `#FFFFFF` (getcolors/extrema assert).
- android-icon-foreground.png: the mark's max corner distance 127.3/216
  units — inside the ~66% adaptive-icon safe zone (≤ 142.6) at every
  mask corner; monochrome transparent outside the mark; logo.png the
  ORIGINAL 256×256 mark, proportions preserved. The splash plugin
  config re-read: `backgroundColor: "#FFFFFF"`, the original logo,
  `imageWidth: 200`, `userInterfaceStyle: "light"` — white in both
  system modes by the app's own lock.

#### B-2 RESOLVED (external, observed from the sandbox): the TEST Supabase project is BACK
- `egdrnhtmclvhsfjvhyam.supabase.co` resolves again (NXDOMAIN in the
  previous session); the pooler answers TCP; the read-only baseline
  checks pass: sales=9 purchases=8 proformas=2 payIn=12 payOut=5,
  migrations=74; the authoritative invariants match the last verified
  baseline EXACTLY — Cash 48,400.00 (3 txns) / HDFC 961,394.00 (21
  txns) / 24 total, FY counters closed 6/5/1 + open 3/3/1 + upcoming
  0/0/0, store "Fusion Gadgets" onboarding-complete. NO reseed
  needed, nothing written.
- The DB-backed verification paths are UNBLOCKED: the previously
  excluded sandbox suites (authentication, sales — the documented
  pooler-hang exclusions) are re-running against the live TEST DB
  with the bounded-pool server/.env; results recorded in the next
  entry. The server's DB-free gates re-verified first (go mod verify,
  gofmt, build, vet — all clean).

#### Delivery
- Commit immediately after this entry (the smoke workflow correction +
  this journal); the push auto-triggers EXACTLY ONE workflow — the
  Android Startup Smoke (the only workflow whose path filter includes
  .github/workflows/android-smoke.yml). Runtime evidence recorded in
  the next entry.

### 2026-12-10 — Smoke run #4: the KVM assert caught the next environmental gap in 17 seconds (fail-fast worked); the standard ephemeral-runner KVM permission step applied

#### The actual evidence (run 48556717456, job 149187831768)
- The ubuntu retarget itself worked: dependencies, caches, disk
  headroom, prebuild, the wrapper replacement, the x86_64 keystore
  override and `assembleRelease` ALL SUCCEEDED — the run died at the
  NEW "Assert KVM hardware acceleration" step, 17 seconds in, exactly
  as designed: `/dev/kvm exists but is not writable`.
- Root cause: the runner user is NOT in the kvm group on GitHub's
  ubuntu-latest images (the known actions/runner-images#8542 gap;
  ReactiveCircus/android-emulator-runner#46 and the community's KVM
  permission step document the same) — the device node exists but the
  job shell cannot open it.

#### The correction (targeted, no unchanged retry)
- The assert step now applies the standard ephemeral-runner KVM
  permission fix on the disposable single-tenant CI VM
  (`gpasswd -a $USER kvm` + `chmod 666 /dev/kvm`), re-verifies
  writability, and STILL fails loudly if KVM remains unusable — the
  fail-fast contract is unchanged; only the known environmental gap
  is bridged. Every subsequent emulator launch keeps `-accel on`
  (a KVM-less runner still cannot crawl into a silent TCG boot).

#### Delivery
- Commit immediately after this entry; the push again auto-triggers
  EXACTLY ONE workflow (the smoke — the only path filter match).
  Runtime evidence recorded next.

### 2026-12-10 — Smoke run #5: the KVM gap bridged and the full x86_64 build green — the boot fail-fast caught the last environmental gap (the AVD directory mismatch); ANDROID_AVD_HOME pinned

#### The actual evidence (run 48558601691, job 149189831768)
- The run-4 KVM correction WORKED: "Assert KVM hardware acceleration"
  SUCCEEDED, and the whole build pipeline then went green on
  ubuntu-latest — prebuild, the deterministic wrapper replacement, the
  x86_64 keystore override, `assembleRelease`, the embedded-bundle
  assert, the x86_64 image install and the AVD creation.
- "Boot the emulator" failed 15 SECONDS in (the fail-fast design did
  its job — the previous hang class is gone) and its log holds the root
  cause: `Unknown AVD name [fusion-smoke] … there is no file
  fusion-smoke.ini in $HOME/.android/avd … Directories are searched in
  the order $ANDROID_AVD_HOME, $ANDROID_SDK_HOME/avd and
  $HOME/.android/avd`.
- Root cause: the runner image sets ANDROID_SDK_HOME, and the two tools
  disagree where AVDs live — avdmanager WRITES under
  `$ANDROID_SDK_HOME/.android/avd`, the emulator SEARCHES
  `$ANDROID_SDK_HOME/avd` and `$HOME/.android/avd` (a known upstream
  directory-resolution inconsistency). Creation succeeded; lookup could
  never find it.

#### The correction (targeted; no unchanged retry)
- `ANDROID_AVD_HOME` is now PINNED in the workflow's top-level env
  (one explicit directory for every step) — avdmanager and the emulator
  agree by construction; the mismatch class cannot reappear.
- The create step now also runs `emulator -list-avds` (the emulator's
  OWN resolution — the proof the AVD will be found at launch, not just
  that creation exited 0) and echoes the AVD directory contents.

#### Local workspace regression gates (this session, the pushed tree)
- typecheck (web + core + mobile): 0 errors. test:web: 58 files /
  550 tests PASS. test:core: 23 files / 315 tests PASS. lint:web:
  0 errors / 31 pre-existing warnings — identical to the recorded
  baseline state.

#### Delivery
- Commit immediately after this entry; the push auto-triggers EXACTLY
  ONE smoke run. Runtime evidence recorded next.

### 2026-12-10 — SMOKE RUN #6: THE MILESTONE EVIDENCE — the app cold-launches natively, the splash DISMISSES, a real surface renders; plus the INDEPENDENT REVIEW (verdict NEEDS-FIXES) and every review fix landed

#### Smoke run #6 (run 48561532462) — the native runtime milestone
- The AVD-directory correction WORKED: image install, AVD creation AND the
  emulator BOOT all succeeded (KVM acceleration, ~50s), and the APK
  INSTALLED on the booted device.
- THE EVIDENCE THAT MATTERS (the uiautomator dump in the job log, not a
  claim): `am start -W` reported **LaunchState: COLD, TotalTime 4146ms**,
  and the window hierarchy then contained REAL rendered application
  TextViews in package com.fusiongadgets.fusionone — the recoverable
  failure surface with its buttons:
  "Cannot reach FUSION ONE" / "The FUSION ONE server could not be
  reached. Check your connection and try again." / Try Again / Go to
  Sign In.
  THE OPERATOR'S DEFECT CLASS IS DEAD ON A REAL EMULATOR: the app
  installed, cold-launched, DISMISSED THE SPLASH, and rendered a real,
  interactive, correctly-classified surface in ~4 seconds — no Metro
  server, no dead splash, no hang. This is the first NATIVE runtime
  evidence in the project's history.
- The run then failed scenario 1 only because the app's session probe
  could not reach the production backend from INSIDE the emulator — the
  app answered with exactly the surface it is designed to show. Root
  cause (from the emulator log + the guest-network class): the guest
  answers sys.boot_completed=1 BEFORE the virtual WiFi actually
  connects, and the probe has no auto-retry BY DESIGN (the recoverable
  surface is the honest answer). The smoke raced the guest network.

#### The smoke corrections (all evidence-driven)
- `-dns-server 8.8.8.8,1.1.1.1` on the emulator (the standard guest-DNS
  hardening).
- NEW "Wait for the guest network" step: bounded (120s) raw-connectivity
  poll (`ping 8.8.8.8` from the guest) + the runner-side backend
  reachability echo + the guest DNS evidence — the app is only judged
  after the guest can actually route.
- Scenario 1 hardened: ONE relaunch on a first-probe transport failure
  (the exact user's Try Again equivalent — a fresh cold start), and on
  terminal failure the FULL logcat + screenshots are captured into the
  evidence artifact (the run-6 gap: the logcat was never captured).

#### The DB-backed suites against the RESTORED TEST DB (round 2, clean)
- **authentication: `ok` 1333.662s — the FULL suite, zero failures.** The
  documented sandbox pooler-hang exclusion is RESOLVED (bounded-pool
  server/.env + the live TEST project); the suite ran under the
  canonical 45m budget.
- Round 1's failures were the runner's own errors, recorded honestly:
  the 10-minute default timeout (the canonical gate uses `-timeout 45m`)
  and mid-run fixture contamination from THIS session's concurrent
  browser E2E + password reset on the shared E2E account (the
  TestExpiredCodeRegeneration ACCOUNT_BLOCKED). Round 2 ran ALONE with
  the canonical budget — and passed.
- sales: in flight at this entry; recorded in the next entry.

#### The INDEPENDENT REVIEW (§84) — verdict NEEDS-FIXES — ALL findings addressed
- **B-1 (MAJOR, financial)**: sale create/update compared an UNROUNDED
  computed total against a PARSED payment at the cents boundary — an
  exact-total payment was spuriously rejected (`paid > finalTotal` by
  1 ulp). PROBED, not guessed: total 100.10 − discount 0.20 computes to
  99.89999999999999147349 while the customer's 99.90 parses to
  99.90000000000000568434. FIXED: `roundMoney` (cents) on BOTH sides of
  every derivation/comparison in Create and Update; a pure unit test
  (money_test.go — the probed case + a boundary table + the drift
  premise pin) AND a DB-backed regression
  (TestSalesCreateExactTotalPayment: 100.10/0.20/99.90 → final_total
  99.90, due 0) land with it.
- **C-1 (MAJOR, native-blocking)**: React Native's fetch sends NO
  Origin/Referer — the production fail-closed CSRF gate rejected EVERY
  mutating request including login (LIVE-VERIFIED against production:
  403 CSRF_ORIGIN_REJECTED with and without the declared origin — the
  production config does not yet trust the API origin either). FIXED at
  the transport seam: the native client now DECLARES its origin on every
  unsafe method, derived from the ONE resolved API base (never a second
  config source); browser targets untouched. VERIFIED END-TO-END
  locally: with the API origin added to the sandbox
  FUSIONONE_ALLOWED_ORIGINS, a no-Origin POST still fails closed (403)
  while the declared-origin POST passes the gate to credential
  validation (401).
- **OPERATOR ACTION (production, recorded as a release requirement)**:
  add the API origin `https://fusionone-backend.fusiongadgets.in` to
  FUSIONONE_ALLOWED_ORIGINS on the production backend — without it the
  native app cannot authenticate in production. The deployed-release
  checklist gains this line.
- **A-1 (MINOR, the startup-defect class)**: a cold deep-link entry
  rendered a NULL group under the already-dismissed splash in the three
  guarded gates ((app)/_layout, profile-setup, setup-store). FIXED: all
  three now render the SAME StartupPending surface the root gate uses —
  no null frame exists anywhere in the startup lifecycle.
- **A-2 (NOTE)**: the stale index.tsx header comment (splash dismissal
  moved to the root layout) corrected.
- Review PASS verbatim: the startup-gate contract, the shared-contract
  field-for-field spot-checks (sales + accounts), the honest platform
  adapters, the ledger transactionality (no double-writes; transfer
  writes both legs atomically), the one-path proforma conversion, the
  closed-FY double enforcement, the hashed-token session model, the
  fail-closed Origin check coverage, the least-privilege DB role, the
  secret hygiene (no leaks in the tracked tree) and the honest CI
  signing all HELD. Remaining NOTES (cancelled-sale register rows,
  ledger policy shape granularity) are recorded for the next contract
  pass.

#### Local verification of the batch
- Go: gofmt clean, vet clean, build clean;
  TestRoundMoneyEliminatesParsedVsComputedDrift PASS.
- typecheck:mobile 0 errors (the Origin declaration compiles);
  typecheck:core 0; expo export PASS; typecheck:web 0;
  test:web 58 files / 550 tests PASS unchanged.

#### Delivery
- Commit immediately after this entry; the push auto-triggers Web CI +
  Android CI + the Android Startup Smoke (each EXACTLY ONE run — every
  workflow's path filter legitimately matches this batch's mobile +
  workflow changes). Runtime evidence recorded next.

### 2026-12-10 — ANDROID STARTUP SMOKE #7: SUCCESS — THE COMPLETE NATIVE RUNTIME VERIFICATION; the §80 matrix completed LIVE; the TEST baseline restored exactly

#### Android Startup Smoke run #7 (run 48566169476) — ALL SCENARIOS GREEN
- The evidence chain of the previous runs (KVM bridged, the AVD pinned, the
  guest-network settle) held: build → boot → install all green, and this
  run passed EVERY scenario:
  1. **APK installation** on the booted x86_64 emulator (KVM).
  2. **Cold application startup** (`am start -W` COLD).
  3. **Splash-screen dismissal + LOGIN SCREEN RENDERING** — the app's
     probe reached the PRODUCTION backend from inside the emulator and
     the unauthenticated destination rendered (the waiter verified
     "Sign in to access your business." in the accessibility tree).
  4. **No fatal native/JS exceptions** (the startup logcat: zero FATAL
     EXCEPTIONS; "Running \"main\"" — the Hermes bundle executing).
  5. **OFFLINE** (radios off): the recoverable "Cannot reach FUSION ONE"
     surface rendered — never a dead splash.
  6. **Network restored**: recovery to the login screen.
  7. **Warm restart**: the login surface re-rendered from the live process.
- THE RENDERED EVIDENCE (the uploaded screenshots, visually inspected):
  - smoke-login.png — the ORIGINAL F1 logo ("F" + the blue gradient
    "1" — not redesigned), "FUSION ONE", "Sign in to access your
    business.", Email/Password/Continue: the real application fully
    rendered past the splash.
  - smoke-offline.png — the recoverable error state with Try Again /
    Go to Sign In: explicitly NOT a blank splash.
- **THE OPERATOR'S STARTUP DEFECT IS RESOLVED WITH ACTUAL NATIVE RUNTIME
  EVIDENCE: install → cold launch → splash dismissal → login surface →
  offline recovery → warm restart, all on a real emulator, all green.**
  The release blocker recorded at session start is CLEARED.

#### The §80 cross-device matrix — the remaining scenarios verified LIVE this session
Each scenario: the real mobile app (Expo web target, 393×852) → SQL → the
production web build parity → cleanup through the documented maintenance
path → invariants re-verified.
- **PARTY create/edit + outstanding position + THE EXPLICIT CLEAR**: the
  party created WITH an address on mobile (SQL row verified) → edited
  with the address EXPLICITLY CLEARED (real keyboard input) → SQL
  address NULL — the c4f20ea regression live-verified end to end (the
  direct-API clear + the form clear both proven; an earlier "failure"
  was the test harness's empty-fill artifact, isolated and documented).
  Web parity: the same party with the cleared address ("—") and the
  same ₹0 outstanding position.
- **EXCHANGE / trade-in virtual acquisition**: a complete sale created on
  mobile (SAL-2026-27-0004: Samsung M14 11,999 + Vivo Y21 E2E trade-in
  credit 2,500 → final 9,499, paid 1,000, due 8,499) — SQL verified the
  exact arithmetic, ONE sale ledger row (credit 1,000), the trade-in
  row, and the VIRTUAL ACQUISITION semantics: the Vivo entered
  inventory as source='trade_in', in_stock, purchase_price = the credit
  value. Web parity: the exchange register shows the same trade-in
  (IMEI, credit 2,500.00) and the sales register the same TOTAL
  9,499.00.
- **HISTORICAL-FY read-only semantics**: BOTH targets — the web
  (?fy=<closed-id>: "Viewing FY 2025–26 — Read only" banner, the New
  button DISABLED, the closed year's 6 sales browsable) and the mobile
  (Browse history → the same banner + the closed year's records + the
  CreateSheet honestly answers "Creation is disabled while viewing a
  closed financial year." — the useFyReadOnly gate live-verified).
- **DOCUMENT VERSION CONTINUITY**: the sale's invoice artifact acquired
  live: 200 + ETag "blXGxCnNwd2o9Vn0twU29g" + X-Document-Version
  matching the UI's displayed version exactly, application/pdf
  12,812 bytes; the revalidation request (If-None-Match) → **304, zero
  bytes** — the durable-cache ladder's continuity semantics live-proven.
- **CLEANUP**: the E2E graph removed through the documented maintenance
  path (the Go test helpers' pattern — the sale graph, the hidden
  acquisition bill, the seeded Samsung restored to in_stock, the Vivo
  virtual acquisition, the E2E party); the round-1 timed-out suite's
  orphaned fixtures removed (its panic had aborted t.Cleanup: the
  proforma PI-2026-27-0002 + two GoSales fixture rows); the
  authoritative invariants re-verified EXACTLY: Cash 48,400.00 (3) /
  HDFC 961,394.00 (21) / 24 ledger rows / sales 9, purchases 8,
  proformas 2, parties 6, items 12 — the deterministic baseline, byte
  for byte.
- The E2E owner was re-provisioned through the LIVE activation flow
  (account-setup → dev-outbox OTP → password restored to the recorded
  value) and the sessions revoked after the work.

#### Remote CI at `a4c7786` (the review-fix batch) — ALL GREEN
- **Web CI #27 SUCCESS** (web typecheck + 550 tests, core 315, build,
  mobile typecheck, Expo export).
- **Server CI #18 SUCCESS** — the full canonical gate INCLUDING the two
  new B-1 regressions (the roundMoney unit test + the DB-backed
  exact-payment test) against CI's local postgres.
- **Android CI #10 SUCCESS** — the standalone arm64 compile gate.
- **Android Startup Smoke #7 SUCCESS** (above).

#### Delivery
- Recorded in this entry; the verification-tools additions
  (database/tools baseline-invariant + §80 checkers, scripts/serve-static)
  committed with the review batch. repo.tar refresh follows this entry.

### 2026-12-10 — The v2.1.0 release preparation: the coordinated version bumps, the honest Android release pipeline, the release requirements recorded

#### The coordinated version bumps (one release, one version, every target)
- packages/core/package.json, mobile/package.json, mobile/app.json,
  web/src-tauri/tauri.conf.json, web/src-tauri/Cargo.toml and the "app"
  entry in web/src-tauri/Cargo.lock: 2.0.13 → **2.1.0** (the version the
  release workflows' verify-checkout gate enforces on the desktop side).
- Local gates on the bumped tree: typecheck:mobile 0 errors; the Expo
  export PASS; the release-prep entry recorded with this batch.

#### The Android release pipeline (§86–93, honest scope by construction)
- scripts/release-android.sh — the Android publication twin of
  release-server.sh: the SAME ref policy (version tags only, refused
  otherwise — verified locally: main and empty refs are rejected), the
  SAME release-body append-only policy with its own marker, checksum
  verification of the artifact before publication, and the SAME serialized
  release group as the backend + desktop workflows (release-<ref>,
  cancel-in-progress false — three publishers, one tag, no clobbering).
- .github/workflows/android-release.yml — tag-driven (plus the same
  dispatch publish/build-only gating as the other two): the standalone
  arm64 release APK with the embedded-bundle assert, published through
  the script ONLY when signed with the OPERATOR'S keystore (the four
  repository secrets the operator configures). Without the secrets the
  build still runs and the verified artifact lands as a workflow
  artifact, but NOTHING is published — a prominent OPERATOR ACTION
  notice explains exactly how to publish (set the secrets, re-dispatch
  on the same tag). The CI throwaway keystore is never used for
  distribution; an unsigned/debug-signed artifact is NEVER published.
- The publication honesty summary step prints the outcome either way
  (PUBLISHED / NOT PUBLISHED + why / BUILD-ONLY).

#### The release requirements recorded (before the tag)
1. The operator sets the four Android signing secrets and re-dispatches
   the android-release workflow on the tag to publish the signed APK.
2. The production FUSIONONE_ALLOWED_ORIGINS gains the API origin
   `https://fusionone-backend.fusiongadgets.in` (the native client's
   declared origin — the CSRF seam) BEFORE the app reaches production
   users.
3. The server + desktop artifacts publish automatically on the tag
   (their workflows re-run the FULL canonical verification first).

#### Delivery
- Commit immediately after this entry; the push auto-triggers Web CI +
  Android CI + Server CI + the Android Startup Smoke (each EXACTLY ONE
  run — every filter legitimately matches: the version bumps are
  mobile/** + packages/** changes, the script is scripts/**). When all
  are green at this revision, the annotated tag v2.1.0 follows, and the
  tag-driven release workflows publish.

### 2026-12-10 — THE NATIVE LOGIN FAILURE: root cause established from live evidence; the authentication transport corrected at the CSRF seam (the first-party client identity); diagnostics + regression gates; artifacts prepared for the operator's manual acceptance

#### Status
CORRECTION COMPLETE AND LOCALLY VERIFIED — one remote verification set
triggered by the delivery push below; the operator's MANUAL login
acceptance is the release gate (no automated login exists or is added).

#### Session start reconciliation (actual evidence, not assumption)
- Working tree CLEAN at `c9b4eff` (the v2.1.0 release-prep commit);
  `origin/main` HEAD = `c9b4eff` — local and remote identical.
- ALL FOUR workflows at `c9b4eff` COMPLETE AND GREEN: Web CI #28, Server
  CI #20, Android CI #11, AND Android Startup Smoke #8 — the previous
  session's final state reconciled exactly (smoke #8: install, cold
  launch, splash dismissal, login rendering, no fatal exceptions, offline
  recovery, network restoration, warm restart — all green on the
  emulator with the release-prep revision).
- The supplied `fusionone-login-failure-diagnosis.md` report is NOT
  present in this sandbox (no upload artifact); its recorded findings
  (HTTP 403 CSRF_ORIGIN_REJECTED; the native transport sends no Origin;
  device connectivity/DNS/TLS functional; production reachable; the
  generic login error display; the OTP/upload/mutation blast radius)
  were taken from the mandate and RE-ESTABLISHED INDEPENDENTLY from the
  tree + live probes below — nothing was relied on that this sandbox
  could not verify.

#### The operator's device evidence and the actual root cause
The operator installed the CI's standalone APK (launch + login render
verified by smoke #7/#8), attempted to sign in, and received the generic
failure. Established from LIVE PRODUCTION PROBES (empty bodies, no
credentials — transport-gate diagnostics only, no login automation):
- The production backend is ALIVE and matches the repository gate
  exactly (`/health/live` + `/health/ready` contract byte-comparable;
  POST with a trusted origin reaches validation with 400
  API_REQUEST_INVALID).
- Production CORS preflight discovery: the trusted-origin set answered
  by the deployed backend is EXACTLY {http://localhost:3000,
  http://tauri.localhost} — probed across the API origin, the public web
  origins, both Tauri schemes, and a control evil origin (untrusted
  origins receive no CORS echo).
- POST /api/auth/login with NO Origin → **403 CSRF_ORIGIN_REJECTED**
  (the fail-closed gate is active).
- POST with the C-1 declared origin
  (`Origin: https://fusionone-backend.fusiongadgets.in` — exactly what
  every CI-built APK attaches, EXPO_PUBLIC_API_BASE_URL) → **403
  CSRF_ORIGIN_REJECTED**: production does NOT trust the API origin.
- ROOT CAUSE: the prior session's C-1 seam (the native transport
  declaring the API origin, requiring the operator to register that
  origin in every environment's FUSIONONE_ALLOWED_ORIGINS in lockstep
  with the API base) was implemented correctly but the production
  configuration line was never added — recorded then as release
  requirement #2. The operator's test hit exactly that coupling: a
  correctly built app rejected by a correctly configured-for-browsers
  backend. The failure extends to EVERY unsafe method (OTP
  verify/resend, all mutations, uploads, logout) — the login is merely
  the first one reached.
- The missing error mapping made it undiagnosable in the field:
  CSRF_ORIGIN_REJECTED had NO deliberate copy on either target — the
  login form showed the generic "Something went wrong. Please try
  again." (the diagnosis report's exact observation).

#### The architectural correction (the four-lens evaluation, then the decision)
OpenCode's custom-header proposal was evaluated against the browser
threat model, CORS preflight enforcement, cookie semantics and the
native session transport — and ADOPTED, replacing the declared-Origin
seam:
1. BROWSER THREAT MODEL: the unsafe-method Origin check exists to stop
   hostile SITES driving the user's BROWSER (ambient cookie authority).
   A native app is not a browser-mediated requester; for non-browser
   clients the Origin header carries no evidence (any HTTP client can
   set any value) and such clients hold none of the user's browser
   cookies — CSRF does not apply to them. The declared-Origin seam
   provided zero security while demanding per-environment allowlist
   lockstep with the API base: the exact fragility that produced this
   failure.
2. CORS PREFLIGHT ENFORCEMENT: a page may only attach non-safelisted
   headers when the server's preflight answer lists them (or "*"). This
   API's preflight allowlist is exactly "Content-Type, If-None-Match" —
   now PINNED by regression test — so a hostile site cannot construct a
   request carrying the marker ("no-cors" forbids custom headers
   entirely). Browser-mediated requests keep the FULL Origin requirement.
3. COOKIE SEMANTICS: the marker is NOT a credential and NOT proof of
   authentication — the HttpOnly opaque server-owned fusion_session
   cookie remains the ONLY authentication; session validation, expiry,
   revocation and every permission gate run after and independently
   (pinned by an integration regression: marker + no session → 401
   API_AUTH_REQUIRED, never acceptance).
4. NATIVE SESSION TRANSPORT: the marker is attached in the ONE mobile
   transport adapter on every unsafe method — login, OTP
   verification/resend, every authenticated mutation, uploads,
   password/email management and logout all ride the same seam by
   construction (grep-audited: zero raw-fetch bypasses in mobile/src).

#### Changes completed
- server/internal/platform/origin/origin.go: `ClientIdentityHeader`
  ("X-FusionOne-Client") + the CLOSED first-party vocabulary
  {"android","ios"} + `FirstPartyClient(r)` — the full four-lens
  security analysis recorded on the declaration.
- server/internal/platform/httpapi/origin.go: the central unsafe-method
  gate accepts EITHER a trusted browser/Tauri Origin/Referer OR the
  first-party native marker; fail-closed for everything else — one
  middleware change covers EVERY domain (all 14 route registrations pass
  through it).
- mobile/src/platform/api/client.ts: the native-only
  `X-FusionOne-Client: <Platform.OS>` header on every unsafe method
  (apiFetch + apiUpload), replacing the declared-Origin seam; the Expo
  web target never sends it (browser CORS + Origin enforcement
  unchanged); the doc comment records the corrected contract.
- packages/core api/http.ts: `apiErrorDiagnostics(err)` — the ONE
  safe-fields-only diagnostic line (HTTP status · stable code · request
  id; NEVER request material: no passwords, OTPs, cookies, tokens,
  bodies or identifiers).
- mobile/src/features/auth/error-copy.ts: CSRF_ORIGIN_REJECTED gains
  deliberate product copy ("The server blocked this request as a
  security check. This app and the server may need matching updates —
  please try again after updating FUSION ONE.") + the diagnostics
  binding; the login and OTP screens render the muted safe diagnostic
  line beside the deliberate copy (cleared with the copy on every new
  attempt). The web errorCopy gains the same CSRF mapping (copy parity).
- INFRASTRUCTURE.md: the FUSIONONE_ALLOWED_ORIGINS row now documents
  the native seam explicitly (browser/Tauri origins only; the
  API-origin entry for native clients is the RETIRED, WRONG pattern).
- NO production configuration, deployment, Tauri-origin, development
  origin, CORS, session, cookie or authorization semantics were touched.

#### Security regression coverage (all NEW, all passing)
- origin package: TestFirstPartyClient — the closed vocabulary (android/
  ios pass; web/browser/Android/native/electron/x rejected), absent and
  empty headers, and the canonical header-name pin.
- httpapi: TestCSRFNativeClientIdentity — every unsafe method passes
  with the marker and NO Origin; the closed-vocabulary rejections;
  marker + untrusted Origin composition (browsers cannot construct it);
  no-marker/no-origin STILL 403; safe methods unchanged.
- httpapi: TestCORSNeverGrantsClientIdentityHeader — a trusted-origin
  preflight explicitly REQUESTING x-fusionone-client is answered with
  the fixed allowlist WITHOUT it and never a wildcard (THE browser
  defense pin); the actual-request path grants no permission headers.
- authentication (integration, real router + real session service +
  TEST DB): TestHTTPNativeClientIdentityIsNotAuthentication — the
  marker passes the gate AND authorization still demands a session
  (401 API_AUTH_REQUIRED, not 403, never acceptance); the same endpoint
  without marker or origin still fails closed 403; the native login
  request with an empty body reaches VALIDATION (400
  API_REQUEST_INVALID — the pre-fix production 403 path, now passing).

#### Local verification (all executed this session)
- Go: gofmt clean; go mod verify OK; build + vet clean; origin +
  httpapi packages PASS; the new authentication integration regression
  PASS against the live TEST DB (1.9s).
- LIVE TRANSPORT-GATE PROBES against the corrected binary booted on
  :3001 (server/.env with NO native-origin entries — the correction
  needs ZERO origin configuration):
  1. POST login, marker=android, no Origin → 400 API_REQUEST_INVALID
     (THE CORRECTION — previously 403).
  2. POST login, no marker, no Origin → 403 CSRF_ORIGIN_REJECTED
     (fail-closed unchanged).
  3. POST login, marker + untrusted Origin → 400 (composition safe).
  4. POST login, marker=web → 403 (closed vocabulary).
  5. POST login, trusted browser Origin → 400 (browser path
     unchanged).
  6. Trusted-origin preflight requesting x-fusionone-client → NOT
     granted (Allow-Headers stays "Content-Type, If-None-Match").
- TypeScript: typecheck web + core + mobile → 0 errors; test:core 23
  files / 319 PASS (4 new diagnostics tests); test:web 58 files / 550
  PASS unchanged (incl. the web transport's client.test.ts — browser
  behavior untouched); lint:web 0 errors / 31 pre-existing warnings
  (the recorded baseline); the Expo web export PASS (the marker branch
  compiles on every route).

#### Browser + Tauri compatibility (explicitly verified)
The web transport is UNTOUCHED (the 550-test suite incl. its transport
tests green); browsers keep the full Origin/CORS contract; Tauri's
WebView2 origin (http://tauri.localhost — probed TRUSTED on production)
is untouched and needs no change; no legitimate Tauri or development
origin was removed anywhere.

#### The corrected artifacts for the operator's MANUAL test (§6 of the mandate)
- The corrected APK REQUIRES the updated backend binary: the deployed
  production binary predates the marker and would keep rejecting the
  native transport with 403. Config-only CANNOT fix it (probed: the API
  origin is not trusted there, and adding it is the retired pattern).
- Backend: `scripts/build-linux-amd64.sh` from THIS verified revision →
  dist/backend/fusionone-linux-amd64 + .sha256 (the production-class
  Linux artifact; both checksum-verified and copied to the sandbox
  delivery directory).
- APK: the Android CI run at THIS revision uploads the standalone
  release-variant APK (embedded Hermes bundle asserted, arm64-v8a,
  CI-debug-signed for installation) as the workflow artifact
  `fusion-one-android-apk` — the exact artifact class the operator
  installs; download location recorded in the next entry with the run
  link.
- Both artifacts originate from the SAME verified source revision.
- MANUAL VERIFICATION INSTRUCTIONS (handed to the operator, not
  automated): deploy the updated backend binary (same env, no
  origin-config change needed) → install the corrected APK → sign in
  with real credentials → receive the real email OTP → verify → confirm
  the authenticated workspace loads → exercise a protected mutation →
  restart the app and confirm session persistence → sign out. THE
  v2.1.0 TAG AND THE STABLE RELEASE REMAIN GATED ON THIS ACCEPTANCE.

#### Delivery
- Commit immediately after this entry (server + mobile + core + web +
  docs in ONE coherent verified batch); the push auto-triggers Web CI +
  Server CI + Android CI + the Android Startup Smoke — each EXACTLY ONE
  run at the new revision (every path filter legitimately matches; the
  queue was inspected: zero queued/running runs at push time — all four
  c9b4eff runs completed). Results recorded in the next entry.

### 2026-12-10 — DELIVERY RECORDED: the authentication correction is REMOTELY GREEN at `86fd2ab` — all four workflows; the corrected artifacts handed over for the operator's MANUAL acceptance

#### Delivery (SHAs and remote CI, recorded per §8)
- Commit `86fd2ab` — "fix(auth): the native transport's CSRF seam — the
  first-party client identity replaces the declared Origin; deliberate
  CSRF_ORIGIN_REJECTED copy + safe diagnostics" (author developerasaad
  <developer.asaad@gmail.com>; 14 files, +706/−50; clean tree after).
- THE SINGLE verification set at `86fd2ab` (one push, one run per
  workflow — the queue was inspected before the push; zero duplicates):
  - **Web CI #29 SUCCESS** — web typecheck, web 58 files / 550 tests,
    core 23 files / 319 tests (the new safe-diagnostics contract
    included), the Vite production build, the mobile typecheck and the
    Expo web export, all green at the corrected revision.
  - **Server CI #21 SUCCESS** — the FULL canonical gate against CI's
    disposable LOCAL postgres, including the new security regressions:
    the origin-package closed-vocabulary tests, the httpapi
    CSRF-native-identity matrix, the CORS preflight NON-GRANT pin, the
    authentication integration proof that the marker is not
    authentication (marker + no session → 401), the race detector and
    govulncheck.
  - **Android CI #12 SUCCESS** — the standalone release-variant APK
    (arm64-v8a, the embedded Hermes bundle asserted) built WITH the
    corrected transport; the `fusion-one-android-apk` workflow artifact
    uploaded (16,302,370 bytes; expires 2026-12-24):
    https://github.com/developerasaad/FUSION-ONE/actions/runs/48578419748
  - **Android Startup Smoke #9 SUCCESS** — the complete unauthenticated
    native runtime lifecycle re-verified on the emulator at the
    corrected revision: install → cold launch → splash dismissal →
    login-screen rendering ("Sign in to access your business.") → zero
    fatal exceptions → offline recovery → network restoration → warm
    restart, with the screenshots + logcat evidence artifacts. The
    approved pure-white splash / white icon backgrounds / original logo
    are untouched by the correction (zero asset or app.json changes).
- Backend artifact (the SAME verified revision `86fd2ab`):
  `scripts/build-linux-amd64.sh` → `fusionone-linux-amd64` (version-
  stamped 86fd2ab), sha256
  `9ba28905eadbcd71d73b87faa9e4226c09a91f18a61d37659b05932ca6252838`,
  checksum-verified at build; both files copied to the sandbox delivery
  directory for the operator.

#### The corrected artifacts and what they require (the honest handover)
- THE CORRECTED APK REQUIRES THE UPDATED BACKEND BINARY: the deployed
  production binary predates the X-FusionOne-Client seam and would keep
  answering the native transport with 403 CSRF_ORIGIN_REJECTED. A
  configuration-only change CANNOT fix it (probed live; and adding the
  API origin to FUSIONONE_ALLOWED_ORIGINS is the retired pattern).
- The operator's deployment: replace the production
  `fusionone-linux-amd64` binary with the 86fd2ab build (same env file;
  NO origin-configuration change needed or wanted) and restart the
  service. The browser and Tauri clients are unaffected (verified: the
  550-test web suite, the untouched browser CORS/Origin contract, and
  the live production probe that tauri.localhost remains trusted).
- The APK: install from the Android CI #12 run's artifacts page (the
  artifact downloads as a zip containing the APK; it is CI-debug-signed
  for installation on a device — the production signature remains the
  operator's keystore flow at release time).

#### The MANUAL authentication acceptance procedure (the operator's; no
automation exists or was added — no credentials were entered, no OTPs
retrieved, no accounts touched by this session)
1. Deploy the 86fd2ab backend binary on the production host; confirm
   `/health/ready` answers.
2. Install the corrected APK on the Android device (uninstall the
   earlier test APK first to avoid the stale package).
3. Launch the app: the splash dismisses to the sign-in screen.
4. Sign in with the REAL account credentials → the REAL email OTP
   arrives → enter the code → the authenticated workspace loads.
5. Exercise one protected mutation (e.g., receive a payment) and one
   document preview, then restart the app and confirm the session
   persists; sign out and confirm the app returns to the sign-in screen.
6. Report the outcome: on acceptance, the v2.1.0 tag is pushed and the
   tag-driven release workflows publish the server + desktop artifacts;
   the operator's keystore dispatch publishes the signed Android APK.
   On any failure, report the diagnostic line now shown under the error
   (HTTP status · code · request id) — it pinpoints the server log entry.

#### Remaining state (per §8, updated)
- The v2.1.0 TAG AND THE STABLE RELEASE REMAIN GATED on this manual
  acceptance. No tag was pushed; nothing was deployed to production by
  this session; no duplicate CI runs exist.
- repo.tar refreshed at this revision (the archive excludes
  credentials, server/.env, .auth/ and signing materials by
  construction — git archive of the tracked tree only).

### 2026-12-11 — THE CI/CD CONSOLIDATION: seven workflows → three, one reference-resolution contract, publication discipline with draft staging; the 2.1.0/v2.1.0 checkout failures corrected at the architecture

#### Session start reconciliation (actual evidence, not assumption)
- Working tree CLEAN at the unpushed local `6b08d6f` ("wip: resolve-ref"
  — the interrupted session's interim commit containing only
  scripts/resolve-ref.sh, explicitly labeled for repackaging before push);
  `origin/main` = `5cefcc7`; local exactly 1 unpushed commit ahead.
- ALL FOUR push-triggered workflows green at `86fd2ab` (Web CI #29,
  Server CI #21, Android CI #12, Android Startup Smoke #9 — the
  authentication-correction delivery recorded in the previous entry).
- The operator's two manual release dispatches at `5cefcc7` FAILED
  during checkout, before compilation — root causes established from the
  ACTUAL downloaded logs, not assumptions:
  - Windows run 48588824315 ("Build Windows installer", dispatch ref
    `2.1.0`): `actions/checkout` was handed the raw input ref and fetched
    `+refs/heads/2.1.0* +refs/tags/2.1.0*` → git exit 1, an opaque fetch
    failure after the workspace checkout.
  - Server run 48588613012 ("Server release", dispatch ref `v2.1.0`):
    the same blind-fetch defect; the v2.1.0 tag does not exist (it is
    gated on the operator's manual authentication acceptance).
  - Confirmed architecture flaws, not two isolated bugs: the build-only
    dispatch path passed the raw ref input straight into actions/checkout
    with no existence validation anywhere; the old android-release.yml
    VALIDATED the requested ref for publication but never checked out the
    resolved revision (a publish dispatch built the dispatched BRANCH
    instead of the tag); the old publishing path checked out the TAG NAME
    rather than the immutable resolved commit SHA.

#### The consolidated architecture (three workflows, dispatch-only)
- `.github/workflows/` now contains EXACTLY `server.yml` (Server CI +
  Server Release), `desktop.yml` (Web CI + the Windows installer) and
  `android.yml` (Android CI + Android Startup Smoke + Android Release).
  Six superseded workflow files removed (server-ci, server-release,
  web-ci, android-ci, android-smoke, android-release); no new workflow
  files beyond the mandated three; `.github/scripts/smoke-wait-for-text.sh`
  kept (the smoke's text waiter).
- ALL push and tag triggers REMOVED — every workflow is manual
  workflow_dispatch with the identical input contract: `ref` (string,
  default = the branch selected for the dispatch), `test` (boolean,
  default false), `publish` (boolean, default false). The execution
  matrix: false/false build only; true/false test and build; false/true
  build and publish; true/true test, build and publish — with the last one
  structurally incapable of publishing through failed tests (the build
  jobs need the verification jobs' success or contract-skipped result).
- Server, Web/Tauri and Expo remain COMPLETELY independent: three
  workflows, three job graphs, no shared jobs, no merged build lifecycles.
- Concurrency: publications targeting the same release tag are SERIALIZED
  across all three workflows (the shared `release-<tag>` group,
  cancel-in-progress FALSE — queue semantics, a pending publication is
  never discarded); every build-only run gets a run-unique group so
  independent platform builds always run concurrently.

#### The reference-resolution contract (scripts/resolve-ref.sh, the root fix)
- THE one resolver for every workflow mode. Order: validate the ref EXISTS
  on the remote (branch → tag, annotated tags peeled via the tag object →
  commit SHA) → resolve the IMMUTABLE full commit SHA → the workflow
  checks out THAT EXACT SHA (never the mutable name) → verify-checkout
  gates every build (HEAD == resolved SHA + clean tree) and
  verify-release-checkout gates every publication (the tag resolves to
  the same commit AND the platform's version declarations — desktop
  tauri.conf.json/Cargo.toml/Cargo.lock, android mobile/app.json — carry
  the tag's version; the server's identity is the revision stamp).
- The publishing checkout fetches the tag object explicitly as
  verification data; a repointed tag between resolution and checkout dies
  at verify-checkout instead of shipping the wrong revision.
- Charset-gated, pure-bash percent-encoding (no python3 dependency — the
  Windows runner's Git Bash has none), precise one-glance refusal copy:
  "ref 'v2.1.0' does not exist on the remote — checked refs/heads/v2.1.0,
  refs/tags/v2.1.0. Nothing was checked out and nothing was built."
  The two incident refs now die HERE, in seconds, before any checkout.
- Supersedes and REMOVES scripts/validate-release-ref.sh (no consumer
  remained after the superseded workflows were deleted; the three release
  scripts now cite resolve-ref.sh's resolve-release gate).

#### Canonical scripts (duplicated infrastructure eliminated)
- scripts/android-build.sh — THE one Expo prebuild + standalone APK
  architecture, parameterized (`--abi x86_64|arm64-v8a`,
  `--signing ci-debug|operator`), carrying verbatim every established
  correction: prebuild --no-install, the deterministic wrapper-jar
  replacement (b35053a), the RELEASE variant, the embedded-Hermes-bundle
  assert (the startup-defect regression), the CI throwaway keystore
  (installable verification artifact) and the operator-keystore release
  signing. The smoke (x86_64) and the device build (arm64-v8a) share it;
  emulator tooling is installed only in the smoke job, which runs only
  when test=true.
- scripts/stage-artifacts.sh — canonical artifact staging + SHA-256
  checksum + immediate verification (desktop and android; the server keeps
  its proven build-linux-amd64.sh, whose checksum contract is identical).
- scripts/release-desktop.sh — the NEW Windows publication twin
  (tauri-action dropped): find-or-create, replace-only-own-assets,
  append-only release body — the same transport discipline as
  release-server.sh/release-android.sh, with an installer checksum asset
  the tauri-action path never produced.
- scripts/verify-release-contract.sh — the ISOLATED publication-gating
  contract verification: 37 cases, ALL PASSING (existing/malformed ref
  resolution against the real remote; resolve-release refusals; the
  exact-revision and version-declaration gates against a clean fixture
  repository with committed drifts; all three release scripts' own ref
  gates; the checksum tamper detection). NO publication is attempted or
  possible anywhere in it.

#### Publication discipline (the mandate's matrix, enforced)
- A successful build or test NEVER authorizes publication: publication
  requires publish=true AND an existing version tag AND the matching
  checkout (verify-release-checkout), and for Android ALSO the operator's
  release keystore — an explicitly requested Android publication without
  the keystore secrets now FAILS CLEARLY at the signing gate BEFORE the
  expensive build (the old workflow completed green with a notice; that
  silent-success path is gone).
- Every successful build uploads its artifacts + verified checksums to
  GitHub Actions Artifacts even when publish=false: server
  `fusionone-server-linux-amd64`, desktop `fusionone-windows-installer`,
  android `fusion-one-android-apk` (the operator's known artifact name —
  the CI-debug-signed installable APK for the manual authentication
  acceptance is unchanged in name and class).
- DRAFT-STAGED COORDINATED RELEASES: all three release scripts create a
  missing release as a DRAFT (never re-flagging an existing one),
  preserving unrelated assets and the append-only body; the operator
  publishes the complete coordinated draft from the GitHub UI. No stable
  release is advertised incomplete.
- No Docker images, no production deployment, no automatic backend
  anything: the workflows produce and publish artifacts only.

#### Desktop specifics
- ONE canonical Vite/Tauri/NSIS path: the frontend is compiled exactly
  ONCE (`bun run build` in web/), Tauri consumes web/dist
  (frontendDist; no beforeBuildCommand exists), `tauri build` produces
  the NSIS bundle with the repository's custom installer template —
  application identity and installer branding untouched.
- The Web CI verification suite is preserved verbatim (web typecheck,
  the complete Vitest suite, the shared-core contract tests) plus the
  newly-gated web lint, running ONLY when test=true.

#### Android specifics
- The unauthenticated startup smoke (install → cold launch → splash
  dismissal + login rendering → no fatal exceptions → offline recovery →
  network restoration → warm restart, with screenshots + logcat) is
  preserved VERBATIM from the nine-time-green gate (KVM assert, pinned
  ANDROID_AVD_HOME, bounded liveness-checked boot, guest-network settle,
  evidence capture) and runs only when test=true; authentication remains
  the operator's MANUAL verification — nothing logs in, enters
  credentials, intercepts or submits OTPs, or touches accounts.
- The white splash, white launcher/adaptive icon backgrounds and the
  original FUSION ONE logo are untouched (zero asset or app.json changes).

#### Local verification (executed this session)
- bash -n clean on every workflow script; actionlint 1.7.7 clean on all
  three workflows; the YAML parses with the exact mandated structure
  (dispatch-only; ref/test/publish defaults).
- scripts/verify-release-contract.sh: 37 passed, 0 failed.
- android-build.sh argument validation refuses missing/invalid --abi and
  --signing loudly.

#### Delivery
- The interim WIP commit repackaged into ONE coherent verified batch
  (never-pushed history only); commit + push as
  developerasaad <developer.asaad@gmail.com> immediately after this
  entry. THE PUSH TRIGGERS NOTHING BY CONSTRUCTION (no push triggers
  remain); the remote verification dispatches follow it (one set, no
  duplicates), results recorded in the next entry.

### 2026-12-11 — THE FIRST DISPATCHES INVESTIGATED TO ROOT CAUSES: the HTTP 500s were the 2026-12-10 GitHub Actions incident; the real workflow defect was the resolver running before checkout (exit 127) — fixed with the bootstrap checkout; the concurrency comments corrected to the documented semantics; the sandbox archive relocated outside the repository root

#### The reported HTTP 500 dispatch failures — root cause: a GitHub-side Actions incident, not the workflows, not the concurrency expression
- Investigation performed against the LIVE repository state (fresh sandbox
  recovered by cloning `main` at `e2f65e5` directly into the project root):
  `GET /actions/workflows` — all three consolidated workflows registered
  and `active` with correct paths; the remote workflow files on `main` are
  byte-identical to the local checkout (blob SHA match for all three); the
  PAT authenticates; `ref=main` exists; the dispatch payload and target
  ref are valid. Nothing in registration, authentication, refs or the
  workflow expressions was broken.
- A single probe dispatch (server.yml, `ref=main`, `test=true` — the
  outstanding verification dispatch itself) returned **HTTP 204**: the
  dispatch path works with the exact same workflows that "returned 500".
- The GitHub status timeline closes the case: an ongoing incident on
  2026-12-10 degraded Actions from 17:16 UTC through at least 17:28 UTC
  ("Monitoring" as of the last update) — exactly overlapping the
  consolidation push (workflow registrations at 17:13 UTC, push completed
  17:30 UTC) and the previous session's dispatch attempts. The 500s were
  server-side incident fallout. The previous session's open hypothesis
  (the workflow-level concurrency expression) is CLOSED WITH EVIDENCE:
  it was never the dispatch root cause.
- Consequence: no workflow change was warranted for the 500s; permanent
  changes were made only for the CONFIRMED defects below.

#### The runs then failed for a REAL defect: the resolver cannot run before checkout (exit 127)
- The three verification runs dispatched at `e2f65e5` (Server #1
  48606725686, Desktop #25 48607060045, Android #1 48607064629) all
  failed within seconds at the SAME step: "Resolve the build ref".
- The downloaded job logs show the exact failure:
  `bash: scripts/resolve-ref.sh: No such file or directory` → exit 127.
  Every job invokes the repository-owned resolver BEFORE `actions/checkout`,
  and a fresh runner workspace is EMPTY — the script does not exist yet
  when the step runs. This is the consolidation's own architectural slip
  (actionlint cannot catch it: the missing file is a runtime fact, not
  syntax). The reference-resolution CONTRACT itself is sound — only its
  placement in the job order was impossible.
- Root fix (all three workflows, all seven jobs: server verify+build,
  desktop verify-frontend+build-windows, android verify-mobile+startup-smoke+build-android):
  a bootstrap checkout of the dispatched revision (`actions/checkout@v4`
  with the default ref — `github.sha`, the exact commit that triggered
  the run) is inserted BEFORE every resolver invocation, so
  scripts/resolve-ref.sh exists when it runs. The resolved immutable SHA
  is checked out immediately after, and verify-checkout gates that final
  HEAD — the bootstrap checkout is never the revision anything is built
  from.

#### The concurrency comments corrected to the VERIFIED documented semantics
- The comments claimed "queue semantics: a pending publication is never
  discarded — it waits behind the in-flight one". Per the live GitHub
  documentation ("Control the concurrency of workflows and jobs"): by
  default a concurrency group holds at most ONE pending run, and when a
  new run is queued in the group, any existing PENDING run is canceled
  and replaced (superseded). `cancel-in-progress: false` protects ONLY the
  running run — it does NOT preserve pending runs.
- The corrected comments (identical in all three workflows) state exactly
  this and the operational consequence: publications targeting the same
  tag share the `release-<tag>` group and must be dispatched ONE AT A
  TIME — a publication dispatched while another is still QUEUED is
  superseded by the newer dispatch and never runs. A running publication
  is never canceled by this configuration. Build-only runs keep their
  run-unique groups and never contend with publications.
- The documentation also describes an optional `queue` property
  (`queue: max`, up to 100 pending runs per group) that would make
  preservation of pending publications real; it is NOT adopted here
  because actionlint 1.7.12 (latest) rejects the `queue` key ("expected
  one of cancel-in-progress, group") and this repository's local
  verification gate requires actionlint-clean workflows. The one-at-a-time
  dispatch discipline is the enforced mitigation instead.

#### The sandbox archive relocated outside the repository root (repo.tar)
- The sandbox persistence contract was established from the platform's
  own boot script: the sandbox restores `/home/z/my-project` from
  `/home/sync/repo.tar` (the OSS-backed sync mount) at boot. The previous
  refresh-repo-tar.sh wrote repo.tar INTO the repository root — untracked
  noise in `git status`, a commit/push risk, and wiped by the boot-time
  workspace cleaning before it could ever be used (this session's sandbox
  started empty for exactly that reason).
- refresh-repo-tar.sh now writes the archive to `/home/sync/repo.tar` —
  outside the repository root, at the sandbox-supported persistent slot —
  and fails loudly if that directory is absent (never falling back into
  the repository root). The exclusion discipline is unchanged by
  construction: `git archive HEAD` = the tracked tree ONLY — no
  credentials, no signing materials, no dependency caches, no temporary
  files (verified: the archive contains no `.env`, no DEV_CREDENTIALS,
  no node_modules, no toolchain).
- The archive is refreshed after each meaningful pushed milestone and
  before session handover (this session: after this delivery, and again
  after the verification results land).

#### Local verification (executed this session, at the corrected revision)
- actionlint 1.7.12: all three workflows CLEAN. The YAML parses
  dispatch-only with the exact mandated input contract; seven bootstrap
  checkouts present (server 2, desktop 2, android 3).
- scripts/verify-release-contract.sh (with a read-only GITHUB_TOKEN):
  37 passed, 0 failed — no publication attempted or possible at any
  point.
- refresh-repo-tar.sh bash -n clean; destination-override test run
  produced the correct 12,277,760-byte tracked-tree archive at `e2f65e5`
  with the expected exclusions; no repo.tar remains in the repository
  root.

#### Delivery
- Three commits: fix(ci) — the bootstrap checkout + the concurrency
  semantics correction (all three workflows); fix(sandbox) — the archive
  location; docs(progress) — this entry. Pushed as
  developerasaad <developer.asaad@gmail.com>. THE PUSH TRIGGERS NOTHING
  BY CONSTRUCTION (no push triggers remain).
- The archive at /home/sync/repo.tar is refreshed immediately after the
  push. The outstanding nonpublication verification dispatches
  (test=true, publish=false, ref=main — one set, no duplicates) follow at
  the corrected `main` head; results recorded in the next entry.

### 2026-12-11 — THE REMOTE VERIFICATION COMPLETE: all three consolidated workflows GREEN at the corrected `7d0a7e1` (Server #2, Desktop #26, Android #2 — test=true, publish=false); artifacts, checksums and publication gating verified from the live API records

#### The three outstanding nonpublication verification runs (dispatched at the corrected `main` head)
- Server #2 (run 48608907693, server.yml): verify-server SUCCESS — the full
  gate (disposable PostgreSQL 17 provisioning, the canonical migration
  chain, baseline-seeded fixtures, integration tests, race detection,
  linting, vulnerability checks) — then build-linux-amd64 SUCCESS; the
  native Linux AMD64 executable + checksum uploaded.
- Desktop #26 (run 48608913042, desktop.yml): verify-frontend SUCCESS —
  web typecheck, lint, the complete Vitest suite, the shared-core contract
  tests — then build-windows-x64 SUCCESS on windows-latest (the canonical
  single-compilation Vite/Tauri/NSIS path); the Windows x64 installer +
  checksum uploaded.
- Android #2 (run 48608919648, android.yml): verify-mobile SUCCESS —
  mobile typecheck, the shared application-core contract suite, the Expo
  production web export — then native-startup-smoke SUCCESS (the complete
  unauthenticated startup lifecycle on the KVM x86_64 emulator: install →
  cold launch → splash dismissal → login surface rendered → no fatal
  exceptions → offline recovery → warm restart, evidence captured) — then
  build-android-standalone SUCCESS (arm64-v8a standalone release APK,
  embedded Hermes bundle asserted); uploaded.
- Every run exercised the full reference-resolution contract END TO END:
  bootstrap checkout of the dispatched revision → remote resolution of
  `refs/heads/main` → immutable-SHA checkout → verify-checkout (HEAD ==
  resolved SHA, clean tree) — all steps green in all seven jobs, including
  the Windows runner's Git Bash resolver path (jq + curl transport).

#### Artifact + checksum verification (performed from the sandbox against the API)
- fusionone-server-linux-amd64: `fusionone-linux-amd64` (19,325,088 bytes;
  verified 64-bit ELF) + `.sha256` — SHA-256 re-verified locally:
  6354212ce80c6b22b7a3be6df631384aded3867a208f82dbe85a431428beadd7.
- fusionone-windows-installer:
  `FUSION-ONE-build-7d0a7e1-windows-x64-setup.exe` (3,660,854 bytes) +
  `.sha256` — re-verified:
  0a9a2155b16b15e7e4d85dd7e4a8789b7da6fa3fcde6a6fe7480b6d17ecfcca0.
- fusion-one-android-apk:
  `FUSION-ONE-build-7d0a7e1-android-arm64.apk` (37,557,599 bytes; valid
  APK zip container, 1,223 entries) + `.sha256` — re-verified:
  9c0c63d49ebf01d84a216eeab09ffeb59468cabc2495352a5bae758462d4d0af.
  The startup-smoke evidence artifact (fusion-one-startup-smoke-evidence:
  screenshots, logcat, the emulator log) was also uploaded and retained.
- Artifact labels carry the built revision (`build-7d0a7e1`); the
  operator's known artifact names are unchanged.

#### Publication gating + test behavior verified from the live run records
- publish=false everywhere: in every build job, "Fetch the release tag
  object", "Verify the release checkout", the Android "Publication signing
  gate", and "Publish into the GitHub Release" are ALL SKIPPED — nothing
  was published, no release was created, no tag was pushed, nothing was
  deployed.
- test=true everywhere: all verification gates RAN and PASSED (the
  postgres-backed server integration gate, the frontend suite, the mobile
  gate + the startup smoke).
- The repository's releases are untouched: the newest release remains
  v2.0.13 (published 2026-12-09, before this session).
- No push or tag triggers exist in fact, not just in intent: exactly SIX
  runs exist since the consolidation push — all `workflow_dispatch`
  (the three pre-fix diagnostic failures at `e2f65e5`, the three green
  verification runs at `7d0a7e1`). The pushes of the corrections
  triggered nothing.
- No duplicate builds: one verification set, no re-dispatches of unchanged
  workflows; the failed first set is the recorded pre-fix diagnosis.

#### Session state / handover
- The repository stands at `7d0a7e1` == `origin/main`, clean tree, commits
  authored as developerasaad <developer.asaad@gmail.com> only.
- The sandbox archive is maintained at /home/sync/repo.tar — outside the
  repository root, at the boot-restored slot — refreshed after the
  corrections push and again after this entry (the session-handover
  archive).
- Outstanding (operator-owned, unchanged from the previous session): the
  v2.1.0 coordinated release remains gated on the operator's manual
  authentication acceptance; publication requires an existing version tag
  and, for Android, the operator's release-keystore secrets. Nothing in
  these runs logs in, enters credentials, intercepts or submits OTPs, or
  touches accounts.

### 2026-12-11 — THE NATIVE DOCUMENT BATCH: real Android PDF viewing, Save As, Share, Print, the app-private durable file store, party-document dispositions, the system picker and the Excel export — the placeholder adapters replaced with real native integrations

#### The dependency set (SDK 58 compatible, installed and verified)
- expo-file-system 58.0.17 (the new File/Directory/Paths API — byte-exact
  writes/reads, no base64 in the acquisition path; the legacy subpath
  carries StorageAccessFramework), expo-sharing 58.0.24, expo-print 58.0.9
  (printAsync over an existing file URI — the Android PrintManager prints
  the FILE), react-native-pdf 7.0.5 (the pdfiumandroid-backed renderer:
  continuous multi-page scrolling, pinch-zoom, fitPolicy=0 fit-to-width,
  onPageChanged) + react-native-blob-util 1.2.0 (its file plumbing peer).
- expo-pdf does NOT exist on the registry (verified) — react-native-pdf is
  the renderer path. All versions verified against the actual installed
  package APIs (File.write/bytes/copy/exists/size, pickFileAsync with
  mimeTypes, SAF createFileAsync/writeAsStringAsync, expo-print's
  PrintModule.kt uri branch, react-native-pdf's PdfView.java
  ParcelFileDescriptor+contentResolver paths).
- No config plugin added to app.json: expo-file-system's plugin injects
  legacy READ/WRITE_EXTERNAL_STORAGE permissions the SAF flow does not
  need (the mandate forbids unnecessary broad storage permissions);
  autolinking compiles the module without it.

#### The delivery architecture (native-file.ts — the ONE shared transport)
- Every byte that leaves the app is written ONCE from the EXACT acquired
  blob into the app-private delivery store (Paths.cache/
  fusion-document-delivery) and every transport consumes that same file —
  the displayed, saved, shared and printed document are byte-identical.
- Save As = the Android system destination-selection interface (SAF
  documents-tree permission) → createFileAsync (canonical name, correct
  MIME) → writeAsStringAsync (SAF's own base64 wire encoding; the
  acquisition path stays file-based). Cancellation resolves silently;
  success only after the platform write completes.
- Share = expo-sharing over the delivery file (FileProvider content URI +
  read grant; the actual FILE, never a URL). Print = printAsync({uri}) —
  the platform's print UI over the existing PDF (verified from
  PrintModule.kt: the uri branch prints the file, no HTML conversion).

#### The durable tier (durable-cache.ts — the next-build contract implemented)
- One artifact file per (scope, kind, id, version) under Paths.document/
  fusion-one-documents + a JSON index (byteSize, cachedAt,
  lastAccessedAt, billNumber), the SAME bounds as the web store (200
  entries / 32 MB) with LRU-by-lastAccessedAt eviction and newest-version
  protection. Blobs reconstruct from the stored file's exact bytes with an
  integrity size check; every operation fail-open. Scope transitions clear
  the store AND the delivery files at the same boundary.

#### The full-screen viewer (preview.tsx) and the surfaces
- The dedicated full-screen document experience (never a multipage PDF in
  a bottom sheet): header (back + title + page indicator), full-viewport
  pdfium rendering (fit-to-width, pinch-zoom, vertical multi-page
  scrolling), compact Save/Share/Print row with safe-area insets, stable
  loading/error/retry states, Android Back dismissal. Images (party
  documents) render through the RN Image over the same delivery file.
- All six native placeholder adapters replaced with real implementations
  (actions, durable-cache, preview, party-document-actions, pick-file
  via File.pickFileAsync + one stable pickup copy, export-report via the
  XLSX Save-As flow). The obsolete native-capability placeholder notices
  removed from the shared surfaces (per-transport gates remain for
  platforms that cannot deliver one transport). The web variants are
  untouched — browser behavior preserved by construction.

#### Local verification (executed at this revision)
- mobile typecheck CLEAN (tsc --noEmit).
- The Expo production web export SUCCEEDS (the web graph resolves the .web
  variants; the native-only modules never enter it).
- test:web + test:core (the CI verify gates): 319 core tests + the full
  web suite — ALL PASS.
- Native compilation and runtime verification are the android workflow's
  domain (prebuild autolinks the five modules; the startup smoke runs the
  KVM emulator): dispatched once at the integrated push, per the CI
  discipline (no duplicate builds).

#### Delivery
- Commit: the native document batch (dependencies + the seven modules +
  the three shared-surface cleanups). Pushed as developerasaad
  <developer.asaad@gmail.com>. The push triggers nothing by construction.

### 2026-12-11 — THE SHELL CORRECTIONS + THE MOBILE-NATIVE CHART GEOMETRY + THE SIMPLIFIED DASHBOARD (batches 2–3 of the native-integration mandate), verified and pushed at `2d28f9d`

#### The stationary-backdrop sheet architecture (§6.3 — the architectural fix)
- ModalSheet rebuilt as THE canonical reusable bottom-sheet primitive: the RN
  Modal mounts instantly+transparently (animationType="none"); the scrim
  covers the ENTIRE viewport (statusBarTranslucent + navigationBarTranslucent)
  and stays SPATIALLY STATIONARY — only its OPACITY animates (0→40% in
  240ms; 40%→0 in 200ms); ONLY the sheet surface translates
  (windowHeight→0), native-driven (useNativeDriver — the JS thread never
  runs the animation math). Interruption-safe: every transition stops
  in-flight animations and continues from the CURRENT position; the sheet
  stays mounted through the closing animation. Android Back + outside-press
  dismissal, accessibilityViewIsModal, reduce-motion collapse, the exact
  reported bottom inset as the sheet's clear (zero respected).
- All ~28 business sheets migrate automatically — the primitive is the one
  shared frame (the mandate's "do not fix only the Create sheet").
- CreateSheet: the FOURTH action added — Create Proforma opens the existing
  quotation editor DIRECTLY (/proformas/new); the compact professional
  composition (simple Create heading + explicit close; the redundant
  "What would you like to do?" removed); the FY read-only gate and
  auth semantics preserved.

#### The correct Android system-inset contract (§5)
- navBarBottomPad returns EXACTLY the reported inset — the SPACE.xs fallback
  when the inset is zero is REMOVED (zero is respected: the web target, the
  already-excluded gesture areas). The ONE derivation propagates to the
  BottomNav bar, useShellContentInsets (the tab content insets) and the FAB
  offset — the app bar and the Android system navigation area remain
  independent layout regions; the white bar extends visually into the
  system area (edge-to-edge) with its interactive row above the controls.
- The audit confirmed the single-application policy already holds across
  the shell (chrome owns its insets; full-bleed screens own theirs; sheets
  own the bottom inset inside the frame).

#### The mobile-native chart geometry (§10 — the desktop-scale correction)
- TrendChart NO LONGER scales a 640×220 desktop viewBox by aspect ratio
  (88dp usable plot on a 360dp screen). The geometry derives from the
  MEASURED dimensions: full content width + a deliberate 244dp plot band,
  every coordinate (paddings, bars, labels) in dp at 1:1.
- Dense daily timelines (≤31 buckets) keep usable bar widths through a
  24dp minimum group width with HORIZONTAL SCROLLING — never squeezed;
  monthly timelines fit naturally.
- NATIVE TAP INSPECTION: per-bucket touch targets; a tap recedes the
  other groups and anchors a small in-plot tooltip with the EXACT
  authoritative values (full en-IN money) — an absolute overlay that never
  reflows the chart; the selected bucket's axis label emphasizes.
- The Payment Overview semicircle scales to the measured width (200–340dp)
  — the percentage and its values immediately readable (§10.5).
- The Analytics trend tabs (Sales/Money/Purchase) re-export TrendChart —
  the corrected primitive serves them all.

#### The simplified dashboard cards (§9 — BOTH targets)
- Sales/Purchases: the period caption repetition REMOVED (the global
  selector establishes the period); the phone-count row and Today stay
  clearly separated; Today OMITS entirely in historical-FY contexts
  (mobile now wires the historical flag).
- Receivables/Payables: "Outstanding now · Across financial years" → the
  concise "All FYs · Outstanding now"; closing/synthesized/unavailable
  distinctions preserved.
- The partially-paid inclusion explanation moved into ACCESSIBLE CONTEXTUAL
  HELP (title/aria on web; accessibilityLabel/Hint on mobile) — no printed
  footnote.
- The one web test that encoded the OLD copy updated to the corrected
  contract (dashboardSections: 2× Financial Year — selector + context row;
  2× "All FYs · Outstanding now"; the printed inclusion note asserted
  absent). Full suites re-run: web 550/550 PASS, core 319/319 PASS.

#### Rendered verification (the §13 Expo web export — the honest scope)
- The production web export rebuilt against the authorized TEST origin
  (fusionone-backend.fusiongadgets.in — the same non-secret origin CI
  inlines) and served from dist; the unauthenticated entry resolves to the
  login surface at ALL mandated viewports (320×720, 360×800, 393×852,
  412×915, 432×960, landscape 852×393, tablet 768×1024, text-scaled
  393×852) with ZERO page errors, no horizontal overflow, and no clipped
  elements (programmatic geometry audit). Re-run after every batch.
- The honest limitation (§13.4): no legitimate authenticated TEST session
  exists in this environment and authentication is operator-owned — the
  authenticated surfaces (dashboard, registers, the Create sheet, the
  document actions) are browser-verified only to the extent the login
  surface + the login-driven layout permit; the native Android behaviors
  (share panel, print window, SAF, the PDF renderer, the system inset
  modes, the physical refresh rate) belong to the android workflow's
  emulator smoke + the operator's device acceptance.

#### Delivery (batches 2–3)
- Two commits pushed as developerasaad <developer.asaad@gmail.com>:
  07fcc40 (the sheet architecture + the inset contract + the Create sheet)
  and 2d28f9d (the chart geometry + the dashboard simplification). The
  archive refreshed at 2d28f9d after each push.
- The CI verification dispatches at the integrated head (no queued or
  running duplicates — inspected first): Android #48631263042 and
  Desktop #48631270555, test=true / publish=false / ref=main. Server NOT
  dispatched (no backend change — the batch is mobile+web only). The
  Android run is the CRITICAL native gate: it compiles the five new native
  modules through prebuild+gradle and runs the KVM emulator startup smoke.
  Results recorded below.

### 2026-12-11 — THE INTEGRATED REMOTE VERIFICATION COMPLETE: Android #48631263042 and Desktop #48631270555 GREEN (test=true, publish=false); the new native stack compiled, the emulator startup smoke passed, the artifacts checksum-verified

#### Android #48631263042 (the native document batch's CRITICAL gate) — GREEN
- verify-mobile SUCCESS at the resolved `09d75db` (the reference-resolution
  contract resolved the LIVE main head — the dispatch preceded the final
  MoneyText push by minutes, so the run verified the COMPLETE integrated
  update: all four batches): mobile typecheck (the full native document
  code + the shell/chart/typography corrections), the shared-core
  contract suite, the Expo production web export.
- native-startup-smoke SUCCESS on the KVM x86_64 emulator: install → cold
  launch → splash dismissal → login surface rendered → NO fatal native or
  JavaScript startup exceptions → offline recovery → warm restart — with
  the FIVE new native modules compiled in (expo-file-system's new
  File/Directory API stack, expo-sharing, expo-print, react-native-pdf
  7.0.5 + pdfiumandroid, react-native-blob-util 1.2.0). The evidence
  artifact (login/offline/recovered screenshots + logcat) is retained.
- build-android-standalone SUCCESS: `FUSION-ONE-build-09d75db-android-arm64.apk`
  (43,227,113 bytes) + `.sha256` — verified locally: a valid Android
  package (APK, gradle app-metadata), 1,232 entries, the arm64-v8a
  native set PRESENT INCLUDING libpdfium.so + libpdfiumandroid.so (the
  PDF renderer compiled), the embedded Hermes bundle asserted, and the
  SHA-256 companion verified OK (7cc9fd97…). react-native-blob-util 1.2.0
  ships NO .so by design (a pure-Kotlin module — its classes live in the
  dex; its absence from lib/ is expected, confirmed from its package
  layout).
- The startup smoke validates the unauthenticated lifecycle only (the
  mandate's honesty boundary): the authenticated document actions (the
  PDF viewer, Save As, Share, Print) remain the operator's device
  acceptance — nothing in these runs logs in or touches accounts.

#### Desktop #48631270555 — GREEN at the resolved `a584047`
- verify-frontend SUCCESS (web typecheck, lint, the complete Vitest suite
  — 550 tests including the corrected dashboard contract — the shared-core
  contract tests) + build-windows-x64 SUCCESS:
  `FUSION-ONE-build-a584047-windows-x64-setup.exe` (3,659,890 bytes) +
  `.sha256` — verified locally (8eec54fc…).
- The Windows artifact's web+core revision (a584047) is byte-identical
  in content to 09d75db (the intervening commit is mobile-only — the
  MoneyText component; the mobile changes are verified by the Android
  run's own gate). No duplicate desktop dispatch for the same web
  content — the no-duplicate-build discipline.

#### Publication gating + no-trigger facts (verified from the live runs)
- publish=false everywhere: every publication step (the tag fetch, the
  release checkout verification, the Android signing gate, the publish)
  SKIPPED in both runs; nothing published, no release created, no tag
  pushed, nothing deployed. The newest release remains v2.0.13.
- Both runs are workflow_dispatch; the pushes of the batches triggered
  NOTHING (no push/tag triggers exist in fact).
- No duplicate builds: exactly ONE verification set after the integrated
  push (Android + Desktop; Server NOT dispatched — no backend change in
  any batch, and no backend artifact is required by the mandate for a
  frontend/mobile-only update).

#### Session state / handover
- main == origin/main at 09d75db, clean tree, commits authored exclusively
  as developerasaad <developer.asaad@gmail.com>, no force-push, no
  history rewrite, no AI co-author attribution.
- The archive is refreshed at the session head into /home/sync/repo.tar
  (the boot-restored slot, outside the repository root).
- Remaining operator-owned: the authenticated device acceptance of the
  native document actions (viewer, Save As, Share, Print), the physical
  refresh-rate feel, and the v2.1.0 coordinated release (the stable
  publication gate — an existing version tag + the operator's Android
  release-keystore secrets).

### 2026-12-11 — THE COMPREHENSIVE STABILIZATION RESIDUE: the dashboard content cleanup, the register density/scrolling work and the document lifecycle corrections (§7–§9 of the stabilization mandate), verified and committed at the integrated head

#### The baseline
- main == origin/main at 09f5d93 (the planning revision of the stabilization
  mandate), clean tree; the working tree restored from /home/sync/repo.tar.
  The audit against the ACTUAL source distinguished the confirmed residual
  defects from the work earlier batches had already landed.

#### §7.1 — the summary-card phone-count rows removed (BOTH targets)
- The "Phones sold"/"Phones purchased" caption/count rows removed from the
  mobile and web SummaryCards (the registers and the Analytics workspace own
  device counts). The Today monetary row stays (current-FY contexts);
  historical browsing omits the whole secondary region — never an empty
  bordered box. The four-card arrangement, primary values, outstanding
  counts, captions and retention contracts unchanged.

#### §7.2 — the Business Activity totals footer removed (BOTH targets)
- The monetary totals footer beneath the graph removed from both
  BusinessActivityCards — the summary cards already state the period's
  totals, the in-chart legend (inside the shared TrendChart) stays, the
  graph plus its legend carry the information. NOT merged with the legend.

#### §7.3 — the Payment Overview paidAmount duplication corrected (BOTH targets)
- The context line under the semicircle now states "Payable <totalPayable>
  <period>" — paidAmount appears exactly ONCE (the Received/Paid figure in
  the balanced row). The Sales/Purchases tabs, the semicircle, the
  document-state counts and the backend-authoritative percentage semantics
  (unavailable ≠ 0%) unchanged; the complete accessible description keeps
  the full paid-of-payable context.

#### §8.1 — the zero-due presentation removed
- Mobile Sales/Purchases rows render the Due line only for a meaningful
  POSITIVE outstanding balance; the web registers' Due cell renders the
  muted nothing-outstanding dash instead of "0.00 Rs.".

#### §8.2 — the canonical pending rows (the eight registers)
- Sales, Purchases, Proformas, Payments, Inventory, Parties, Exchange and
  Account History now render their first loads through the SAME canonical
  row cards with slot-matched placeholders (the independently constructed
  RegisterSkeleton layouts removed — no second loading-only record design).
  List virtualization, pagination and the shared scroll-to-load contract
  unchanged.

#### §8.3 — the synchronized collapsible search (the six searchable registers)
- The ONE shared CollapsibleSearch region (mobile/src/features/list/):
  the search collapses as the records scroll up beneath it and reveals the
  moment the scroll direction reverses — no return to the top needed.
  The existing scroll position is the only controlling input: hysteresis
  thresholds (24dp down past the anchor below the top zone, 12dp up, always
  expanded near the top), React state updates ONLY on actual toggles, one
  Animated.timing over a single progress value (height+opacity, 200ms).
  Focus suppresses collapse (an active typing session never loses its
  field); the hidden region cannot intercept touches (pointerEvents none)
  and hides from accessibility traversal; pull-to-refresh, pagination,
  short/empty lists and insets fall out of the scroll contract; the query
  and selected filters are NEVER reset. Sales, Purchases, Proformas,
  Payments, Inventory (search + status-filter toolbar as one coordinated
  row) and Parties adopted it. Desktop registers unchanged.

#### §9.2 — the document actions' permanent structure
- DocumentActionsSection's `if (!renderable) return null` removed — the
  predefined action surface stays structurally present while the document
  metadata resolves: the pending detail (version undefined) renders the
  disabled actions in their allocation (Preview carries the acquisition
  spinner); the confirmed non-renderable document keeps the disabled
  actions under the parent heading's truthful note. WhatsApp send is
  disabled until the document is resolved and renderable. The obsolete
  "next-build capability" comments removed (the native transports are real
  since e1c1320) — also the false "Sharing quotation PDFs arrives with the
  documents batch" seam note on the proforma register.

#### §9.5 — the artifact lifecycle and version-staleness truth
- useInvoiceArtifact tracks the authoritative version the in-hand blob was
  acquired for; `isReady` now requires the version match — an artifact of a
  SUPERSEDED version (a version change whose refresh fails, or while the
  new acquisition is in flight) stays viewable but is NEVER exportable as
  the latest version; the same-version refresh failure keeps the in-hand
  artifact usable. DocumentActionsSection renders the acquisition error
  for first-load AND background refresh failures with the truthful
  same-version/superseded context line and its own Retry (the old display
  swallowed refresh failures behind status 'ready'). The preview surface
  gates its Save/Share/Print row on the same staleness identity with the
  truthful note (the web variant states it above the viewer).

#### Local verification (executed at this revision)
- mobile typecheck CLEAN; web typecheck CLEAN; core typecheck CLEAN.
- test:web 550/550 PASS (the dashboard contract tests updated to the
  corrected presentation); test:core 319/319 PASS.
- The Expo production web export SUCCEEDS; the rendered-verification
  harness re-run against the authorized TEST origin: the login surface at
  ALL mandated viewports (320/360/393/412/432, landscape 852×393, tablet
  768×1024, text-scaled 393×852) with ZERO page errors and a clean console
  audit. Screenshots remain session-local evidence (not committed).
- The authenticated surfaces and the native document transports remain the
  android workflow's startup-smoke + the operator's device acceptance
  (the honesty boundary of §13.4).

#### Delivery
- Three commits at the integrated head: the dashboard content cleanup
  (7aac288), the register density/canonical-rows/collapsible-search batch
  (232249b) and the document lifecycle batch (16e1c0d) — pushed as
  developerasaad <developer.asaad@gmail.com>. The pushes trigger nothing
  by construction (dispatch-only workflows in fact).

### 2026-12-11 — THE INTEGRATED REMOTE VERIFICATION COMPLETE: Android #48795131694 and Desktop #48795136494 GREEN at the stabilization-residue head 077a0d6 (test=true, publish=false); the release assessment recorded

#### The dispatch discipline (inspected first)
- No queued or running duplicates at the dispatch moment: the newest runs
  (Android #48631263042 / Desktop #48631270555, green at 2d28f9d) were
  completed 2026-12-10. ONE verification set dispatched for the new
  integrated head 077a0d6 — Android + Desktop (test=true, publish=false,
  ref=main). Server NOT dispatched: none of the four commits touches the
  backend (mobile+web only), and the no-duplicate-build discipline holds.

#### Android #48795131694 — GREEN at the resolved 077a0d6c
- verify-mobile SUCCESS: mobile typecheck (the CollapsibleSearch region,
  the eight canonical register rows, the document lifecycle corrections),
  the shared-core contract suite, the Expo production web export.
- native-startup-smoke SUCCESS on the KVM x86_64 emulator: install → cold
  launch → splash dismissal → login surface → no fatal native or JavaScript
  startup exceptions → offline recovery → warm restart, with the five native
  document modules compiled in. The evidence artifact
  (fusion-one-startup-smoke-evidence) is retained.
- build-android-standalone SUCCESS:
  `FUSION-ONE-build-077a0d6-android-arm64.apk` (42 MB) + `.sha256` —
  the checksum companion verified in the live run log
  (sha256sum -c → OK; APK SHA-256
  469b15eea9734420bedd4f47e1e89ed669ab76913df76059aa8b183cb2edb5f8),
  uploaded as the workflow artifact 'fusion-one-android-apk'.
- Publication gating verified from the live log: publish=false — every
  publication step skipped, nothing published, no tag, no release; the APK
  is CI-debug-signed (the installable verification artifact, never the
  distribution signing). The startup smoke validates the unauthenticated
  lifecycle only (§13.4's honesty boundary).

#### Desktop #48795136494 — GREEN at the resolved 077a0d6c
- verify-frontend SUCCESS (web typecheck, lint, the complete Vitest suite —
  550 tests including the corrected dashboard contracts — the shared-core
  contract tests) + build-windows-x64 SUCCESS (the
  fusionone-windows-installer artifact, 3,649,179 bytes uploaded).

#### The release assessment (§15) — the exact remaining blockers
The implementation, the version declarations (mobile 2.1.0, app.json 2.1.0,
tauri.conf.json 2.1.0 — the declarations the release gates verify) and the
CI verification are complete. The v2.1.0 coordinated release remains
operator-owned on exactly these gates:
1. The operator's AUTHENTICATED DEVICE ACCEPTANCE of the native document
   actions (§13.3: open a real sales-invoice PDF, Save through the Android
   storage selection, Share the readable attachment, the print interface)
   — no legitimate authenticated test session exists in this environment
   and authentication is operator-owned; nothing here logs in or touches
   accounts.
2. The operator's ANDROID RELEASE KEYSTORE secrets
   (ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD,
   ANDROID_KEYSTORE_ALIAS, ANDROID_KEY_PASSWORD) — the repository-secrets
   API is not readable with the operator PAT (HTTP 403), and android.yml
   by design refuses an unsigned publication (the loud error path). The
   Windows installer needs no signing secret.
3. The v2.1.0 tag itself — §15.2's immutable-release rule binds the tag to
   the exact verified revision; the verified revision is 077a0d6c3d28cbe
   (both runs green there). The tag is created at the release dispatch
   (resolve-release requires an EXISTING strict version tag) by the
   operator once gates 1–2 are satisfied — publishing before the
   acceptance/signing gates would misrepresent an unaccepted artifact as
   production-ready, which §15.4 explicitly forbids.

#### Session state / handover
- main == origin/main at 077a0d6, clean tree, commits authored exclusively
  as developerasaad <developer.asaad@gmail.com>, no force-push, no history
  rewrite, no AI co-author attribution.
- The archive refreshed at the session head into /home/sync/repo.tar (the
  boot-restored slot, outside the repository root).

### 2026-12-11 — THE CORRECTIVE IMPLEMENTATION (the user-reported runtime defects fixed at their implementation boundaries): the rendering ownership, the dashboard period-selector geometry, the chart labels, the payment-meter caps, the register interaction, and THE NATIVE DOCUMENT BYTE CONTRACT (the root cause of the non-functional Preview/Save/Share/Print); the rendered verification rebuilt to measure the real surfaces over controlled fixtures

#### The diagnosis discipline (the canonical source first)
- The sandbox synchronized at the audit revision `2b9c2a6` (the stray
  unpushed screenshot commit dropped — session-local evidence is never
  committed; the repository's own recorded convention). Everything below
  was diagnosed against the CURRENT locked dependency sources, never
  assumed from browser behavior.

#### The shared-boundary root cause (the device evidence confirmed)
- The user's device error `undefined is not a function` on Print traced to
  `writeDeliveryFile()`'s `blob.arrayBuffer()`: React Native's Blob
  (Libraries/Blob/Blob.js of the locked RN 0.88.2) implements ONLY
  `slice`/`close` — `arrayBuffer()` does not exist. Verified in the locked
  sources; the same was verified for the whole pipeline: the durable cache's
  `new Blob([bytes])` reconstruction and every other Blob consumer sat on
  the same unsupported seam.
- The VERIFIED native-compatible path: `Response.arrayBuffer()` — on the
  browser natively, on native Android through whatwg-fetch 3.6.20's
  readBlobAsArrayBuffer → RN FileReader.readAsArrayBuffer → the ANDROID
  FileReaderModule.readAsDataURL implementation (verified in
  ReactAndroid/.../blob/FileReaderModule.kt — the module exists on Android
  with the blob-store integration). The pipeline's binary unit is therefore
  the byte-exact `Uint8Array` end to end; `File.write(string | Uint8Array |
  ArrayBuffer)` was verified in the locked expo-file-system 58.0.17 API.
- The correction landed across the whole pipeline (five coherent commits):
  client (DownloadedFile/DownloadedDocument carry `bytes`), the memory +
  durable caches (native file store + the web IndexedDB variant), the
  delivery store, the artifact ladder, the use-invoice-artifact hook, every
  action adapter (native + web), the party-document dispositions, the
  report exports and the preview surfaces. The web variants construct the
  browser Blob at their own platform boundary from the same bytes.
- The delivery store now creates ONE uniquely-scoped copy per invocation
  (a per-run directory holding the canonical filename): identical
  filenames, changed documents, concurrent operations and asynchronous
  responses can never overwrite a file another operation still consumes;
  a name-timestamp sweep bounds the store; scope transitions clear it.
- The artifact hook records the version the acquisition RETURNED (never
  the requested one); the preview's delivery write retries through its own
  attempt counter (a cached re-serve can never strand a dead viewer); the
  web preview's embed-mount race (the sheet's effect read the host ref
  before the Modal's children had mounted — the embed never appeared) is
  fixed by the DocumentEmbed component whose own mount commit guarantees
  the ref; the internal PDF version identifiers are removed from the
  invoice/bill/quotation headings.

#### The rendering ownership (the layout-instability corrections)
- MoneyText: the slot is latched ONCE from the parent-granted geometry
  (only a layout width exceeding the rendered content by margin latches);
  a formatted-value change NEVER resets the measurement and the adjustment
  is a pure function of (owned slot, current estimate) — no post-layout
  font cycle, no flash. Content-sized rows never latch (the parent adapts).
- Button: the icon-and-label structure stays mounted through loading (the
  spinner overlays the suppressed content) — the footprint is identical
  before/during/after the in-flight operation.
- The dashboard status slots render ONLY while an indication exists — the
  permanently reserved 30dp blank band is gone (a notice that appears
  expands the card within its existing content flow).
- The dashboard header owns its geometry through PREDEFINED structure
  alone: the title + period-selector row wraps on static widths only; the
  API-dependent caption owns its own full-width line beneath (retaining
  the FY metadata through period switches within one FY context; the
  selected period's range resolves independently — the previous range
  never presents as the new selection's).
- SummaryCards keys its position retention by the ACTUAL FY context (the
  hardcoded 'open' key is gone — retained positions cannot leak between
  financial-year presentations).
- The Business Activity chart: abbreviated axis labels (months for FY,
  day numbers for the month) with density derived from the MEASURED plot
  width and the label text (no forced-last collision); ONE stable plotting
  viewport (the horizontal wrapper is permanent through pending/empty/
  populated — the component tree never switches on data arrival; the
  width is measured, never assumed).
- The SettlementArc draws its cap disks explicitly (the round cap of a
  stroke IS the disk of radius strokeWidth/2 at its endpoint, in the
  gradient's endpoint colors): the settled arc continuously covers its
  starting cap at ANY positive fraction — including the near-zero arc
  whose stroked path degenerates; repeating strokeLinecap was not the fix.
- The registers: the header + search region is a FIXED region OUTSIDE the
  scrolling list — it collapses while browsing deeper and is IMMEDIATELY
  visible and reachable the moment the scroll direction reverses at ANY
  depth; the controller tracks TRUE directional movement (the extreme
  offset since the last toggle anchors the hysteresis — never comparisons
  against stored transition positions) and the region's animation cannot
  feed back into scroll detection by construction. Applied across all six
  registers; the Sales/Purchases due line renders only a PARTIAL record's
  remaining outstanding (an unpaid record's due IS its total; the badge
  states it).
- The desktop change stayed EXACTLY within the permitted scope: the
  Receivables/Payables normal-operation caption removed WITH its footprint
  (historical closing disclosures preserved), the labels simplified to
  Invoices/Bills; the desktop contract tests assert the corrected
  presentation; nothing else in /web was touched.

#### The rendered verification (rebuilt to measure, not to look)
- `scripts/verification/verify_web_export.py` now renders the ACTUAL Expo
  web export over CONTROLLED TEST FIXTURES: every /api/** request is
  intercepted in-lane (isolated from production authentication and data
  by construction — no request leaves the machine). The login surface is
  verified at all mandated viewports; the AUTHENTICATED dashboard renders
  with the fixture session and asserts BY MEASUREMENT: the period
  selector's bounding box is IDENTICAL before/during/after a 1500ms
  delayed period transition (all five phone viewports + the text-scaled
  run); the FY label is retained through the switch; the previous FY
  range never presents as the new selection's; chart axis labels never
  intersect; the Business Activity and Payment Overview frames hold
  their geometry through internal tab switches; the empty state keeps
  the permanent chart frame; the long en-IN amount renders untruncated;
  the console audit stays clean. The sales register asserts the region
  collapse/reveal visibility at depth, the search retention and the
  due-line rule; the sale detail asserts the document pipeline end to end
  (acquisition → the preview's blob embed of the REAL PDF bytes).
- FAILURES ARE GENUINE: any assertion failure or page error exits
  non-zero (the old harness's record-then-green behavior is gone). The
  CI verify-mobile job now runs this harness against its own export
  (same-origin API base, serve-static, pinned Playwright 1.57.0).
- The harness FOUND AND FIXED a real defect during its own construction:
  the web preview's embed-mount race (above) — exactly the class of
  defect final-loaded screenshots cannot see.

#### Local verification (executed at the integrated head)
- typecheck: web CLEAN, core CLEAN, mobile CLEAN.
- test:web 550/550 PASS (the dashboard contracts updated to the corrected
  presentation); test:core 319/319 PASS; web lint 0 errors.
- The Expo production web export SUCCEEDS; the rendered verification
  suite PASSES end to end (login, dashboard geometry, register,
  document pipeline — all viewports, zero page errors).
- The native runtime behaviors (the Android transports, the meter's cap
  coverage at real fractions) are compiled into the APK below; the
  physical-device acceptance remains the operator's (the honesty boundary).

#### The version and the build
- The release-history-derived version for the corrected build: **2.1.1**
  (v2.0.2–v2.0.9 are the published tags; 2.1.0 was declared but never
  tagged or published and its artifacts were rejected for the defects
  corrected here — a different APK under the same version would
  misrepresent what the operator tested). mobile/package.json, app.json
  and tauri.conf.json advance to 2.1.1.
- The corrected standalone Android APK is built from this integrated
  commit through the existing android workflow (test=true,
  publish=false — the dispatch-only contract; nothing is published).

### 2026-12-11 — THE CORRECTED BUILD DELIVERED: Android #48829304711 and Desktop #48822468864 GREEN at the integrated corrective head 7946159 (test=true, publish=false) — the rendered verification ran IN CI for the first time; the installable APK artifact staged with its verified checksum

#### The dispatch discipline (inspected first)
- No queued or running duplicates at any dispatch moment. The first
  dispatch pair resolved at 381b39d (before the harness's checkout-relative
  evidence path landed at 42b5997): the android verify-mobile of that run
  died at `Playwright does not support chromium on ubuntu26.04-x64` —
  today's ubuntu-latest image rolled past Playwright 1.57's build set —
  and the linux runners of the android + desktop workflows are now PINNED
  to ubuntu-24.04 (7946159; reproducibility maintenance of the three
  established workflows, no architecture change). The superseded pair was
  cancelled/failed and re-dispatched ONCE at the corrected tip.
- Android run#6 (48822463851) then failed its startup smoke with a
  `System UI isn't responding` ANR of the EMULATOR's own SystemUI process
  — the app bundle had started cleanly (`Running "main"`, zero JS or native
  fatal exceptions in the captured logcat; the login render was blocked BY
  the frozen SystemUI, not causing it) — an environment-class failure of
  the hosted runner allocation, not a source defect. One fresh-runner
  re-dispatch (run#7) was the correction; it passed end to end.

#### Android #48829304711 — GREEN at the resolved 7946159
- verify-mobile SUCCESS: mobile typecheck, the shared-core contract
  suite, the Expo production web export, and — FOR THE FIRST TIME IN CI —
  the rendered verification harness over the intercepted fixture
  transport (the login surface at every mandated viewport, the
  authenticated dashboard's MEASURED period-selector geometry through a
  delayed transition, the chart-label non-intersection, the internal tab
  switches, empty data, the long amount, the register's collapse/reveal +
  search retention + due-line rule, and the document pipeline's preview
  embed of the real PDF bytes) — genuine-failure semantics live in the
  gate.
- native-startup-smoke SUCCESS on the KVM x86_64 emulator: install →
  cold launch → splash dismissal → login surface → no fatal native or
  JavaScript startup exceptions → offline recovery → warm restart, with
  the five native document modules compiled in. The evidence artifact
  (fusion-one-startup-smoke-evidence) is retained.
- build-android-standalone SUCCESS:
  `FUSION-ONE-build-7946159-android-arm64.apk` (42 MB) + `.sha256` —
  the checksum companion verified in the live run log (sha256sum -c → OK;
  APK SHA-256
  203b4639bfb0e6d59384414de09bb1ab1425aa94fd70345e5f4abbb0f8584a0e),
  uploaded as the workflow artifact `fusion-one-android-apk`
  (artifact id 16550217380).
- Publication gating verified from the live log: publish=false — every
  publication step skipped, nothing published, no tag, no release; the
  APK is CI-debug-signed (the installable verification artifact, never
  the distribution signing).

#### Desktop #48822468864 — GREEN at the resolved 7946159
- verify-frontend SUCCESS (web typecheck, lint, the complete Vitest
  suite — 550 tests including the corrected dashboard contracts — the
  shared-core contract tests) + build-windows-x64 SUCCESS.

#### Session state / handover
- main == origin/main at 7946159, clean tree, commits authored
  exclusively as developerasaad <developer.asaad@gmail.com>, no
  force-push, no history rewrite, no AI co-author attribution.
- The archive refreshed at the session head into /home/sync/repo.tar.
- The operator's device acceptance of the corrected APK remains the
  release gate (the v2.1.1 device-acceptance artifact); the release
  keystore secrets remain operator-owned — the release publication path
  is unchanged and untouched.
