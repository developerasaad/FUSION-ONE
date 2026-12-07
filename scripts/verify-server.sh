#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — canonical server verification (repository-owned).
#
# The ONE verification gate for the Go backend. Every check below is
# mandatory, runs in this fixed order, and the first failure stops the run.
# There are deliberately NO skip knobs: no environment variable weakens,
# disables, or suppresses any check (a "VERIFICATION_SKIP_RACE=1"-style
# escape hatch does not exist and must not be added).
#
#   1. go mod verify           module-cache integrity for server/go.sum
#   2. gofmt -l .              formatting gate — any listed file is a failure
#   3. go build ./...          the whole module compiles
#   4. go vet ./...            static analysis
#   5. go test -p 1 … ./…      full suite, one package at a time (the
#                               deterministic repository gate — see below)
#   6. go test -race … ./…     the same suite under the race detector
#                               (CGO_ENABLED=1; needs a C compiler)
#   7. govulncheck ./…         Go vulnerability scan (pinned tool — below)
#
# Database integration tests read server/.env for SUPABASE_DB_URL. This
# script does NOT depend on any local credentials file and never fabricates
# a database:
#
#   * FUSIONONE_TEST_DB_URL set (and server/.env absent) → a temporary
#     server/.env pointing at that URL is written for this run and removed
#     afterwards;
#   * server/.env already present → used as-is (never written, never removed);
#   * neither → the integration tests fail loudly; a clear operator note is
#     printed before `go test` explaining what a PostgreSQL target requires.
#
# govulncheck is pinned: when not already on PATH it is installed with
#     go install golang.org/x/vuln/cmd/govulncheck@v1.10.0
# into the gitignored repo-local tools dir .ztmp/tools/bin (GOBIN override),
# so the pinned version — not whatever a machine happens to carry — governs
# the gate. The pin is v1.10.0 and NOT v1.1.4 deliberately: govulncheck
# v1.1.4 vendors x/tools@v0.29.0, whose SSA builder panics on this module
# under the go 1.27.3 toolchain ("panic: unexpected expr: *ast.KeyValueExpr"
# — verified), i.e. the older pin cannot scan this repository at all.
#
# Usage:
#   bash scripts/verify-server.sh
#   FUSIONONE_TEST_DB_URL=postgresql://user:pw@host:5432/db \
#     bash scripts/verify-server.sh
#
# Exit status: 0 only when ALL checks passed.

set -euo pipefail

# ── 1. Resolve the repository layout relative to this script ─────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SERVER_DIR="$REPO_ROOT/server"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

if [ ! -f "$SERVER_DIR/go.mod" ]; then
  fail "$SERVER_DIR/go.mod not found — run this script from a FUSION ONE checkout."
fi

# ── 2. Toolchain (Go from PATH; repo-local pinned toolchain as fallback) ─────
# GitHub Actions provides go via actions/setup-go on PATH. A checkout that
# carries the repository's pinned toolchain (.toolchain/go — see
# IMPLEMENTATION_PROGRESS.md) works too. Anything else is a clear error.
if ! command -v go >/dev/null 2>&1 && [ -x "$REPO_ROOT/.toolchain/go/bin/go" ]; then
  export PATH="$REPO_ROOT/.toolchain/go/bin:$PATH"
fi
command -v go >/dev/null 2>&1 \
  || fail "go is not available. Install Go (server/go.mod declares 1.27.4) or make a toolchain available in PATH."
echo "── Go toolchain: $(go version)"

# The race-detector run (check 6) requires CGO and a working C compiler.
# Detect it up front so the failure is a clear message, not a compiler error
# in the middle of the test suite.
if ! command -v gcc >/dev/null 2>&1 && ! command -v cc >/dev/null 2>&1; then
  fail "no C compiler (gcc/cc) found — 'go test -race' (CGO_ENABLED=1) needs one; install gcc."
fi

# ── 3. Integration-test database wiring ───────────────────────────────────────
# server/.env is never read by this script itself; the Go integration tests
# read it for SUPABASE_DB_URL. With FUSIONONE_TEST_DB_URL provided (and no
# existing server/.env) a temporary file is written for the test run and
# removed on exit. An existing server/.env is left untouched. No database is
# ever fabricated here.
SERVER_ENV="$SERVER_DIR/.env"
CREATED_SERVER_ENV=0
if [ -n "${FUSIONONE_TEST_DB_URL:-}" ] && [ ! -f "$SERVER_ENV" ]; then
  printf 'SUPABASE_DB_URL=%s\n' "$FUSIONONE_TEST_DB_URL" > "$SERVER_ENV"
  CREATED_SERVER_ENV=1
fi
cleanup() {
  if [ "$CREATED_SERVER_ENV" = "1" ]; then
    rm -f "$SERVER_ENV"
  fi
}
trap cleanup EXIT

# ── 4. The mandatory checks, in order, each with a banner ────────────────────
cd "$SERVER_DIR"

echo ""
echo "══ [1/7] go mod verify ══════════════════════════════════════════════════"
go mod verify || fail "go mod verify failed — the module cache does not match server/go.sum; run 'go mod download' / 'go mod tidy' and retry."

echo ""
echo "══ [2/7] gofmt (any listed file is a failure) ════════════════════════════"
UNFORMATTED="$(gofmt -l .)"
if [ -n "$UNFORMATTED" ]; then
  echo "ERROR: gofmt is needed on the following files (run gofmt -w):" >&2
  printf '%s\n' "$UNFORMATTED" >&2
  fail "gofmt check failed — unformatted files listed above."
fi
echo "   clean (gofmt -l . lists nothing)"

echo ""
echo "══ [3/7] go build ./... ═════════════════════════════════════════════════"
go build ./... || fail "go build ./... failed."

echo ""
echo "══ [4/7] go vet ./... ═══════════════════════════════════════════════════"
go vet ./... || fail "go vet ./... reported findings."

# Operator note (required before the test runs): the database story.
echo ""
echo "══ [5/7] go test (full suite, packages sequential) ══════════════════════"
if [ "$CREATED_SERVER_ENV" = "1" ]; then
  echo "   integration DB: temporary server/.env written from FUSIONONE_TEST_DB_URL"
  echo "   (removed automatically when this run ends — server/.env did not exist)"
elif [ -f "$SERVER_ENV" ]; then
  echo "   integration DB: existing server/.env found (SUPABASE_DB_URL from it)"
else
  echo "   NOTE — no PostgreSQL target is configured for the integration tests:" >&2
  echo "   they read server/.env (SUPABASE_DB_URL) and will fail loudly." >&2
  echo "   Provide one of:" >&2
  echo "     * export FUSIONONE_TEST_DB_URL=postgresql://…  (this script wires" >&2
  echo "       server/.env for the run, then removes it), or" >&2
  echo "     * a pre-created server/.env with SUPABASE_DB_URL." >&2
  echo "   This script does NOT fabricate a database." >&2
fi
# -p 1 (one test package at a time) is the repository's canonical
# deterministic full-suite gate — see IMPLEMENTATION_PROGRESS.md: the shared
# test pooler has a hard 15-client limit and unbounded package parallelism
# reliably overflows it; the alphabetical sequential order is also what the
# analytics/reports baseline-quiescence discipline expects. Nothing is
# weakened: the same tests, the same assertions.
go test -p 1 -count=1 -timeout 45m ./... || fail "go test failed (unit + database integration suites)."

echo ""
echo "══ [6/7] go test -race (full suite again, under the race detector) ═══════"
# CGO is required by the race detector; a C compiler was verified in §2.
CGO_ENABLED=1 go test -race -p 1 -count=1 -timeout 60m ./... \
  || fail "go test -race failed (data race, test failure, or integration failure)."

GOVULNCHECK_PIN="v1.10.0" # x/tools@v0.53.0 — the oldest line that scans this Go 1.27.4 module

echo ""
echo "══ [7/7] govulncheck (pinned $GOVULNCHECK_PIN) ══════════════════════════════"
if ! command -v govulncheck >/dev/null 2>&1; then
  echo "   govulncheck not on PATH — installing the pinned version $GOVULNCHECK_PIN"
  echo "   (go install golang.org/x/vuln/cmd/govulncheck@$GOVULNCHECK_PIN into the"
  echo "    gitignored repo-local dir $REPO_ROOT/.ztmp/tools/bin; see the header for"
  echo "    why this pin and not v1.1.4)"
  mkdir -p "$REPO_ROOT/.ztmp/tools/bin"
  GOBIN="$REPO_ROOT/.ztmp/tools/bin" \
    go install "golang.org/x/vuln/cmd/govulncheck@$GOVULNCHECK_PIN" \
    || fail "go install govulncheck@$GOVULNCHECK_PIN failed (network/toolchain problem?)."
  export PATH="$REPO_ROOT/.ztmp/tools/bin:$PATH"
fi
echo "   govulncheck: $(command -v govulncheck)"
govulncheck ./... || fail "govulncheck reported vulnerabilities (or failed) — see the output above."

echo ""
echo "ALL CHECKS PASSED"
