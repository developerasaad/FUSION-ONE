#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.
#
# Refresh the sandbox archive (repo.tar) from the committed repository
# revision. The archive is the git tree ONLY — no credentials, no
# secret-bearing environment files, no gitignored toolchain/build state,
# no benchmark artifacts, no temporary migration credential files.

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
git -C "$REPO_ROOT" archive --format=tar -o "$REPO_ROOT/repo.tar" HEAD
echo "repo.tar refreshed at revision $(git -C "$REPO_ROOT" rev-parse HEAD) ($(stat -c%s "$REPO_ROOT/repo.tar") bytes)"
