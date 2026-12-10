#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.
#
# Refresh the sandbox archive (repo.tar) from the committed repository
# revision. The archive is the git tree ONLY — no credentials, no
# secret-bearing environment files, no gitignored toolchain/build state,
# no benchmark artifacts, no temporary migration credential files.
#
# ARCHIVE LOCATION (corrected): the sandbox's persistent archive slot is
# /home/sync/repo.tar — the exact path the sandbox boot sequence restores
# /home/z/my-project from — which is OUTSIDE this repository root. Writing
# the archive into the repository root (the previous behavior) was wrong
# three ways: it appeared as untracked noise in `git status`, it risked
# being committed or pushed, and the boot-time workspace cleaning wiped it
# before it could ever be used. /home/sync is the sandbox-supported
# persistent location (the OSS-backed sync mount, world-writable); if it is
# absent the script fails loudly instead of silently falling back into
# the repository root.
#
# Run after meaningful committed and pushed milestones, and before
# session handover. REPO_TAR_DIR may override the destination directory
# for isolated testing.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARCHIVE_DIR="${REPO_TAR_DIR:-/home/sync}"
ARCHIVE="$ARCHIVE_DIR/repo.tar"

if [ ! -d "$ARCHIVE_DIR" ]; then
  echo "ERROR: the persistent archive directory '$ARCHIVE_DIR' does not exist — refusing to write the archive into the repository root." >&2
  exit 1
fi

git -C "$REPO_ROOT" archive --format=tar -o "$ARCHIVE" HEAD
echo "repo.tar refreshed at revision $(git -C "$REPO_ROOT" rev-parse HEAD) -> $ARCHIVE ($(stat -c%s "$ARCHIVE") bytes)"
