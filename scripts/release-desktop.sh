#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — Windows desktop release publication (repository-owned).
#
# Publishes the Windows installer artifacts into the GitHub Release of a
# REF (tag — argument $1, else GITHUB_REF):
#
#   dist/desktop/FUSION-ONE-<tag>-windows-x64-setup.exe        → release asset
#   dist/desktop/FUSION-ONE-<tag>-windows-x64-setup.exe.sha256 → release asset
#
# Ref policy (repository-wide, enforced together with
# scripts/resolve-ref.sh's resolve-release gate): a release is published
# ONLY for an existing version tag (vMAJOR.MINOR.PATCH). main, branches
# and bare commit SHAs are refused here as well — even a manual invocation
# can never publish a non-version-tag release.
#
# DRAFT-STAGED COORDINATED RELEASES: a release that does not exist yet is
# created as a DRAFT, so the server / desktop / Android publishers can
# stage their assets into one coordinated release without prematurely
# advertising an incomplete stable release. The operator publishes the
# draft from the GitHub UI once every platform's assets have landed. A
# release that already exists (draft or published) is never re-flagged:
# only this script's own two asset names are ever replaced, and the
# release body follows the append-only policy below.
#
# The release body policy matches release-server.sh / release-android.sh
# exactly: never clobber another workflow's body — set only when empty,
# else append our short section exactly once (the marker check makes
# re-runs no-ops).
#
# Transport: the `gh` CLI when installed; raw curl against the GitHub REST
# API otherwise. GITHUB_TOKEN is REQUIRED either way — a token is never
# hardcoded and never read from any file.
#
# Usage:
#   GITHUB_TOKEN=… bash scripts/release-desktop.sh v2.1.0
#   GITHUB_TOKEN=… bash scripts/release-desktop.sh            # REF from GITHUB_REF
#
# Exit status: 0 only when the release exists with both verified assets.
#

set -euo pipefail

# ── 1. Repository layout + release targets ───────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

OWNER="developerasaad"
REPO="FUSION-ONE"
REPO_SLUG="$OWNER/$REPO"
API_ROOT="https://api.github.com"

DIST_DIR="$REPO_ROOT/dist/desktop"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail() { echo "ERROR: $*" >&2; exit 1; }

# ── 2. Ref, token, artifacts ──────────────────────────────────────────────────
REF="${1:-${GITHUB_REF:-}}"
[ -n "$REF" ] || fail "no REF given — pass a tag argument or set GITHUB_REF."
TAG="${REF#refs/tags/}"
TAG="${TAG#refs/heads/}"
TAG_RE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'
printf '%s' "$TAG" | grep -Eq "$TAG_RE" \
  || fail "refusal: '$TAG' is not a version tag (vMAJOR.MINOR.PATCH) — a release is published only for an existing version tag."

EXE_NAME="FUSION-ONE-${TAG}-windows-x64-setup.exe"
SHA_NAME="${EXE_NAME}.sha256"
EXE_PATH="$DIST_DIR/$EXE_NAME"
SHA_PATH="$DIST_DIR/$SHA_NAME"
[ -f "$EXE_PATH" ] || fail "missing $EXE_PATH — the workflow must stage the installer into dist/desktop/."
[ -f "$SHA_PATH" ] || fail "missing $SHA_PATH — the checksum must be produced beside the installer."

# The checksum must verify the artifact it ships beside.
if ! (cd "$DIST_DIR" && sha256sum -c "$SHA_NAME" >/dev/null 2>&1); then
  fail "the .sha256 does not verify the installer — refusing to publish."
fi

[ -n "${GITHUB_TOKEN:-}" ] || fail "GITHUB_TOKEN is required (never hardcoded, never read from a file)."

# The commit the tag points at (the release's target when we create it).
COMMIT_SHA="$(cd "$REPO_ROOT" && git rev-list -n1 "$TAG" 2>/dev/null || true)"
[ -n "$COMMIT_SHA" ] || COMMIT_SHA="$(cd "$REPO_ROOT" && git rev-parse HEAD)"

# ── 3. The section this script owns ───────────────────────────────────────────
DESKTOP_SECTION="### Windows: $EXE_NAME + sha256

The FUSION ONE Windows x64 installer (NSIS) and its SHA-256 checksum. The
installer and its uninstaller share the same FUSION ONE branding; setup
places a shortcut on the Desktop and in the Start Menu, both removed on
uninstall. Requirements: Windows 10/11 x64 with the WebView2 runtime
(preinstalled on Windows 11; the setup bundles the bootstrapper)."
MARKER="Windows: $EXE_NAME + sha256"

# ── 4. Transport selection ───────────────────────────────────────────────────
TRANSPORT="curl"
if command -v gh >/dev/null 2>&1; then
  TRANSPORT="gh"
fi

# ── 4a. gh transport ──────────────────────────────────────────────────────────
gh_view_field() { gh release view "$TAG" --repo "$REPO_SLUG" --json "$1" --jq ".$1 // \"\"" 2>/dev/null; }

gh_find_or_create() {
  local attempt err
  for attempt in 1 2 3; do
    if RELEASE_URL="$(gh_view_field url)" && [ -n "$RELEASE_URL" ]; then
      RELEASE_BODY="$(gh_view_field body)"
      return 0
    fi
    err="$(gh release view "$TAG" --repo "$REPO_SLUG" 2>&1 || true)"
    if printf '%s' "$err" | grep -qiE '404|not found'; then
      # Create as a DRAFT (coordinated staging; the operator publishes).
      if gh release create "$TAG" --repo "$REPO_SLUG" --draft \
          --title "FUSION ONE $TAG" \
          --notes "$DESKTOP_SECTION" \
          --target "$COMMIT_SHA" 2>"$TMP/create.err"; then
        RELEASE_URL="$(gh_view_field url)"
        RELEASE_BODY="$DESKTOP_SECTION"
        return 0
      fi
      err="$(cat "$TMP/create.err")"
      if printf '%s' "$err" | grep -qiE '422|already exist'; then
        sleep 2; continue
      fi
      fail "gh release create failed: $err"
    else
      fail "gh release view failed: $err"
    fi
  done
  fail "could not find or create the release for tag $TAG after 3 attempts."
}

gh_upload_assets() {
  gh release upload "$TAG" --repo "$REPO_SLUG" --clobber "$EXE_PATH" "$SHA_PATH" \
    2>"$TMP/upload.err" \
    || fail "gh release upload failed: $(cat "$TMP/upload.err")"
}

gh_update_body() {
  gh release edit "$TAG" --repo "$REPO_SLUG" --notes "$1" 2>"$TMP/edit.err" \
    || fail "gh release edit failed: $(cat "$TMP/edit.err")"
}

# ── 4b. curl transport ────────────────────────────────────────────────────────
JSON_TOOL=""
if command -v jq >/dev/null 2>&1; then
  JSON_TOOL="jq"
elif command -v python3 >/dev/null 2>&1; then
  JSON_TOOL="python3"
else
  fail "the raw-curl transport needs jq or python3 for GitHub API JSON — install one."
fi

API_STATUS=""
API_BODY_FILE="$TMP/api.out"

api_call() { # METHOD PATH [JSON_BODY]
  local method="$1" path="$2" body="${3:-}"
  local args=(-sS --max-time 300 -X "$method"
    -H "Authorization: Bearer ${GITHUB_TOKEN}"
    -H "Accept: application/vnd.github+json"
    -H "X-GitHub-Api-Version: 2022-11-28"
    -o "$API_BODY_FILE" -w '%{http_code}')
  if [ -n "$body" ]; then
    args+=(-H "Content-Type: application/json" --data "$body")
  fi
  API_STATUS=""
  API_STATUS="$(curl "${args[@]}" "$API_ROOT$path" 2>"$TMP/api.err")" \
    || fail "curl $method $path failed: $(cat "$TMP/api.err")"
}

jget() { # FILE KEY → string value ("" when absent/null)
  case "$JSON_TOOL" in
    jq)
      jq -r --arg k "$2" '.[$k] // ""' "$1" 2>>"$TMP/json.err" \
        || fail "jq failed parsing the GitHub API response: $(head -c 300 "$1")"
      ;;
    python3)
      python3 -c 'import json,sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(1)
v = d.get(sys.argv[2]) if isinstance(d, dict) else None
sys.stdout.write(v if isinstance(v, str) else "")' "$1" "$2" \
        || fail "python3 failed parsing the GitHub API response: $(head -c 300 "$1")"
      ;;
  esac
}

jassets() { # FILE → "<id>\t<name>" per line
  case "$JSON_TOOL" in
    jq)
      jq -r '.assets[]? | [.id, .name] | @tsv' "$1" 2>>"$TMP/json.err" \
        || fail "jq failed parsing the release assets: $(head -c 300 "$1")"
      ;;
    python3)
      python3 -c 'import json,sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(1)
for a in d.get("assets") or []:
    print(a["id"], a["name"], sep="\t")' "$1" \
        || fail "python3 failed parsing the release assets: $(head -c 300 "$1")"
      ;;
  esac
}

json_create_payload() { # TAG TARGET NAME BODY — DRAFT (coordinated staging)
  case "$JSON_TOOL" in
    jq)
      jq -n --arg t "$1" --arg g "$2" --arg n "$3" --arg b "$4" \
        '{tag_name: $t, target_commitish: $g, name: $n, body: $b, draft: true, prerelease: false}'
      ;;
    python3)
      python3 -c 'import json,sys
print(json.dumps({"tag_name": sys.argv[1], "target_commitish": sys.argv[2],
                  "name": sys.argv[3], "body": sys.argv[4],
                  "draft": True, "prerelease": False}))' "$1" "$2" "$3" "$4"
      ;;
  esac
}

json_body_payload() { # BODY
  case "$JSON_TOOL" in
    jq)      jq -n --arg b "$1" '{body: $b}' ;;
    python3) python3 -c 'import json,sys
print(json.dumps({"body": sys.argv[1]}))' "$1" ;;
  esac
}

RELEASE_JSON=""
curl_find_or_create() {
  local attempt
  for attempt in 1 2 3; do
    api_call GET "/repos/$REPO_SLUG/releases/tags/$TAG"
    case "$API_STATUS" in
      200)
        RELEASE_ID="$(jget "$API_BODY_FILE" id)"
        RELEASE_URL="$(jget "$API_BODY_FILE" html_url)"
        RELEASE_BODY="$(jget "$API_BODY_FILE" body)"
        RELEASE_JSON="$TMP/release.json"
        cp "$API_BODY_FILE" "$RELEASE_JSON"
        return 0
        ;;
      404) ;;
      *) fail "GET /releases/tags/$TAG failed (HTTP $API_STATUS): $(head -c 400 "$API_BODY_FILE")" ;;
    esac
    # Create as a DRAFT (coordinated staging; the operator publishes the
    # complete release from the GitHub UI).
    api_call POST "/repos/$REPO_SLUG/releases" \
      "$(json_create_payload "$TAG" "$COMMIT_SHA" "FUSION ONE $TAG" "$DESKTOP_SECTION")"
    case "$API_STATUS" in
      201)
        RELEASE_ID="$(jget "$API_BODY_FILE" id)"
        RELEASE_URL="$(jget "$API_BODY_FILE" html_url)"
        RELEASE_BODY="$DESKTOP_SECTION"
        RELEASE_JSON="$TMP/release.json"
        cp "$API_BODY_FILE" "$RELEASE_JSON"
        return 0
        ;;
      422)
        echo "── release creation raced (HTTP 422) — re-fetching (attempt $attempt)"
        sleep 2
        ;;
      *) fail "POST /releases failed (HTTP $API_STATUS): $(head -c 400 "$API_BODY_FILE")" ;;
    esac
  done
  fail "could not find or create the release for tag $TAG after 3 attempts."
}

curl_ensure_asset() { # FILE ASSET_NAME
  local file="$1" name="$2" asset_id upload_base
  asset_id="$(jassets "$RELEASE_JSON" | awk -F'\t' -v n="$name" '$2 == n {print $1; exit}')"
  if [ -n "$asset_id" ]; then
    echo "── replacing existing asset: $name"
    api_call DELETE "/repos/$REPO_SLUG/releases/assets/$asset_id"
    [ "$API_STATUS" = "204" ] \
      || fail "DELETE old asset $name failed (HTTP $API_STATUS): $(head -c 400 "$API_BODY_FILE")"
  fi
  upload_base="$(jget "$RELEASE_JSON" upload_url)"
  upload_base="${upload_base%%\{*}"
  [ -n "$upload_base" ] || fail "the release JSON has no upload_url."
  API_STATUS="$(curl -sS --max-time 600 -X POST \
      -H "Authorization: Bearer ${GITHUB_TOKEN}" \
      -H "Content-Type: application/octet-stream" \
      --data-binary "@$file" \
      -o "$TMP/upload.out" -w '%{http_code}' \
      "$upload_base?name=$name" 2>"$TMP/upload.err")" \
    || fail "asset upload $name failed: $(cat "$TMP/upload.err")"
  [ "$API_STATUS" = "201" ] \
    || fail "asset upload $name failed (HTTP $API_STATUS): $(head -c 400 "$TMP/upload.out")"
}

curl_update_body() {
  api_call PATCH "/repos/$REPO_SLUG/releases/$RELEASE_ID" "$(json_body_payload "$1")"
  [ "$API_STATUS" = "200" ] \
    || fail "PATCH release body failed (HTTP $API_STATUS): $(head -c 400 "$API_BODY_FILE")"
}

# ── 5. Find-or-create the release, then publish the two assets ───────────────
if [ "$TRANSPORT" = "gh" ]; then
  gh_find_or_create
  echo "── release: $RELEASE_URL"
  gh_upload_assets
else
  curl_find_or_create
  echo "── release: $RELEASE_URL (id $RELEASE_ID)"
  curl_ensure_asset "$EXE_PATH" "$EXE_NAME"
  curl_ensure_asset "$SHA_PATH" "$SHA_NAME"
fi

# ── 6. Release body policy: never clobber another workflow's body ───────────
NEW_BODY=""
if [ -z "$(printf '%s' "$RELEASE_BODY" | tr -d '[:space:]')" ]; then
  NEW_BODY="$DESKTOP_SECTION"
elif ! printf '%s' "$RELEASE_BODY" | grep -qF "$MARKER"; then
  NEW_BODY="$RELEASE_BODY

$DESKTOP_SECTION"
fi
if [ -n "$NEW_BODY" ]; then
  echo "── updating release body (append-only policy)"
  if [ "$TRANSPORT" = "gh" ]; then
    gh_update_body "$NEW_BODY"
  else
    curl_update_body "$NEW_BODY"
  fi
fi

# ── 7. Final verification: the release exists with both assets ──────────────
if [ "$TRANSPORT" = "gh" ]; then
  for asset in "$EXE_NAME" "$SHA_NAME"; do
    gh release view "$TAG" --repo "$REPO_SLUG" --json assets --jq \
      '.assets[].name' | grep -qxF "$asset" \
      || fail "final verification: asset $asset missing from the release."
  done
else
  api_call GET "/repos/$REPO_SLUG/releases/tags/$TAG"
  [ "$API_STATUS" = "200" ] || fail "final verification GET failed (HTTP $API_STATUS)"
  for asset in "$EXE_NAME" "$SHA_NAME"; do
    jassets "$API_BODY_FILE" | awk -F'\t' -v n="$asset" '$2 == n' | grep -q . \
      || fail "final verification: asset $asset missing from the release."
  done
fi

echo "── published: $EXE_NAME + $SHA_NAME into FUSION ONE $TAG (draft when newly created — the operator publishes the complete coordinated release)"
echo "OK"
