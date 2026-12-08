#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.
#
# FUSION ONE — dashboard read-architecture benchmark driver (§ query-plan
# verification). Rebuilds a disposable ISOLATED bench database (never the
# baseline or hosted databases), loads the representative multi-FY fixture
# volumes, then measures every dashboard section's real SQL with
# EXPLAIN (ANALYZE, BUFFERS) repeated runs (p50/p95), BEFORE and AFTER the
# candidate index set, plus a payment-write overhead probe.
#
# Requires go + psql + bun + python3 on PATH, and PostgreSQL at
# PGHOST/PGPORT (local toolchain instance by default).

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PGBIN="${PGBIN:-$(dirname "$(command -v psql)")}"
export PGHOST="${PGHOST:-127.0.0.1}"
export PGPORT="${PGPORT:-54329}"
export PGUSER="${PGUSER:-postgres}"
BENCH_DB="${BENCH_DB:-fusionone_bench}"
# The local toolchain instance authenticates with trust; the migration
# runner's DSN parser requires a credential component, so a non-secret
# placeholder password rides the URL (never a real credential).
ADMIN_DSN="postgresql://${PGUSER}:bench-placeholder@${PGHOST}:${PGPORT}/${BENCH_DB}"
RUNS="${RUNS:-30}"

fail() { echo "ERROR: $*" >&2; exit 1; }
command -v psql >/dev/null || fail "psql required"
command -v bun >/dev/null || fail "bun required"
command -v python3 >/dev/null || fail "python3 required"

echo "── 1/4 rebuild the isolated bench database ──────────────────────────"
psql -d postgres -c "DROP DATABASE IF EXISTS ${BENCH_DB}" -c "CREATE DATABASE ${BENCH_DB}" >/dev/null

# The platform shim + the canonical migration chain through the REAL runner
# contract (explicit --env environment file carrying the privileged DSN —
# the same secure temp-file lifecycle the CI bootstrap uses).
MIG_ENV="$(mktemp)"
trap 'rm -f "$MIG_ENV"' EXIT
printf 'SUPABASE_DB_URL=%s\n' "$ADMIN_DSN" >"$MIG_ENV"
chmod 600 "$MIG_ENV"
( cd "$REPO_ROOT" && psql -d "$BENCH_DB" -v ON_ERROR_STOP=1 \
    -f database/tools/supabase-platform-shim.sql >/dev/null )
( cd "$REPO_ROOT/database/tools" && bun run apply.ts --env "$MIG_ENV" >/dev/null )
rm -f "$MIG_ENV"; trap - EXIT

echo "── 2/4 load the representative fixtures ─────────────────────────────"
psql -d "$BENCH_DB" -v ON_ERROR_STOP=1 -q -f "$REPO_ROOT/scripts/bench/fixtures.sql" >/dev/null

echo "── 3/4 measure the section workloads (BEFORE the candidate indexes) ─"
python3 "$REPO_ROOT/scripts/bench/measure.py" --phase before --runs "$RUNS"

echo "── 4/4 apply the candidate indexes and re-measure ───────────────────"
psql -d "$BENCH_DB" -v ON_ERROR_STOP=1 -q \
  -c "CREATE INDEX idx_bench_sales_fy_date ON public.sales (financial_year_id, date) WHERE status = 'active'" \
  -c "CREATE INDEX idx_bench_purchases_fy_date ON public.purchases (financial_year_id, date) WHERE status = 'active'" \
  -c "CREATE INDEX idx_bench_sales_due ON public.sales (due) WHERE status = 'active' AND due > 0" \
  -c "CREATE INDEX idx_bench_purchases_due ON public.purchases (due) WHERE status = 'active' AND due > 0"
psql -d "$BENCH_DB" -q -c "ANALYZE" >/dev/null

python3 "$REPO_ROOT/scripts/bench/measure.py" --phase after --runs "$RUNS"

echo "── bench complete ───────────────────────────────────────────────────"
