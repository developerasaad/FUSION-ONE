#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — publication-gating contract verification (repository-owned).
#
# The ISOLATED verification of every publication gate — NO publication is
# ever attempted or possible here (no token with write scope is required
# beyond read; no release, tag or asset is created; the only network use
# is READ-ONLY GitHub API GETs for reference resolution).
#
# Verifies the complete gating contract of the three consolidated
# workflows (server.yml, desktop.yml, android.yml):
#
#   A. scripts/resolve-ref.sh resolve — the build-ref contract:
#        an existing branch, an existing (annotated) tag, a full SHA and a
#        short SHA all resolve to the immutable commit; a nonexistent
#        branch, the incident's nonexistent tag (v2.1.0 before its push),
#        the incident's malformed ref (2.1.0) and a charset-hostile ref are
#        all REFUSED with precise messages, before any checkout.
#   B. scripts/resolve-ref.sh resolve-release — the publication contract:
#        only an EXISTING strict version tag resolves; a branch, a SHA, a
#        non-v-prefixed version and a nonexistent version tag are refused.
#   C. verify-checkout — the exact-revision gate: the right HEAD passes;
#        a wrong SHA and a dirty tree fail.
#   D. verify-release-checkout — the release-revision + version-declaration
#        gate (against an isolated fixture repository carrying a matching
#        tag and version declarations): agreement passes; a drifted
#        declaration fails.
#   E. scripts/release-*.sh own ref gates (defense in depth): a branch ref,
#        a bare SHA and a malformed tag never reach any transport.
#   F. scripts/stage-artifacts.sh — the checksum integrity contract:
#        staging produces a verifying checksum; a tampered artifact fails
#        verification.
#
# Usage:
#   GITHUB_TOKEN=… bash scripts/verify-release-contract.sh
#
# Exit status: 0 only when every contract case passed.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
RESOLVE="$SCRIPT_DIR/resolve-ref.sh"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

pass_count=0
fail_count=0
section() { echo ""; echo "── $1"; }
case_pass() { pass_count=$((pass_count + 1)); echo "   PASS: $1"; }
case_fail() {
  fail_count=$((fail_count + 1))
  echo "   FAIL: $1" >&2
}

# expect_success DESC CMD ARGS...
expect_success() {
  local desc="$1"; shift
  if "$@" >/tmp/contract-out.$$ 2>&1; then
    case_pass "$desc"
  else
    case_fail "$desc — exit $? but success was required; output:"
    sed 's/^/     | /' /tmp/contract-out.$$ >&2
  fi
  rm -f /tmp/contract-out.$$
}

# expect_refusal DESC PATTERN CMD ARGS...
expect_refusal() {
  local desc="$1" pattern="$2"; shift 2
  if "$@" >/tmp/contract-out.$$ 2>&1; then
    case_fail "$desc — the call SUCCEEDED where a refusal was required"
    sed 's/^/     | /' /tmp/contract-out.$$ >&2
  elif grep -qiE "$pattern" /tmp/contract-out.$$; then
    case_pass "$desc"
  else
    case_fail "$desc — refused, but with the wrong diagnostic (expected /$pattern/):"
    sed 's/^/     | /' /tmp/contract-out.$$ >&2
  fi
  rm -f /tmp/contract-out.$$
}

[ -n "${GITHUB_TOKEN:-}" ] \
  || fail "GITHUB_TOKEN is not set — the remote-resolution contract cases need it (read-only)."
[ -x "$RESOLVE" ] || fail "$RESOLVE is not executable."
export GITHUB_REPOSITORY="developerasaad/FUSION-ONE"

# A known-good full commit SHA (origin/main at the time this contract was
# written; refreshed automatically below when the branch resolves).
MAIN_SHA="$(GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve main \
  | awk -F= '/^RESOLVED_SHA=/{print $2; exit}')" \
  || fail "could not resolve 'main' — aborting before any case is recorded."
[ -n "$MAIN_SHA" ] || fail "resolve main produced no SHA."
echo "── contract target: developerasaad/FUSION-ONE @ main=$MAIN_SHA"

# ── A. resolve: the build-ref contract ────────────────────────────────────────
section "A. resolve — existing refs resolve to the immutable commit"
expect_success "resolve the branch 'main'" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve main
expect_success "resolve the annotated tag 'v2.0.13' (peeled to its commit)" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve v2.0.13
expect_success "resolve the full commit SHA" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve "$MAIN_SHA"
expect_success "resolve the short commit SHA" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve "${MAIN_SHA:0:10}"

section "A. resolve — nonexistent/malformed refs are refused BEFORE checkout"
expect_refusal "a nonexistent branch is refused" "does not exist on the remote" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve no-such-branch-xyz-123
expect_refusal "the incident's nonexistent tag (v2.1.0 before its push) is refused" "does not exist on the remote" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve v2.1.0
expect_refusal "the incident's malformed ref (2.1.0) is refused" "does not exist on the remote" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve 2.1.0
expect_refusal "a charset-hostile ref is refused before transport" "does not transport" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve "main;rm -rf /"

# ── B. resolve-release: the publication contract ──────────────────────────────
section "B. resolve-release — only an existing version tag may ever publish"
expect_success "resolve-release the existing version tag v2.0.13" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve-release v2.0.13
expect_refusal "a branch is never a release ref" "is not a version tag" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve-release main
expect_refusal "a commit SHA is never a release ref" "is not a version tag" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve-release "$MAIN_SHA"
expect_refusal "a non-v-prefixed version is never a release ref" "is not a version tag" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve-release 2.1.0
expect_refusal "a nonexistent version tag is refused before checkout (the 48588613012 root cause)" "does not exist on the remote|is not a version tag" \
  env GITHUB_TOKEN="$GITHUB_TOKEN" bash "$RESOLVE" resolve-release v2.1.0

# ── C. verify-checkout: the exact-revision gate (isolated fixture repo) ───────
section "C. verify-checkout — the exact-revision gate (isolated fixture repo)"
FIXTURE="$(mktemp -d)"
trap 'rm -rf "$FIXTURE"' EXIT
(
  cd "$FIXTURE"
  git init -q .
  git config user.name "contract-fixture"
  git config user.email "contract-fixture@example.invalid"
  git commit -q --allow-empty -m "fixture root"
  # The script is copied INTO the fixture before the fixture commit, so the
  # resolver under test is tracked and the fixture tree stays CLEAN (the
  # verify-checkout gate below demands a clean tree by design).
  mkdir -p scripts web/src-tauri mobile
  cp "$RESOLVE" scripts/resolve-ref.sh
  chmod +x scripts/resolve-ref.sh
  printf '{\n  "productName": "FUSION ONE",\n  "version": "9.9.9",\n  "identifier": "com.fusiongadgets.fusionone"\n}\n' > web/src-tauri/tauri.conf.json
  printf '[package]\nname = "app"\nversion = "9.9.9"\nedition = "2021"\n' > web/src-tauri/Cargo.toml
  printf '[[package]]\nname = "app"\nversion = "9.9.9"\n' > web/src-tauri/Cargo.lock
  printf '{\n  "expo": {\n    "name": "FUSION ONE",\n    "version": "9.9.9"\n  }\n}\n' > mobile/app.json
  git add -A
  git commit -q -m "fixture: matching version declarations 9.9.9"
  git tag -a v9.9.9 -m "fixture release tag"
)
FIXTURE_SHA="$(git -C "$FIXTURE" rev-parse HEAD)"
expect_success "verify-checkout accepts the exact resolved HEAD" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-checkout "$FIXTURE_SHA"
expect_refusal "verify-checkout refuses a mismatched revision" "is NOT the resolved revision" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-checkout "0000000000000000000000000000000000000000"
echo "not a commit object" > "$FIXTURE/dirty-marker.txt"
expect_refusal "verify-checkout refuses a dirty tree" "working tree is dirty" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-checkout "$FIXTURE_SHA"
rm -f "$FIXTURE/dirty-marker.txt"

# ── D. verify-release-checkout: the release-revision + declaration gate ───────
section "D. verify-release-checkout — tag == checkout == version declarations"
expect_success "desktop: all three declarations match the tag version" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-release-checkout v9.9.9 "$FIXTURE_SHA" desktop
expect_success "android: mobile/app.json matches the tag version" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-release-checkout v9.9.9 "$FIXTURE_SHA" android
expect_success "server: no file declarations (the revision stamp is the identity)" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-release-checkout v9.9.9 "$FIXTURE_SHA" server
# Drift fixtures: the drifted declaration is COMMITTED and the tag moved
# to the drift commit, so the checkout gates all pass and the version-
# declaration gate is the one that fires (the drift must be diagnosable,
# not masked by a dirty tree).
(
  cd "$FIXTURE"
  printf '{\n  "productName": "FUSION ONE",\n  "version": "9.9.8",\n  "identifier": "com.fusiongadgets.fusionone"\n}\n' > web/src-tauri/tauri.conf.json
  git add -A
  git commit -q -m "fixture drift: tauri.conf.json at 9.9.8"
  git tag -f -a v9.9.9 -m "fixture release tag" >/dev/null 2>&1
)
DRIFT_SHA="$(git -C "$FIXTURE" rev-parse HEAD)"
expect_refusal "desktop: a drifted tauri.conf.json version fails the gate" "does not declare version" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-release-checkout v9.9.9 "$DRIFT_SHA" desktop
(
  cd "$FIXTURE"
  printf '{\n  "expo": {\n    "name": "FUSION ONE",\n    "version": "9.9.8"\n  }\n}\n' > mobile/app.json
  git add -A
  git commit -q -m "fixture drift: mobile/app.json at 9.9.8"
  git tag -f -a v9.9.9 -m "fixture release tag" >/dev/null 2>&1
)
DRIFT_SHA="$(git -C "$FIXTURE" rev-parse HEAD)"
expect_refusal "android: a drifted mobile/app.json version fails the gate" "mobile/app.json expo.version" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-release-checkout v9.9.9 "$DRIFT_SHA" android
expect_refusal "an unknown platform is refused" "unknown platform" \
  bash "$FIXTURE/scripts/resolve-ref.sh" verify-release-checkout v9.9.9 "$DRIFT_SHA" nosuchplatform

# ── E. release-*.sh own ref gates (defense in depth) ───────────────────────────
section "E. release-*.sh ref gates — defense in depth (no transport is reached)"
for script in release-server.sh release-desktop.sh release-android.sh; do
  expect_refusal "$script refuses a branch ref" "is not a version tag" \
    env GITHUB_TOKEN="dummy-not-used" bash "$SCRIPT_DIR/$script" main
  expect_refusal "$script refuses a bare SHA" "is not a version tag" \
    env GITHUB_TOKEN="dummy-not-used" bash "$SCRIPT_DIR/$script" "$MAIN_SHA"
  expect_refusal "$script refuses a non-v-prefixed version" "is not a version tag" \
    env GITHUB_TOKEN="dummy-not-used" bash "$SCRIPT_DIR/$script" 2.1.0
  expect_refusal "$script refuses a NONEXISTENT version tag before any artifact or transport" "missing .*dist/" \
    env GITHUB_TOKEN="dummy-not-used" bash "$SCRIPT_DIR/$script" v8.8.8-never-pushed
done

# ── F. stage-artifacts.sh — the checksum integrity contract ────────────────────
section "F. stage-artifacts.sh — staging + SHA-256 verification"
printf 'fixture installer bytes\n' > "$FIXTURE/source.bin"
expect_success "staging produces the artifact + a verifying checksum" \
  bash "$SCRIPT_DIR/stage-artifacts.sh" contract "FUSION-ONE-v9.9.9-fixture.bin" "$FIXTURE/source.bin"
[ -f "$REPO_ROOT/dist/contract/FUSION-ONE-v9.9.9-fixture.bin" ] \
  && case_pass "the staged artifact exists under dist/contract/" \
  || case_fail "the staged artifact is missing"
printf 'tampered bytes\n' >> "$REPO_ROOT/dist/contract/FUSION-ONE-v9.9.9-fixture.bin"
expect_refusal "a tampered artifact fails checksum verification" "FAILED" \
  bash -c "cd '$REPO_ROOT/dist/contract' && sha256sum -c FUSION-ONE-v9.9.9-fixture.bin.sha256"
rm -rf "$REPO_ROOT/dist/contract"

# ── Result ─────────────────────────────────────────────────────────────────────
echo ""
echo "CONTRACT VERIFICATION: $pass_count passed, $fail_count failed"
[ "$fail_count" -eq 0 ] || exit 1
echo "ALL CONTRACT CASES PASSED — no publication was attempted or possible at any point."
