#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — canonical artifact staging + checksum (repository-owned).
#
# Stages ONE built artifact under dist/<PLATFORM>/ with its canonical
# release-asset name, generates the SHA-256 checksum next to it, and
# VERIFIES the checksum immediately (the mandatory integrity check that
# runs on every build, regardless of the test/publish flags):
#
#   dist/<PLATFORM>/<NAME>            the artifact
#   dist/<PLATFORM>/<NAME>.sha256     '<hex>  <NAME>' (sha256sum -c format)
#
# The .sha256 records the BARE staged filename so `sha256sum -c` works from
# the dist directory — the same contract scripts/release-server.sh verifies.
#
# Usage:
#   bash scripts/stage-artifacts.sh <PLATFORM> <NAME> <SOURCE-FILE>
# Example:
#   bash scripts/stage-artifacts.sh android \
#     "FUSION-ONE-v2.1.0-android-arm64.apk" \
#     mobile/android/app/build/outputs/apk/release/app-release.apk
#
set -euo pipefail

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

[ $# -eq 3 ] || fail "usage: stage-artifacts.sh <PLATFORM> <NAME> <SOURCE-FILE>"
PLATFORM="$1"
NAME="$2"
SOURCE="$3"

[ -n "$PLATFORM" ] || fail "invalid platform directory name: (empty)"
if printf '%s' "$PLATFORM" | grep -q '[^A-Za-z0-9._-]'; then
  fail "invalid platform directory name: '$PLATFORM'"
fi
[ -n "$NAME" ] || fail "invalid artifact name: (empty)"
if printf '%s' "$NAME" | grep -q '[^A-Za-z0-9._()+-]'; then
  fail "invalid artifact name: '$NAME'"
fi
case "$NAME" in
  *.sha256) fail "the staged name must be the artifact's, not a checksum's" ;;
esac
[ -f "$SOURCE" ] || fail "source artifact not found: $SOURCE"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="$REPO_ROOT/dist/$PLATFORM"
mkdir -p "$DIST_DIR"

echo "── staging: dist/$PLATFORM/$NAME"
cp "$SOURCE" "$DIST_DIR/$NAME"

(
  cd "$DIST_DIR"
  sha256sum "$NAME" > "$NAME.sha256"
  echo "── checksum:"
  cat "$NAME.sha256"
  echo "── checksum verification (sha256sum -c)"
  sha256sum -c "$NAME.sha256" \
    || fail "checksum verification failed — $NAME.sha256 does not match $NAME."
  ls -lh "$NAME" "$NAME.sha256" | awk '{print "   " $5 "  " $NF}'
)
