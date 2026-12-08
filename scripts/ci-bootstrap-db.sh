#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — CI database bootstrap (repository-owned).
#
# Provisions the disposable CI PostgreSQL service into the SAME state the
# verified integration environment uses, so the canonical verification
# (scripts/verify-server.sh) runs against a real, baseline-seeded database:
#
#   1. the Supabase platform shim (auth/storage/extensions schemas + roles)
#   2. the full canonical migration chain (database/tools/apply.ts)
#   3. the fusion_app runtime role password (a CI-only throwaway value)
#   4. the staff fixture user
#   5. server/.env + database/tools/.env (the CI database + dummy object
#      storage — SEND stays disabled; nothing touches R2 in CI)
#   6. the Go server booted against the CI database
#   7. the deterministic test baseline (seed-test-baseline.ts through the
#      REAL application API)
#   8. the server stopped — the tests then run exactly like locally
#
# Never contacts production; never reads local credentials files; every
# value it writes is a CI-scoped throwaway.
#
# Usage (from the repository root, with the postgres service reachable):
#   POSTGRES_HOST=postgres POSTGRES_DB=postgres POSTGRES_USER=postgres \
#     POSTGRES_PASSWORD=postgres bash scripts/ci-bootstrap-db.sh
#
# Requires: go + psql + bun on PATH.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PGHOST="${POSTGRES_HOST:-postgres}"
PGPORT="${POSTGRES_PORT:-5432}"
PGDB="${POSTGRES_DB:-postgres}"
PGUSER="${POSTGRES_USER:-postgres}"
PGPASSWORD="${POSTGRES_PASSWORD:-postgres}"
ADMIN_DSN="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${PGDB}"

# CI-scoped throwaway values (never real credentials).
APP_ROLE_PASSWORD="CiFusionAppThrowaway2026x"
OTP_HMAC_KEY_B64="Q2lUaHJvd2F3YXlPdHBIbWFjS2V5MzJCeXRlcyEhISE="
DOCS_MASTER_KEY_B64="Q2lUaHJvd2F3YXlEb2NzTWFzdGVyS2V5MzJCeXRlcyE="

fail() { echo "ERROR: $*" >&2; exit 1; }

command -v go >/dev/null 2>&1 || fail "go is required on PATH"
command -v psql >/dev/null 2>&1 || fail "psql is required on PATH"
command -v bun >/dev/null 2>&1 || fail "bun is required on PATH"

echo "── CI database bootstrap ────────────────────────────────────────"
echo "target: ${PGHOST}:${PGPORT}/${PGDB}"

# ── 1. The Supabase platform shim ──────────────────────────────────────────
echo "1/8 platform shim"
PGPASSWORD="$PGPASSWORD" psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDB" \
  -v ON_ERROR_STOP=1 -f database/tools/supabase-platform-shim.sql >/dev/null \
  || fail "the platform shim failed"

# ── 2. The canonical migration chain ────────────────────────────────────────
echo "2/8 canonical migration chain"
# The migration runner's contract (database/tools/apply.ts): the privileged
# migration DSN is supplied ONLY through an explicitly passed environment
# file carrying SUPABASE_DB_URL. Automated callers generate that file as a
# securely permissioned temporary artifact — never the process environment,
# never a repository file — and remove it afterwards, including on failure.
# The migration credential stays entirely separate from the restricted
# fusion_app runtime credential written to server/.env below.
MIGRATION_ENV_FILE="$(mktemp)" || fail "cannot create the temporary migration environment file"
chmod 600 "$MIGRATION_ENV_FILE"
remove_migration_env() { rm -f "$MIGRATION_ENV_FILE"; }
trap remove_migration_env EXIT
printf 'SUPABASE_DB_URL=%s\n' "$ADMIN_DSN" >"$MIGRATION_ENV_FILE"
( cd database/tools && bun run apply.ts --env "$MIGRATION_ENV_FILE" ) \
  || fail "the migration chain failed"
remove_migration_env
trap - EXIT

# ── 3. The CI environment files ─────────────────────────────────────────────
# Written FIRST: the database tools hard-require database/tools/.env to
# exist (set-role-password.ts reads it unconditionally).
echo "3/8 CI server/.env + database/tools/.env"
cat > database/tools/.env <<EOF
TEST_SUPABASE_DB_URL=${ADMIN_DSN}
TEST_SUPABASE_URL=https://ci.invalid
TEST_SUPABASE_SECRET_KEY=ci-placeholder
EOF

# ── 4. The runtime role password ────────────────────────────────────────────
echo "4/8 fusion_app role password"
( cd database/tools && \
    FUSIONONE_ADMIN_DB_URL="$ADMIN_DSN" ROLE=fusion_app \
    FUSIONONE_ROLE_PASSWORD="$APP_ROLE_PASSWORD" \
    bun run set-role-password.ts ) || fail "the role password failed"

RUNTIME_DSN="postgresql://fusion_app:${APP_ROLE_PASSWORD}@${PGHOST}:${PGPORT}/${PGDB}"
cat > server/.env <<EOF
FUSIONONE_APP_ENV=development
FUSIONONE_HTTP_PORT=3001
SUPABASE_DB_URL=${RUNTIME_DSN}
FUSIONONE_ALLOWED_ORIGINS=http://localhost:3000
AUTH_OTP_HMAC_KEY=${OTP_HMAC_KEY_B64}
META_APP_ID=000000000000000
META_APP_SECRET=ci-placeholder
WHATSAPP_VERIFY_TOKEN=ci-placeholder
WHATSAPP_GRAPH_VERSION=v23.0
META_ACCESS_TOKEN=
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_WABA_ID=
R2_ENDPOINT=https://ci-object-storage.invalid
R2_ACCESS_KEY_ID=ci-placeholder
R2_SECRET_ACCESS_KEY=ci-placeholder
R2_PUBLIC_BUCKET=fusionone-assets
R2_PRIVATE_BUCKET=fusionone-private
R2_PUBLIC_BASE_URL=https://ci-assets.invalid
DOCUMENTS_MASTER_KEY=${DOCS_MASTER_KEY_B64}
EOF

# ── 6. The Go server (booted against the CI database) ────────────────────────
echo "6/8 boot the Go server"
go -C server build -o /tmp/fusionone-ci ./cmd/fusionone || fail "the server build failed"
( cd "$REPO_ROOT" && setsid /tmp/fusionone-ci > /tmp/fusionone-ci.log 2>&1 & )
for i in $(seq 1 60); do
  if curl -sf http://localhost:3001/health/ready >/dev/null 2>&1; then
    echo "   server ready"
    break
  fi
  if [ "$i" = 60 ]; then
    tail -20 /tmp/fusionone-ci.log || true
    fail "the server did not become ready"
  fi
  sleep 1
done

# ── 7. The deterministic baseline (reset → staff fixture → seed) ──────────────
echo "7/8 seed the baseline"
# Reset first: a job-local service starts empty, but a re-run (or a local
# simulation over an existing baseline) must arrive at the same state.
( cd database/tools && \
    FUSIONONE_ADMIN_DB_URL="$ADMIN_DSN" \
    bun run reset-test.ts --local-isolated ) \
  || { pkill -f /tmp/fusionone-ci || true; fail "the baseline reset failed"; }
# The staff fixture comes AFTER the reset (the reset truncates users) and
# BEFORE the seed (the integration suites expect both fixtures).
( cd database/tools && \
    FUSIONONE_ADMIN_DB_URL="$ADMIN_DSN" \
    bun run staff-user-fixture.ts create --local-isolated ) \
  || { pkill -f /tmp/fusionone-ci || true; fail "the staff fixture failed"; }
( cd database/tools && \
    FUSIONONE_ADMIN_DB_URL="$ADMIN_DSN" \
    FUSIONONE_API_BASE=http://localhost:3001 \
    FUSIONONE_APP_ORIGIN=http://localhost:3000 \
    bun run seed-test-baseline.ts --local-isolated ) \
  || { pkill -f /tmp/fusionone-ci || true; fail "the baseline seed failed"; }

# ── 8. Stop the server; strip object storage (the tests run like local) ────
echo "8/8 stop the server"
pkill -f /tmp/fusionone-ci || true
sleep 1

# Object storage is not available in CI: the dummy R2 endpoint exists only
# to satisfy the server's boot-time storage-location check during seeding.
# With it stripped, the storage-dependent integration tests SKIP — the
# honest BLOCKED representation of unavailable object-storage
# infrastructure (identical to the documented local verification flow).
grep -v '^R2_\|^DOCUMENTS_MASTER_KEY' server/.env > server/.env.ci && mv server/.env.ci server/.env

echo "── CI database bootstrap complete ──────────────────────────────"
