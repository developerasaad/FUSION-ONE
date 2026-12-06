#!/usr/bin/env bash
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
# SUPABASE_DB_URL, Supabase Storage, Meta, SMTP — never a source checkout,
# Node.js, or the Go toolchain.
#
# The script NEVER embeds secrets: credentials come from the runtime
# environment (see docs/deployment.md).

set -euo pipefail

# ── 1. Resolve the repository layout safely (no CWD assumptions) ────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SERVER_DIR="$REPO_ROOT/server"
OUT_DIR="$REPO_ROOT/dist/backend"

if [ ! -f "$SERVER_DIR/go.mod" ]; then
  echo "ERROR: $SERVER_DIR/go.mod not found — run this script from a FUSION ONE checkout." >&2
  exit 1
fi

# ── 2. Toolchain ─────────────────────────────────────────────────────────────
# Local pinned toolchain first (the sandbox convention), then PATH.
if [ -x "$REPO_ROOT/.toolchain/go/bin/go" ]; then
  export PATH="$REPO_ROOT/.toolchain/go/bin:$PATH"
fi
if ! command -v go >/dev/null 2>&1; then
  echo "ERROR: go is not available. Install Go (see IMPLEMENTATION_PROGRESS.md M3) or set PATH." >&2
  exit 1
fi
echo "── Go toolchain: $(go version)"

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

# ── 4. Release build ─────────────────────────────────────────────────────────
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
echo "── file(1)"
file "$OUT"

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

echo "── size"
ls -lh "$OUT" | awk '{print "   " $5 "  " $NF}'

echo "── sha256"
cd "$OUT_DIR"
sha256sum "fusionone-linux-amd64" > "fusionone-linux-amd64.sha256"
cat "fusionone-linux-amd64.sha256"

echo ""
echo "BUILD OK"
echo "  binary   : $OUT"
echo "  checksum : $OUT_DIR/fusionone-linux-amd64.sha256"
echo "  version  : $VERSION ($BUILD_DATE)"
