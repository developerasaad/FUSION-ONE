#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — canonical reference resolution (repository-owned).
#
# THE one reference-resolution contract for every FUSION ONE workflow
# (server.yml, desktop.yml, android.yml). The workflows are thin runners;
# every reference decision lives in THIS script.
#
# ROOT-CAUSE CONTRACT (runs 48588824315 and 48588613012): the previous
# release workflows passed the raw `ref` dispatch input straight into
# actions/checkout, so a requested ref that did not exist on the remote
# ("2.1.0", "v2.1.0" before its tag was pushed) died deep inside
# checkout's fetch retries — after the workspace checkout, BEFORE
# compilation, with no precise diagnosis. This script fixes the
# architecture, not the individual failure:
#
#   validate remote reference existence
#     → resolve the IMMUTABLE commit SHA
#       → check out that exact revision (the workflow's job)
#         → verify applicable version declarations.
#
# Modes:
#
#   resolve REF
#       Resolve ANY existing ref (branch, tag, or 7–40 hex commit SHA)
#       against the REMOTE (GitHub REST API — the local checkout is never
#       trusted for existence). Checks, in order:
#         1. branch  GET /repos/{slug}/git/ref/heads/{REF}
#         2. tag     GET /repos/{slug}/git/ref/tags/{REF}
#            (annotated tag objects are peeled to their commit via
#             GET /repos/{slug}/git/tags/{sha}; lightweight tags are
#             read as-is)
#         3. commit  (hex) GET /repos/{slug}/commits/{REF} — short and
#            full SHAs both resolve
#       A ref that matches none of the three fails HERE — before any
#       build checkout — with a precise message naming exactly what was
#       checked. "2.1.0" (no branch, no tag, not a SHA) and a version
#       tag that was never pushed both die in this step, in seconds.
#       On success: RESOLVED_SHA (full 40-hex), RESOLVED_REF (normalized),
#       RESOLVED_KIND (branch|tag|commit), RESOLVED_TAG (tags only) are
#       appended to $GITHUB_ENV (when set) and printed.
#
#   resolve-release REF
#       resolve + the PUBLICATION gate: REF must be a strict version tag
#       (vMAJOR.MINOR.PATCH, numeric components, no leading zeros,
#       optional -prerelease) that EXISTS on the remote. main, branch
#       names, bare SHAs and malformed tags ("2.1.0" without the v) are
#       refused with an explicit message. A release can therefore never
#       be published from anything but an existing version tag.
#
#   verify-checkout EXPECTED_SHA
#       Post-checkout consistency gate for ANY build: the checked-out
#       HEAD must be exactly EXPECTED_SHA and the working tree must be
#       clean. Builds are always produced from the exact resolved
#       revision, never from a drifted tree.
#
#   verify-release-checkout TAG COMMIT PLATFORM
#       Post-checkout consistency gate for a PUBLISHING build (PLATFORM:
#       server | desktop | android). Everything verify-checkout does,
#       plus: the local tag resolves to exactly COMMIT, and the
#       PLATFORM's applicable version declarations carry exactly the
#       tag's version:
#         desktop → web/src-tauri/tauri.conf.json "version",
#                   web/src-tauri/Cargo.toml [package] version,
#                   web/src-tauri/Cargo.lock "app" package version;
#         android → mobile/app.json expo.version;
#         server  → no file declarations (the binary's revision stamp is
#                   its identity; the workflow asserts it separately).
#
# Publication policy (defended jointly with scripts/release-*.sh's own
# tag gates): GitHub Releases are published only from valid, EXISTING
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
#   GITHUB_TOKEN=… bash scripts/resolve-ref.sh resolve v2.1.0
#   GITHUB_TOKEN=… bash scripts/resolve-ref.sh resolve-release v2.1.0
#   bash scripts/resolve-ref.sh verify-checkout <full-sha>
#   bash scripts/resolve-ref.sh verify-release-checkout v2.1.0 <full-sha> desktop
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
SHA_RE='^[0-9a-fA-F]{7,40}$'

API_ROOT="https://api.github.com"
API_ACCEPT="application/vnd.github+json"
API_VERSION="X-GitHub-Api-Version: 2022-11-28"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

usage() {
  echo "Usage:" >&2
  echo "  GITHUB_TOKEN=… bash $0 resolve REF                        # resolve any existing ref to its commit SHA" >&2
  echo "  GITHUB_TOKEN=… bash $0 resolve-release REF                # resolve + strict version-tag publication gate" >&2
  echo "  bash $0 verify-checkout EXPECTED_SHA                      # HEAD == expected SHA, clean tree" >&2
  echo "  bash $0 verify-release-checkout TAG COMMIT PLATFORM       # + local tag + version declarations" >&2
  exit 2
}

[ $# -ge 1 ] || usage
MODE="$1"

# Emit "FIELD=value" lines to $GITHUB_ENV (when set) and stdout.
emit() {
  if [ -n "${GITHUB_ENV:-}" ]; then
    printf '%s\n' "$@" >> "$GITHUB_ENV"
  fi
  printf '%s\n' "$@"
}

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

# Percent-encode a ref so branch names with '/' survive the URL path.
# PURE BASH (no python3 dependency): the Windows runner's Git Bash has no
# python3 on PATH, so the encoding must not depend on it. Only the bytes that
# matter for a git ref are transported (see the charset gate in
# resolve_remote); anything else is encoded byte-wise for ASCII.
uri_encode() {
  local s="$1" out="" c hex
  while [ -n "$s" ]; do
    c="${s:0:1}"
    case "$c" in
      [A-Za-z0-9._~/-]) out+="$c" ;;
      *) printf -v hex '%02X' "'$c"; out+="%${hex}" ;;
    esac
    s="${s:1}"
  done
  printf '%s' "$out"
}

# ── 3. Remote object transport (curl + jq/python3) ────────────────────────────
# Every runner class used here (ubuntu-latest, windows-latest with Git Bash)
# has curl; jq or python3 handles the JSON. gh is deliberately NOT required
# so one transport behaves identically everywhere.
json_field() { # FILE JQ_EXPR_KEY → value or ""
  local file="$1" key="$2"
  if command -v jq >/dev/null 2>&1; then
    jq -r --arg k "$key" '.[$k] // ""' "$file" 2>/dev/null || printf ''
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    sys.stdout.write(""); sys.exit(0)
v = d.get(sys.argv[2]) if isinstance(d, dict) else None
sys.stdout.write(v if isinstance(v, str) else "")' "$file" "$key" || printf ''
  else
    fail "the remote reference check needs jq or python3 for GitHub API JSON — neither is available."
  fi
}

api_get() { # PATH → HTTP_STATUS (body in $TMP/api.json)
  local path="$1" code
  code="$(curl -sS --max-time 120 \
    -H "Authorization: Bearer ${GITHUB_TOKEN}" \
    -H "Accept: $API_ACCEPT" -H "$API_VERSION" \
    -o "$TMP/api.json" -w '%{http_code}' \
    "$API_ROOT$path" 2>"$TMP/api.err")" \
    || fail "GET $path transport failed: $(cat "$TMP/api.err")"
  printf '%s' "$code"
}

# GET /repos/{slug}/git/ref/{kind}/{ref} → "<sha> <type>" or "" (absent).
# Response shape: {"ref": …, "object": {"sha": …, "type": …}} — the sha and
# type live under "object" (the top level carries the ref name, not the sha).
remote_ref_object() { # KIND(normalized: heads|tags) REF
  local kind="$1" ref="$2" enc code obj_line
  enc="$(uri_encode "$ref")"
  code="$(api_get "/repos/$(repo_slug)/git/ref/$kind/$enc")"
  case "$code" in
    200)
      obj_line="$(json_object_field "$TMP/api.json" object)"
      [ -n "$obj_line" ] || fail "unexpected response for $kind/$ref (HTTP 200 without an object)."
      printf '%s' "$obj_line"
      ;;
    404|422) printf '' ;;
    401) fail "the remote reference check was rejected (HTTP 401) — the provided GITHUB_TOKEN cannot read this repository's refs." ;;
    403) fail "the remote reference check was rejected (HTTP 403) — rate-limited or forbidden; retry later or check the token scopes." ;;
    *)   fail "GET /git/ref/$kind/$ref failed (HTTP $code): $(head -c 300 "$TMP/api.json")" ;;
  esac
}

# Extract "<sha> <type>" from a JSON member named KEY whose value is an
# object with sha/type fields (jq first, python3 fallback).
json_object_field() { # FILE KEY → "<member.sha> <member.type>"
  local file="$1" key="$2"
  if command -v jq >/dev/null 2>&1; then
    jq -r --arg k "$key" '(.[$k].sha // "") + " " + (.[$k].type // "")' "$file" 2>/dev/null \
      || fail "jq failed parsing $(basename "$file")."
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys
d = json.load(open(sys.argv[1]))
o = d.get(sys.argv[2]) or {}
sys.stdout.write(str(o.get("sha","")) + " " + str(o.get("type","")))' "$file" "$key" \
      || fail "python3 failed parsing $(basename "$file")."
  else
    fail "the remote reference check needs jq or python3 for GitHub API JSON — neither is available."
  fi
}

# Peel an annotated tag object to its commit: "<commit-sha> commit".
peel_tag_object() { # TAG-OBJECT-SHA
  local obj_sha="$1" code commit
  code="$(api_get "/repos/$(repo_slug)/git/tags/$obj_sha")"
  [ "$code" = "200" ] \
    || fail "GET /git/tags/$obj_sha failed (HTTP $code): $(head -c 300 "$TMP/api.json")"
  # The tag object JSON's top-level "object" member carries the commit it
  # points at ("sha" at the top level is the tag object itself).
  commit="$(json_object_field "$TMP/api.json" object | awk '{print $1}')"
  [ -n "$commit" ] || fail "could not parse the tag object JSON for $obj_sha."
  printf '%s' "$commit"
}

# Resolve REF remotely → "<sha> <kind> <normalized-ref>" (kind: branch|tag|commit).
resolve_remote() {
  local raw="$1" sha obj_line obj_type commit kind
  # Normalize: strip explicit git ref prefixes the caller may pass.
  local ref="$raw"
  ref="${ref#refs/heads/}"
  ref="${ref#refs/tags/}"
  [ -n "$ref" ] || fail "no ref given — pass the ref to resolve (a branch, a tag, or a commit SHA)."

  # Charset gate: this resolver transports exactly the characters git ref
  # names legitimately need for FUSION ONE (branches, version tags, SHAs).
  # A ref outside that set (spaces, non-ASCII, shell metacharacters) is
  # refused up front — it can never reach the URL transport. This is also
  # what makes the pure-bash percent-encoding above correct by construction.
  if printf '%s' "$ref" | grep -q '[^A-Za-z0-9._~/-]'; then
    fail "ref '$ref' contains characters this resolver does not transport (allowed: letters, digits, '.', '_', '-', '/', but no spaces or shell metacharacters) — refusing the ref before any checkout or build."
  fi

  # (1) branch
  obj_line="$(remote_ref_object heads "$ref")"
  if [ -n "$obj_line" ]; then
    obj_type="${obj_line##* }"
    [ "$obj_type" = "commit" ] || fail "refs/heads/$ref exists but is a $obj_type object, not a branch commit."
    printf '%s commit %s' "${obj_line%% *}" "$ref"
    return 0
  fi

  # (2) tag
  obj_line="$(remote_ref_object tags "$ref")"
  if [ -n "$obj_line" ]; then
    sha="${obj_line%% *}"
    obj_type="${obj_line##* }"
    case "$obj_type" in
      commit) commit="$sha" ;;                 # lightweight tag
      tag)    commit="$(peel_tag_object "$sha" | awk '{print $1}')" ;;  # annotated
      *) fail "tag $ref points at an unexpected object type '$obj_type'." ;;
    esac
    [ -n "$commit" ] || fail "tag $ref could not be resolved to a commit."
    printf '%s tag %s' "$commit" "$ref"
    return 0
  fi

  # (3) commit SHA (short or full)
  if printf '%s' "$ref" | grep -Eq "$SHA_RE"; then
    local enc
    enc="$(uri_encode "$ref")"
    local code
    code="$(api_get "/repos/$(repo_slug)/commits/$enc")"
    case "$code" in
      200)
        sha="$(json_field "$TMP/api.json" sha)"
        [ -n "$sha" ] || fail "unexpected response for commit $ref (HTTP 200 without a sha)."
        printf '%s commit %s' "$sha" "$ref"
        return 0
        ;;
      404|422) : ;;  # fall through to the combined refusal below
      401) fail "the remote reference check was rejected (HTTP 401) — the provided GITHUB_TOKEN cannot read this repository's commits." ;;
      *)   fail "GET /commits/$ref failed (HTTP $code): $(head -c 300 "$TMP/api.json")" ;;
    esac
  fi

  # Nothing matched: the precise, early refusal (the runs-48588824315 /
  # 48588613012 root cause now dies HERE, not inside actions/checkout).
  local sha_note=""
  if printf '%s' "$ref" | grep -Eq "$SHA_RE"; then
    sha_note=", and the commit $ref"
  fi
  fail "ref '$ref' does not exist on the remote — checked refs/heads/$ref, refs/tags/$ref${sha_note}. Nothing was checked out and nothing was built. Push the ref first, or pass an existing branch, tag, or commit SHA (workflow_dispatch ref input)."
}

# ── 4. resolve / resolve-release modes ───────────────────────────────────────
do_resolve() {
  [ $# -eq 1 ] || usage
  [ -n "${GITHUB_TOKEN:-}" ] \
    || fail "GITHUB_TOKEN is not set — the remote reference check needs it; tokens are never hardcoded."
  local out requested sha kind
  requested="$1"
  out="$(resolve_remote "$requested")" || exit $?
  sha="$(printf '%s' "$out" | awk '{print $1}')"
  kind="$(printf '%s' "$out" | awk '{print $2}')"
  local ref_name
  ref_name="$(printf '%s' "$out" | awk '{print $3}')"
  [ "${#sha}" -eq 40 ] || fail "internal: resolved sha has ${#sha} chars, expected 40."

  emit "RESOLVED_SHA=$sha"
  emit "RESOLVED_REF=$ref_name"
  emit "RESOLVED_KIND=$kind"
  if [ "$kind" = "tag" ]; then
    emit "RESOLVED_TAG=$ref_name"
  fi
  echo "── resolved build ref"
  echo "   requested : ${requested}"
  echo "   kind      : $kind"
  echo "   ref       : $ref_name"
  echo "   commit    : $sha (immutable checkout target)"
}

do_resolve_release() {
  [ $# -eq 1 ] || usage
  local raw="$1" tag
  tag="${raw#refs/tags/}"

  # (1) shape: only strict version tags may ever be published. The refusal
  # names the exact contract so a malformed input ("2.1.0") is a
  # one-glance fix.
  if ! printf '%s' "$tag" | grep -Eq "$TAG_RE"; then
    fail "'$tag' is not a version tag (vMAJOR.MINOR.PATCH) — refusing to treat it as a release ref. Publication requires an existing version tag; main, branch names, commit SHAs and non-v-prefixed tags are all refused. Nothing was checked out and nothing was built."
  fi

  # (2)+(3) existence + immutable commit (shared resolution transport).
  do_resolve "$tag"
}

# ── 5. verify-checkout / verify-release-checkout modes ───────────────────────
verify_checkout_common() { # EXPECTED_SHA
  local expected="$1" head_sha
  head_sha="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null)" \
    || fail "this directory is not a git checkout — run verify-checkout from the repository."
  [ "$head_sha" = "$expected" ] \
    || fail "checked-out HEAD $head_sha is NOT the resolved revision $expected — the workflow must check out the exact resolved commit before building."
  [ -z "$(git -C "$REPO_ROOT" status --porcelain 2>/dev/null)" ] \
    || fail "the working tree is dirty — builds are produced from the exact resolved checkout, never from a modified tree."
  echo "── verified checkout: HEAD == $expected, tree clean"
}

# Version-declaration checks per platform (the tag's version, without the v).
verify_platform_versions() { # TAG PLATFORM
  local tag="$1" platform="$2" version ver_re
  version="${tag#v}"
  ver_re="$(printf '%s' "$version" | sed 's/[.]/\\./g')"

  case "$platform" in
    server)
      # The server has no file version declarations; its release identity
      # is the revision stamp baked into the binary, which the workflow
      # asserts against RESOLVED_SHA separately.
      echo "── server: no file version declarations (identity = the binary's revision stamp)"
      ;;
    desktop)
      grep -Eq "\"version\"[[:space:]]*:[[:space:]]*\"${ver_re}\"" "$REPO_ROOT/web/src-tauri/tauri.conf.json" \
        || fail "web/src-tauri/tauri.conf.json does not declare version \"$version\" — the Windows installer would be mislabelled. Bump the desktop version declarations to the tag's version before tagging."
      local pkg_ver lock_ver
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
      echo "── desktop: tauri.conf.json + Cargo.toml + Cargo.lock all declare $version"
      ;;
    android)
      local app_ver
      app_ver="$(python3 -c 'import json,sys
d = json.load(open(sys.argv[1]))
e = d.get("expo") or {}
sys.stdout.write(str(e.get("version","")))' "$REPO_ROOT/mobile/app.json" 2>/dev/null)" \
        || fail "could not parse mobile/app.json."
      [ "$app_ver" = "$version" ] \
        || fail "mobile/app.json expo.version is '${app_ver:-<none>}' — expected '$version' to match tag $tag."
      echo "── android: mobile/app.json declares $version"
      ;;
    *) fail "unknown platform '$platform' — expected server, desktop, or android." ;;
  esac
}

do_verify_release_checkout() {
  [ $# -eq 3 ] || usage
  local tag="$1" commit="$2" platform="$3" tag_commit
  printf '%s' "$tag" | grep -Eq "$TAG_RE" \
    || fail "'$tag' is not a version tag — verify-release-checkout is for release tags only."

  verify_checkout_common "$commit"

  # The local tag object must resolve to the same commit.
  tag_commit="$(git -C "$REPO_ROOT" rev-parse "${tag}^{commit}" 2>/dev/null)" \
    || fail "tag $tag is not present in this checkout — the publishing job must check out the validated tag."
  [ "$tag_commit" = "$commit" ] \
    || fail "local tag $tag resolves to $tag_commit, expected $commit — the remote tag and this checkout disagree; re-checkout the validated tag."

  verify_platform_versions "$tag" "$platform"
  echo "── verified release checkout: tag $tag → commit $commit == HEAD ($platform declarations agree)"
}

# ── 6. Dispatch ──────────────────────────────────────────────────────────────
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

case "$MODE" in
  resolve)                 shift; do_resolve "$@" ;;
  resolve-release)         shift; do_resolve_release "$@" ;;
  verify-checkout)         shift; [ $# -eq 1 ] || usage; verify_checkout_common "$1" ;;
  verify-release-checkout) shift; do_verify_release_checkout "$@" ;;
  *) usage ;;
esac
