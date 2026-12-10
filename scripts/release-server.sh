#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — backend release publication (repository-owned).
#
# Publishes the canonical Linux AMD64 backend artifacts into the GitHub
# Release of a REF (tag — argument $1, else GITHUB_REF):
#
#   dist/backend/fusionone-linux-amd64        → release asset
#   dist/backend/fusionone-linux-amd64.sha256 → release asset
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
# The Windows desktop workflow (.github/workflows/desktop.yml) publishes its
# installer into the SAME versioned release; this script is idempotent and
# built to coexist with it:
#
#   * find-or-create the release by tag — a creation race against the
#     desktop workflow (both create the same tag's release) is handled by
#     re-fetching, not by failing;
#   * ONLY the two backend asset names are ever replaced: a re-run deletes
#     and re-uploads exactly fusionone-linux-amd64(.sha256). Desktop assets
#     (.msi/.exe/anything else) are never touched;
#   * the release body is never clobbered: it is set only when the release
#     has no body yet; otherwise a short "Backend: …" section is appended
#     exactly once (the marker check makes re-runs no-ops).
#
# Transport: the `gh` CLI when installed (it honors the GITHUB_TOKEN env
# var natively, or an existing `gh auth login`); raw curl against the GitHub
# REST API otherwise. GITHUB_TOKEN is REQUIRED either way — a token is never
# hardcoded and never read from any file.
#
# Usage:
#   GITHUB_TOKEN=… bash scripts/release-server.sh v4.0.7
#   GITHUB_TOKEN=… bash scripts/release-server.sh            # REF from GITHUB_REF
#
# Exit status: 0 only when the release exists with both verified assets.

set -euo pipefail

# ── 1. Repository layout + release targets (paths relative to this script) ──
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# The canonical public repository (the GitHub origin of this checkout).
OWNER="developerasaad"
REPO="FUSION-ONE"
REPO_SLUG="$OWNER/$REPO"
API_ROOT="https://api.github.com"

BIN_NAME="fusionone-linux-amd64"
SHA_NAME="fusionone-linux-amd64.sha256"
DIST_DIR="$REPO_ROOT/dist/backend"
BIN_PATH="$DIST_DIR/$BIN_NAME"
SHA_PATH="$DIST_DIR/$SHA_NAME"

# The release body section this workflow owns (never clobbers other
# content — see the body policy below).
BACKEND_SECTION="### Backend: $BIN_NAME + sha256

Self-contained Linux AMD64 server binary (CGO_ENABLED=0, static, stripped)
and its SHA-256 checksum (the .sha256 asset re-verifies the download)."
MARKER="Backend: $BIN_NAME + sha256"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

# ── 2. Ref, token, artifacts ──────────────────────────────────────────────────
REF="${1:-${GITHUB_REF:-}}"
[ -n "$REF" ] || fail "no REF given — pass a tag/SHA argument or set GITHUB_REF."
TAG="${REF#refs/tags/}"
TAG="${TAG#refs/heads/}"
echo "── ref: $REF → release tag: $TAG"

# A release tag is a strict version tag — nothing else (main, a branch, a
# bare SHA) can ever be published, even when this script is invoked by hand.
TAG_RE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'
printf '%s' "$TAG" | grep -Eq "$TAG_RE" \
  || fail "'$TAG' is not a version tag (vMAJOR.MINOR.PATCH) — releases are published only from version tags, never from main, a branch, or a commit SHA."

[ -n "${GITHUB_TOKEN:-}" ] \
  || fail "GITHUB_TOKEN is not set — pass the Actions token (or a PAT with repo contents:write) in the environment; this script never hardcodes tokens."

[ -f "$BIN_PATH" ] || fail "missing $BIN_PATH — run scripts/build-linux-amd64.sh first."
[ -f "$SHA_PATH" ] || fail "missing $SHA_PATH — run scripts/build-linux-amd64.sh first."
echo "── verifying local artifacts (sha256sum -c)"
(cd "$DIST_DIR" && sha256sum -c "$SHA_NAME") \
  || fail "checksum verification failed — $SHA_PATH does not match $BIN_PATH."

# The commit this ref points at (the local checkout is at the released ref;
# creating the release with target_commitish guarantees the tag is cut at
# the exact commit even when the tag object does not exist yet).
COMMIT_SHA="$(git -C "$REPO_ROOT" rev-parse "${TAG}^{commit}" 2>/dev/null)" \
  || fail "could not resolve '$TAG' to a commit in this checkout — check out the ref to release first."
echo "── commit: $COMMIT_SHA"

# Revision-integrity gate 1 — the checkout IS the tag commit: the built
# artifact embeds the checked-out HEAD revision, so the tag, the checkout
# and the artifact revision must be the same commit. A detached or stale
# working tree aborts publication.
HEAD_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)"
[ "$HEAD_SHA" = "$COMMIT_SHA" ] \
  || fail "the checkout (HEAD $HEAD_SHA) is not at the tag commit ($COMMIT_SHA for $TAG) — the release tag, the checked-out commit and the built artifact revision must match."

# Revision-integrity gate 2 — the REMOTE tag resolves to the same commit
# (guards against publishing artifacts built from a local checkout whose
# tag differs from the pushed one; uses the existing git transport).
if ! REMOTE_LINES="$(git -C "$REPO_ROOT" ls-remote origin "refs/tags/$TAG" "refs/tags/$TAG^{}" 2>/dev/null)"; then
  fail "could not query the remote for tag '$TAG' (ls-remote failed) — refusing to publish without verifying the remote tag."
fi
# An annotated remote tag emits a peeled 'refs/tags/TAG^{}' line carrying the
# commit; a lightweight tag emits only the ref line (which then IS the
# commit). An empty result means the query succeeded and the tag simply
# does not exist on the remote yet.
REMOTE_TAG_COMMIT="$(printf '%s\n' "$REMOTE_LINES" \
  | awk -F'\t' -v peeled="refs/tags/$TAG^{}" '$2 == peeled {print $1; exit}')"
if [ -z "$REMOTE_TAG_COMMIT" ]; then
  REMOTE_TAG_COMMIT="$(printf '%s\n' "$REMOTE_LINES" \
    | awk -F'\t' -v plain="refs/tags/$TAG" '$2 == plain {print $1; exit}')"
fi
[ -n "$REMOTE_TAG_COMMIT" ] \
  || fail "tag '$TAG' does not exist on the remote — push the tag before publishing."
[ "$REMOTE_TAG_COMMIT" = "$COMMIT_SHA" ] \
  || fail "the remote tag '$TAG' resolves to $REMOTE_TAG_COMMIT, but this checkout builds $COMMIT_SHA — the remote release tag and the artifact revision must match."

# ── 3. Transport selection ───────────────────────────────────────────────────
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if command -v gh >/dev/null 2>&1; then
  TRANSPORT="gh"
else
  TRANSPORT="curl"
fi
echo "── transport: $TRANSPORT ($REPO_SLUG)"

# Release state, filled by the find-or-create step below.
RELEASE_ID=""
RELEASE_URL=""
RELEASE_BODY=""

# ── 4a. gh transport ──────────────────────────────────────────────────────────
gh_view_field() { # FIELD_JSON_SPEC  e.g. url / body
  gh release view "$TAG" --repo "$REPO_SLUG" --json "$1" --jq ".$1 // \"\""
}

gh_find_or_create() {
  local attempt err
  for attempt in 1 2 3; do
    if RELEASE_URL="$(gh_view_field url 2>"$TMP/view.err")"; then
      RELEASE_BODY="$(gh_view_field body 2>"$TMP/view.err")" \
        || fail "gh release view failed (body): $(cat "$TMP/view.err")"
      return 0
    fi
    err="$(cat "$TMP/view.err")"
    if printf '%s' "$err" | grep -qiE '404|not found'; then
      # No release for this tag yet → create it (title/body conventions match
      # the desktop workflow's releaseName so the release reads consistently
      # regardless of which side creates it).
      if gh release create "$TAG" --repo "$REPO_SLUG" --draft \
          --title "FUSION ONE $TAG" \
          --notes "$BACKEND_SECTION" \
          --target "$COMMIT_SHA" \
          2>"$TMP/create.err"; then
        RELEASE_URL="$(gh_view_field url 2>"$TMP/view.err")" \
          || fail "gh release view failed after create: $(cat "$TMP/view.err")"
        RELEASE_BODY="$BACKEND_SECTION" # created with our section — body policy: nothing more to do
        return 0
      fi
      err="$(cat "$TMP/create.err")"
      if printf '%s' "$err" | grep -qiE '422|already exist'; then
        echo "── release creation raced (HTTP 422) — re-fetching (attempt $attempt)"
        sleep 2
        continue
      fi
      fail "gh release create failed: $err"
    else
      fail "gh release view failed: $err"
    fi
  done
  fail "could not find or create the release for tag $TAG after 3 attempts."
}

gh_upload_assets() {
  # --clobber replaces ONLY assets whose names match the uploaded files —
  # exactly the two backend names; other assets (desktop .msi/.exe) are
  # never touched.
  gh release upload "$TAG" --repo "$REPO_SLUG" --clobber "$BIN_PATH" "$SHA_PATH" \
    2>"$TMP/upload.err" \
    || fail "gh release upload failed: $(cat "$TMP/upload.err")"
}

gh_update_body() {
  gh release edit "$TAG" --repo "$REPO_SLUG" --notes "$1" 2>"$TMP/edit.err" \
    || fail "gh release edit failed: $(cat "$TMP/edit.err")"
}

# ── 4b. curl transport (GitHub REST API) ──────────────────────────────────────
# JSON plumbing: jq when installed, python3 otherwise (both are standard on
# Ubuntu runners and operator machines).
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
  if ! API_STATUS="$(curl "${args[@]}" "$API_ROOT$path" 2>"$TMP/api.err")"; then
    fail "curl $method $path failed: $(cat "$TMP/api.err")"
  fi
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

curl_find_or_create() {
  local attempt
  for attempt in 1 2 3; do
    # GET the release by tag …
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
    # … 404 → create it (concurrent-create races return 422 → re-GET).
    api_call POST "/repos/$REPO_SLUG/releases" \
      "$(json_create_payload "$TAG" "$COMMIT_SHA" "FUSION ONE $TAG" "$BACKEND_SECTION")"
    case "$API_STATUS" in
      201)
        RELEASE_ID="$(jget "$API_BODY_FILE" id)"
        RELEASE_URL="$(jget "$API_BODY_FILE" html_url)"
        RELEASE_BODY="$BACKEND_SECTION" # created with our section — body policy: nothing more to do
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
  # Replace any existing asset with EXACTLY this name — never any other
  # asset (desktop .msi/.exe etc. are never matched, let alone deleted).
  asset_id="$(jassets "$RELEASE_JSON" | awk -F'\t' -v n="$name" '$2 == n {print $1; exit}')"
  if [ -n "$asset_id" ]; then
    echo "── replacing existing asset: $name"
    api_call DELETE "/repos/$REPO_SLUG/releases/assets/$asset_id"
    [ "$API_STATUS" = "204" ] \
      || fail "DELETE old asset $name failed (HTTP $API_STATUS): $(head -c 400 "$API_BODY_FILE")"
  fi
  # The release JSON's upload_url template → plain URL + ?name=
  upload_base="$(jget "$RELEASE_JSON" upload_url)"
  upload_base="${upload_base%%\{*}"
  [ -n "$upload_base" ] || fail "the release JSON has no upload_url."
  if ! API_STATUS="$(curl -sS --max-time 600 -X POST \
      -H "Authorization: Bearer ${GITHUB_TOKEN}" \
      -H "Content-Type: application/octet-stream" \
      --data-binary "@$file" \
      -o "$TMP/upload.out" -w '%{http_code}' \
      "$upload_base?name=$name" 2>"$TMP/upload.err")"; then
    fail "asset upload $name failed: $(cat "$TMP/upload.err")"
  fi
  [ "$API_STATUS" = "201" ] \
    || fail "asset upload $name failed (HTTP $API_STATUS): $(head -c 400 "$TMP/upload.out")"
}

curl_update_body() {
  api_call PATCH "/repos/$REPO_SLUG/releases/$RELEASE_ID" "$(json_body_payload "$1")"
  [ "$API_STATUS" = "200" ] \
    || fail "PATCH release body failed (HTTP $API_STATUS): $(head -c 400 "$API_BODY_FILE")"
}

# ── 5. Find-or-create the release, then publish the two assets ───────────────
RELEASE_JSON="" # curl transport: the release JSON used for asset listing

if [ "$TRANSPORT" = "gh" ]; then
  gh_find_or_create
  echo "── release: $RELEASE_URL"
  gh_upload_assets
else
  curl_find_or_create
  echo "── release: $RELEASE_URL (id $RELEASE_ID)"
  curl_ensure_asset "$BIN_PATH" "$BIN_NAME"
  curl_ensure_asset "$SHA_PATH" "$SHA_NAME"
fi

# ── 6. Release body policy: never clobber another workflow's body ───────────
# Set the body only when the release has none (empty/whitespace); otherwise
# append the short backend section exactly once. The marker check makes
# re-runs no-ops; a body the desktop workflow wrote is preserved as-is
# (with our short section appended below it, once).
NEW_BODY=""
if [ -z "$(printf '%s' "$RELEASE_BODY" | tr -d '[:space:]')" ]; then
  NEW_BODY="$BACKEND_SECTION"
elif ! printf '%s' "$RELEASE_BODY" | grep -qF "$MARKER"; then
  NEW_BODY="$RELEASE_BODY

$BACKEND_SECTION"
fi
if [ -n "$NEW_BODY" ]; then
  echo "── updating release body (append-only policy)"
  if [ "$TRANSPORT" = "gh" ]; then
    gh_update_body "$NEW_BODY"
  else
    curl_update_body "$NEW_BODY"
  fi
else
  echo "── release body left unchanged (our section is already present)"
fi

# ── 7. Result ─────────────────────────────────────────────────────────────────
echo ""
echo "RELEASE OK"
echo "  release  : $RELEASE_URL"
echo "  tag      : $TAG (commit $COMMIT_SHA)"
echo "  assets   : $BIN_NAME, $SHA_NAME (only these are ever replaced)"
echo "  checksum : verified locally before upload (sha256sum -c)"
echo "  staging  : newly created releases are DRAFTS — the operator publishes the complete coordinated release"
