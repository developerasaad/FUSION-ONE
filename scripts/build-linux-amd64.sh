#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — reproducible Debian Linux AMD64 backend release build.
#
# The permanent artifact is THIS SCRIPT (one command, correct release
# behavior every time); each run produces one release binary + checksum:
#
#   scripts/build-linux-amd64.sh
#     → dist/backend/fusionone-linux-amd64
#     → dist/backend/fusionone-linux-amd64.sha256
#
# Target: ordinary Debian AMD64 VMs (the production deployment). The binary
# is self-contained (CGO disabled — the dependency tree is pure Go; all
# application-owned resources are go:embed'ed, e.g. the WhatsApp template
# manifest). Runtime needs are configuration + network services only:
# SUPABASE_DB_URL, Supabase Storage, Meta, Resend — never a source checkout,
# Node.js, or the Go toolchain.
#
# The script NEVER embeds secrets and NEVER sources or reads an env file —
# credentials come from the runtime environment (see docs/deployment.md).

set -euo pipefail

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

# ── 1. Resolve the repository layout safely (no CWD assumptions) ────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SERVER_DIR="$REPO_ROOT/server"
OUT_DIR="$REPO_ROOT/dist/backend"

[ -f "$SERVER_DIR/go.mod" ] \
  || fail "$SERVER_DIR/go.mod not found — run this script from a FUSION ONE checkout."

# ── 2. Toolchain ─────────────────────────────────────────────────────────────
# Go from PATH first (CI provides it via actions/setup-go), then the repo's
# pinned local toolchain (the sandbox convention, see
# IMPLEMENTATION_PROGRESS.md). Anything else is a clear error.
if ! command -v go >/dev/null 2>&1 && [ -x "$REPO_ROOT/.toolchain/go/bin/go" ]; then
  export PATH="$REPO_ROOT/.toolchain/go/bin:$PATH"
fi
command -v go >/dev/null 2>&1 \
  || fail "go is not available. Install Go (see IMPLEMENTATION_PROGRESS.md M3) or set PATH."
GO_VERSION_OUT="$(go version)"
echo "── Go toolchain: $GO_VERSION_OUT"

# The toolchain must satisfy server/go.mod (go 1.27.4 → go 1.27.x or newer):
# accept any toolchain at least as new as the module's directive, so a newer
# stable Go stays valid while an older one is refused loudly.
REQUIRED="$(awk '$1 == "go" { print $2; exit }' "$SERVER_DIR/go.mod")"
REQ_MAJOR="${REQUIRED%%.*}"
REQ_MINOR="$(printf '%s' "$REQUIRED" | cut -d. -f2)"
ACTUAL="$(printf '%s\n' "$GO_VERSION_OUT" | awk '{print $3}')"
ACTUAL="${ACTUAL#go}"
case "$ACTUAL" in
  [0-9]*.[0-9]*) ;;
  *) fail "cannot parse the go version output: $GO_VERSION_OUT" ;;
esac
ACT_MAJOR="${ACTUAL%%.*}"
ACT_MINOR="$(printf '%s' "$ACTUAL" | cut -d. -f2)"
if [ "$ACT_MAJOR" -lt "$REQ_MAJOR" ] || { [ "$ACT_MAJOR" -eq "$REQ_MAJOR" ] && [ "$ACT_MINOR" -lt "$REQ_MINOR" ]; }; then
  fail "go $REQUIRED or newer is required (server/go.mod); found: $GO_VERSION_OUT"
fi

# ── 3. Pre-build verification (fail before producing an artifact) ───────────
cd "$SERVER_DIR"
echo "── gofmt check"
UNFORMATTED="$(gofmt -l .)"
if [ -n "$UNFORMATTED" ]; then
  echo "ERROR: gofmt needed on:" >&2
  echo "$UNFORMATTED" >&2
  exit 1
fi
echo "── go vet ./..."
go vet ./...
echo "── go build ./..."
go build ./...

# ── 4. Release build ──────────────────────────────────────────────────────────
VERSION="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
OUT="$OUT_DIR/fusionone-linux-amd64"

mkdir -p "$OUT_DIR"
echo "── building linux/amd64 (CGO_ENABLED=0, trimpath, stripped) — source $VERSION"
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
  go build \
    -trimpath \
    -ldflags "-s -w -X fusionone.com/server/internal/platform/httpapi.ServerVersion=$VERSION" \
    -o "$OUT" \
    ./cmd/fusionone

chmod +x "$OUT"

# ── 5. Artifact verification ─────────────────────────────────────────────────
echo "── file(1): must be an ELF 64-bit x86-64, statically linked"
command -v file >/dev/null 2>&1 \
  || fail "file(1) is required to verify the release binary."
FILE_OUT="$(file -b "$OUT")"
echo "   $FILE_OUT"
case "$FILE_OUT" in
  *"ELF 64-bit"*) ;;
  *) fail "not an ELF 64-bit binary: $FILE_OUT" ;;
esac
case "$FILE_OUT" in
  *x86-64*) ;;
  *) fail "not an x86-64 binary: $FILE_OUT" ;;
esac
case "$FILE_OUT" in
  *"statically linked"*) ;;
  *) fail "not statically linked: $FILE_OUT (a CGO_ENABLED=0 build must be static)" ;;
esac

if command -v ldd >/dev/null 2>&1; then
  echo "── ldd (a CGO-free build must be fully static)"
  # ldd exits 1 for a static binary ("not a dynamic executable"); capture the
  # output so set -o pipefail does not turn ldd's non-zero into a pipeline
  # failure. A static binary reports either "not a dynamic executable" or an
  # empty/=>-less output; a dynamic binary lists shared libraries (=> …).
  ldd_out="$(ldd "$OUT" 2>&1 || true)"
  if printf '%s\n' "$ldd_out" | grep -q "not a dynamic executable"; then
    echo "   fully static ✓ (ldd: not a dynamic executable)"
  elif ! printf '%s\n' "$ldd_out" | grep -q '=>'; then
    # No "=>" dependency lines and no explicit static message: treat as static.
    echo "   fully static ✓ (ldd reported no dynamic dependencies)"
  else
    echo "ERROR: the binary has dynamic dependencies — unexpected for CGO_ENABLED=0." >&2
    printf '%s\n' "$ldd_out" >&2
    exit 1
  fi
fi

echo "── executable bit"
[ -x "$OUT" ] || fail "$OUT is not executable."
echo "   executable ✓"

echo "── size"
ls -lh "$OUT" | awk '{print "   " $5 "  " $NF}'

echo "── sha256"
cd "$OUT_DIR"
# The .sha256 file records '<hex digest>␣␣fusionone-linux-amd64' — two
# spaces, bare filename — exactly what 'sha256sum -c' re-verifies.
sha256sum "fusionone-linux-amd64" > "fusionone-linux-amd64.sha256"
cat "fusionone-linux-amd64.sha256"

echo "── checksum verification"
sha256sum -c "fusionone-linux-amd64.sha256" \
  || fail "sha256sum -c failed — the checksum file does not match the binary."

echo ""
echo "BUILD OK"
echo "  binary   : $OUT"
echo "  checksum : $OUT_DIR/fusionone-linux-amd64.sha256 (verified: sha256sum -c)"
echo "  version  : $VERSION ($BUILD_DATE)"
