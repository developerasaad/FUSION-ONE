#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — release-ref validation (repository-owned).
#
# The release workflows (.github/workflows/server-release.yml and
# .github/workflows/desktop.yml) are thin runners; every release-ref decision
# lives in THIS script. Two modes:
#
#   resolve REF
#       Pre-checkout validation of a RELEASE ref — the gate that must run
#       BEFORE a release tag is ever checked out or published. Checks, in
#       order:
#         1. REF names a strict version tag: vMAJOR.MINOR.PATCH (numeric
#            components, no leading zeros) with an optional -prerelease
#            suffix. main, branch names and bare commit SHAs are refused —
#            a release tag can never be "main" or a SHA.
#         2. The tag EXISTS on the remote (GitHub REST API). A dispatched
#            nonexistent tag (run 48085280761: "v2.0.9" checked out before
#            it existed) fails HERE, with a clear message, instead of deep
#            inside actions/checkout fetch retries.
#         3. The tag resolves to an exact commit SHA (annotated tags are
#            peeled via the tag object; lightweight tags are read as-is).
#       On success VALIDATED_TAG and VALIDATED_COMMIT are appended to
#       $GITHUB_ENV (when set) and printed for shell consumption.
#
#   verify-checkout TAG COMMIT
#       Post-checkout consistency gate for a publishing run. Verifies:
#         * the checked-out HEAD is exactly the tag's commit;
#         * the local tag object resolves to that same commit;
#         * the working tree is clean (releases are built from the exact
#           tag checkout, never from a modified tree);
#         * the desktop version declarations carry exactly the tag's
#           version — web/src-tauri/tauri.conf.json "version", the
#           [package] version in web/src-tauri/Cargo.toml, and the "app"
#           package entry in web/src-tauri/Cargo.lock — so a v2.0.9 release
#           can never ship a 2.0.8-labelled Windows installer.
#
# Publication policy (defended jointly with scripts/release-server.sh's own
# tag-format gate): GitHub Releases are published only from valid, EXISTING
# version tags — never from main, a branch, or a bare commit SHA. Manual
# non-release builds (workflow_dispatch with publish=false) may build any
# existing ref but never publish.
#
# Credentials: GITHUB_TOKEN from the environment (the Actions token or a
# PAT with contents:read); never hardcoded, never read from a file. The
# repository slug comes from GITHUB_REPOSITORY (preset on GitHub runners)
# or, failing that, from this checkout's origin remote.
#
# Usage:
#   GITHUB_TOKEN=… bash scripts/validate-release-ref.sh resolve v4.0.7
#   bash scripts/validate-release-ref.sh verify-checkout v4.0.7 <full-sha>
#
# Exit status: 0 only when every check in the requested mode passed.

set -euo pipefail

# ── 1. Layout, constants, helpers ─────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Strict version-tag shape: v + numeric major.minor.patch (no leading zeros
# per component) + optional prerelease. This is the ONLY ref shape that may
# ever be published as a release.
TAG_RE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'

API_ROOT="https://api.github.com"
API_ACCEPT="application/vnd.github+json"
API_VERSION="X-GitHub-Api-Version: 2022-11-28"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

usage() {
  echo "Usage:" >&2
  echo "  GITHUB_TOKEN=… bash $0 resolve REF              # pre-checkout release-ref validation" >&2
  echo "  bash $0 verify-checkout TAG COMMIT              # post-checkout consistency gate" >&2
  exit 2
}

[ $# -ge 1 ] || usage
MODE="$1"

# ── 2. Repository slug (GitHub API scope) ────────────────────────────────────
repo_slug() {
  local slug="${GITHUB_REPOSITORY:-}" remote
  if [ -z "$slug" ]; then
    remote="$(git -C "$REPO_ROOT" remote get-url origin 2>/dev/null || true)"
    case "$remote" in
      https://github.com/*) slug="${remote#https://github.com/}" ;;
      git@github.com:*) slug="${remote#git@github.com:}" ;;
    esac
    slug="${slug%.git}"
  fi
  [ -n "$slug" ] \
    || fail "no repository slug — set GITHUB_REPOSITORY or run inside a GitHub-hosted checkout."
  printf '%s' "$slug"
}

# ── 3. resolve mode ───────────────────────────────────────────────────────────
resolve() {
  [ $# -eq 1 ] || usage
  local raw="$1" tag obj_line obj_sha obj_type commit
  tag="${raw#refs/tags/}"

  # (1) shape: only strict version tags may be released.
  if ! printf '%s' "$tag" | grep -Eq "$TAG_RE"; then
    fail "'$tag' is not a version tag (vMAJOR.MINOR.PATCH) — refusing to treat it as a release ref. Releases are published only from existing version tags, never from main, a branch, or a commit SHA."
  fi

  [ -n "${GITHUB_TOKEN:-}" ] \
    || fail "GITHUB_TOKEN is not set — the remote-tag check needs it; tokens are never hardcoded."
  local slug
  slug="$(repo_slug)"

  # (2)+(3) the tag must exist on the remote and resolve to an exact commit.
  # gh when available (its built-in jq keeps Windows runners dependency-free);
  # raw curl with jq/python3 otherwise.
  if command -v gh >/dev/null 2>&1; then
    if ! obj_line="$(gh api "repos/$slug/git/ref/tags/$tag" \
        --jq '.object.sha + " " + .object.type' 2>"$TMP/gh.err")"; then
      if grep -qiE '404|not found' "$TMP/gh.err"; then
        fail "tag $tag does not exist on the remote — create and push the annotated tag first; a release may only be published from an existing version tag."
      fi
      fail "gh api git/ref/tags/$tag failed: $(cat "$TMP/gh.err")"
    fi
  else
    command -v curl >/dev/null 2>&1 \
      || fail "neither gh nor curl is available for the remote-tag check."
    local code
    code="$(curl -sS --max-time 120 \
      -H "Authorization: Bearer ${GITHUB_TOKEN}" \
      -H "Accept: $API_ACCEPT" -H "$API_VERSION" \
      -o "$TMP/ref.json" -w '%{http_code}' \
      "$API_ROOT/repos/$slug/git/ref/tags/$tag")"
    case "$code" in
      200) ;;
      404) fail "tag $tag does not exist on the remote — create and push the annotated tag first; a release may only be published from an existing version tag." ;;
      *)   fail "GET /repos/$slug/git/ref/tags/$tag failed (HTTP $code): $(head -c 300 "$TMP/ref.json")" ;;
    esac
    obj_line="$(json_field2 "$TMP/ref.json" object)"
  fi

  obj_sha="${obj_line%% *}"
  obj_type="${obj_line##* }"

  case "$obj_type" in
    commit) commit="$obj_sha" ;;
    tag) # annotated tag object → peel to the commit it points at
      if command -v gh >/dev/null 2>&1; then
        obj_line="$(gh api "repos/$slug/git/tags/$obj_sha" \
          --jq '.object.sha + " " + .object.type' 2>"$TMP/gh2.err")" \
          || fail "gh api git/tags/$obj_sha failed: $(cat "$TMP/gh2.err")"
      else
        code="$(curl -sS --max-time 120 \
          -H "Authorization: Bearer ${GITHUB_TOKEN}" \
          -H "Accept: $API_ACCEPT" -H "$API_VERSION" \
          -o "$TMP/tagobj.json" -w '%{http_code}' \
          "$API_ROOT/repos/$slug/git/tags/$obj_sha")"
        [ "$code" = "200" ] \
          || fail "GET /repos/$slug/git/tags/$obj_sha failed (HTTP $code): $(head -c 300 "$TMP/tagobj.json")"
        obj_line="$(json_field2 "$TMP/tagobj.json" object)"
      fi
      [ "${obj_line##* }" = "commit" ] \
        || fail "tag object $obj_sha of $tag does not point at a commit."
      commit="${obj_line%% *}"
      ;;
    *) fail "unexpected object type '$obj_type' for tag $tag." ;;
  esac

  # Result: expose to the workflow (GITHUB_ENV) and the calling shell.
  if [ -n "${GITHUB_ENV:-}" ]; then
    printf 'VALIDATED_TAG=%s\nVALIDATED_COMMIT=%s\n' "$tag" "$commit" >> "$GITHUB_ENV"
  fi
  echo "── validated release ref"
  echo "   VALIDATED_TAG=$tag"
  echo "   VALIDATED_COMMIT=$commit"
}

# curl transport helper: extract "<sha> <type>" from a JSON object's nested
# "object" member (jq first, python3 as the fallback — both standard on the
# runners where curl is the transport).
json_field2() { # FILE KEY  → "<member.sha> <member.type>"
  local file="$1" key="$2"
  if command -v jq >/dev/null 2>&1; then
    jq -r --arg k "$key" '.[$k].sha + " " + .[$k].type' "$file" 2>/dev/null \
      || fail "jq failed parsing $(basename "$file"): $(head -c 300 "$file")"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys
d = json.load(open(sys.argv[1]))
o = d.get(sys.argv[2]) or {}
sys.stdout.write(str(o.get("sha","")) + " " + str(o.get("type","")))' "$file" "$key" \
      || fail "python3 failed parsing $(basename "$file"): $(head -c 300 "$file")"
  else
    fail "the curl transport needs jq or python3 for GitHub API JSON."
  fi
}

# ── 4. verify-checkout mode ──────────────────────────────────────────────────
verify_checkout() {
  [ $# -eq 2 ] || usage
  local tag="$1" commit="$2" head_sha tag_commit version ver_re pkg_ver lock_ver
  printf '%s' "$tag" | grep -Eq "$TAG_RE" \
    || fail "'$tag' is not a version tag — verify-checkout is for release tags only."

  # The checked-out HEAD must BE the tag's commit (the artifact revision is
  # baked from HEAD by scripts/build-linux-amd64.sh, so tag = checkout =
  # artifact revision).
  head_sha="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  [ "$head_sha" = "$commit" ] \
    || fail "checked-out HEAD $head_sha is NOT the release tag's commit $commit — the tag, the checkout and the built artifact revision must match."

  # The local tag object must resolve to the same commit.
  tag_commit="$(git -C "$REPO_ROOT" rev-parse "${tag}^{commit}" 2>/dev/null)" \
    || fail "tag $tag is not present in this checkout — check out the tag first."
  [ "$tag_commit" = "$commit" ] \
    || fail "local tag $tag resolves to $tag_commit, expected $commit — the remote tag and this checkout disagree; re-checkout the validated tag."

  # A release is built from the exact, clean tag tree — never a dirty tree.
  [ -z "$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null)" ] \
    || fail "the working tree is dirty — releases must be built from the clean tag checkout."

  # Desktop version declarations must carry exactly the tag's version.
  version="${tag#v}"
  ver_re="$(printf '%s' "$version" | sed 's/[.]/\\./g')"

  grep -Eq "\"version\"[[:space:]]*:[[:space:]]*\"${ver_re}\"" "$REPO_ROOT/web/src-tauri/tauri.conf.json" \
    || fail "web/src-tauri/tauri.conf.json does not declare version \"$version\" — the Windows installer would be mislabelled. Bump the desktop version declarations to the tag's version before tagging."

  pkg_ver="$(awk '
    /^[[]package[]]/ { inpkg = 1; next }
    inpkg && /^[[]/ { exit }
    inpkg && /^version[[:space:]]*=/ {
      line = $0
      sub(/^version[[:space:]]*=[[:space:]]*"/, "", line)
      sub(/".*$/, "", line)
      print line
      exit
    }
  ' "$REPO_ROOT/web/src-tauri/Cargo.toml")"
  [ "$pkg_ver" = "$version" ] \
    || fail "web/src-tauri/Cargo.toml [package] version is '${pkg_ver:-<none>}' — expected '$version' to match tag $tag."

  lock_ver="$(awk -F'"' '
    /^name = / && $2 == "app" { found = 1; next }
    found && /^version = / { print $2; exit }
  ' "$REPO_ROOT/web/src-tauri/Cargo.lock")"
  [ "$lock_ver" = "$version" ] \
    || fail "web/src-tauri/Cargo.lock \"app\" package version is '${lock_ver:-<none>}' — expected '$version' (regenerate the lockfile entry when bumping)."

  echo "── verified release checkout"
  echo "   tag $tag → commit $commit == checked-out HEAD"
  echo "   desktop version declarations all declare $version"
}

# ── 5. Dispatch ──────────────────────────────────────────────────────────────
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

case "$MODE" in
  resolve)         shift; resolve "$@" ;;
  verify-checkout) shift; verify_checkout "$@" ;;
  *) usage ;;
esac
