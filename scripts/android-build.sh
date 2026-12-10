#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# FUSION ONE — canonical Expo prebuild + standalone APK compilation
# (repository-owned).
#
# THE ONE Android compilation architecture. The android.yml workflow
# (verify-mobile / startup-smoke / build-android jobs) is a thin runner:
# every native build decision lives HERE. This script consolidates the
# prebuild, the deterministic gradle-wrapper hardening, the ABI scoping,
# the signing configuration and the embedded-bundle assert that were
# previously duplicated across android-ci.yml, android-smoke.yml and
# android-release.yml — one path, three callers:
#
#   scripts/android-build.sh --abi x86_64    --signing ci-debug
#   scripts/android-build.sh --abi arm64-v8a --signing ci-debug
#   scripts/android-build.sh --abi arm64-v8a --signing operator
#
# Requirements on the caller (the workflow):
#   * the repository is checked out at the resolved revision;
#   * bun install --frozen-lockfile ran at the repository root;
#   * JDK 21 + the Android SDK are set up (JAVA_HOME/ANDROID_HOME).
#
# Every established correction is preserved verbatim:
#   * expo prebuild --platform android --no-install (native dirs are never
#     committed; regenerated fresh from the TypeScript tree every run);
#   * the prebuild-generated gradle-wrapper.jar is NOT reliably executable
#     (NUL padding after the zip EOCD — zip-valid, java-rejected; b35053a)
#     → deterministic replacement from @react-native/gradle-plugin;
#   * the RELEASE variant (embedded Hermes bundle), never the debug variant
#     (assembleDebug loads JS from a Metro dev server — the operator's
#     startup-defect root cause);
#   * the embedded index.android.bundle assert (the dead-splash regression);
#   * the CI throwaway debug keystore signs ci-debug builds so the artifact
#     INSTALLS on a device (never the distribution signing);
#   * the operator's release keystore (repository secrets) signs `operator`
#     builds — the ONLY path that may ever be published.
#
# Signing modes:
#   ci-debug  ANDROID_KEYSTORE_* env vars are NOT used. A throwaway PKCS12
#             keystore is generated (regenerated every run, never a secret).
#   operator  REQUIRES all four env vars non-empty:
#             ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD,
#             ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD.
#             Missing credentials fail LOUDLY here (an explicitly requested
#             Android publication must never silently succeed unsigned).
#
# Output: prints the assembled APK path as the last line (for the caller's
# artifact staging). Exit status: 0 only when the APK exists with the
# embedded bundle.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
MOBILE_DIR="$REPO_ROOT/mobile"
ANDROID_DIR="$MOBILE_DIR/android"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

ABI=""
SIGNING=""
while [ $# -gt 0 ]; do
  case "$1" in
    --abi)     ABI="$2"; shift 2 ;;
    --signing) SIGNING="$2"; shift 2 ;;
    *) fail "unknown argument: $1 (expected --abi x86_64|arm64-v8a --signing ci-debug|operator)" ;;
  esac
done
case "$ABI" in
  x86_64|arm64-v8a) ;;
  *) fail "missing/invalid --abi (expected x86_64 or arm64-v8a)" ;;
esac
case "$SIGNING" in
  ci-debug|operator) ;;
  *) fail "missing/invalid --signing (expected ci-debug or operator)" ;;
esac

[ -f "$MOBILE_DIR/package.json" ] \
  || fail "mobile/package.json not found — run this script from a FUSION ONE checkout."
[ -n "${ANDROID_HOME:-}" ] \
  || fail "ANDROID_HOME is not set — set up the Android SDK before calling this script."

echo "── canonical Android build: abi=$ABI signing=$SIGNING"

# ── 1. expo prebuild (regenerates mobile/android fresh; --no-install keeps ───
# the workspace's frozen-lockfile install authoritative)
echo "── expo prebuild (platform android, no install)"
(cd "$MOBILE_DIR" && bunx --bun expo prebuild --platform android --no-install)

# ── 2. Deterministic gradle-wrapper hardening (the NUL-padding fix, verbatim)
echo "── replace the gradle wrapper jar with the known-good executable wrapper"
(
  cd "$ANDROID_DIR"
  SRC="$(find ../../node_modules/.bun/@react-native+gradle-plugin* -name gradle-wrapper.jar -size +10k | head -1)"
  if [ -z "$SRC" ]; then echo "no replacement wrapper jar found"; exit 1; fi
  cp "$SRC" gradle/wrapper/gradle-wrapper.jar
  SIZE=$(stat -c%s gradle/wrapper/gradle-wrapper.jar 2>/dev/null || stat -f%z gradle/wrapper/gradle-wrapper.jar)
  echo "wrapper jar replaced from: $SRC ($SIZE bytes)"
)

# ── 3. ABI scoping (the requested variant only) ──────────────────────────────
echo "── scope the build to the $ABI ABI"
(
  cd "$ANDROID_DIR"
  echo "" >> gradle.properties
  echo "reactNativeArchitectures=$ABI" >> gradle.properties
)

# ── 4. Signing configuration ──────────────────────────────────────────────────
if [ "$SIGNING" = "operator" ]; then
  echo "── operator release keystore signing"
  : "${ANDROID_KEYSTORE_BASE64:?ANDROID_KEYSTORE_BASE64 is required for --signing operator}"
  : "${ANDROID_KEYSTORE_PASSWORD:?ANDROID_KEYSTORE_PASSWORD is required for --signing operator}"
  : "${ANDROID_KEY_ALIAS:?ANDROID_KEY_ALIAS is required for --signing operator}"
  : "${ANDROID_KEY_PASSWORD:?ANDROID_KEY_PASSWORD is required for --signing operator}"
  (
    cd "$ANDROID_DIR"
    printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode > release.keystore
    chmod 600 release.keystore
    cat > app/release-signing.gradle <<GRADLE
android {
    signingConfigs {
        release {
            storeFile file('../release.keystore')
            storePassword System.getenv('KEYSTORE_PASSWORD')
            keyAlias System.getenv('KEY_ALIAS')
            keyPassword System.getenv('KEY_PASSWORD')
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
        }
    }
}
GRADLE
    echo 'apply from: file("release-signing.gradle")' >> app/build.gradle
  )
else
  echo "── CI throwaway debug keystore signing (never the distribution signing)"
  (
    cd "$ANDROID_DIR"
    keytool -genkeypair -v -storetype PKCS12 \
      -keystore debug.keystore -storepass android \
      -alias androiddebugkey -keypass android \
      -keyalg RSA -keysize 2048 -validity 10000 \
      -dname "CN=FUSION ONE CI Debug, OU=Mobile, O=Fusion Gadgets, L=CI, S=CI, C=IN"
    cat > app/ci-release-signing.gradle <<'GRADLE'
// CI-only: sign the release variant with the generated debug
// keystore so the standalone APK installs (throwaway — never the
// distribution signing).
android {
    signingConfigs {
        ciDebug {
            storeFile file('../debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.ciDebug
        }
    }
}
GRADLE
    echo 'apply from: file("ci-release-signing.gradle")' >> app/build.gradle
  )
fi

# The gradle build reads the operator keystore passwords through env vars
# (never written to any file).
if [ "$SIGNING" = "operator" ]; then
  export KEYSTORE_PASSWORD="$ANDROID_KEYSTORE_PASSWORD"
  export KEY_ALIAS="$ANDROID_KEY_ALIAS"
  export KEY_PASSWORD="$ANDROID_KEY_PASSWORD"
fi

# ── 5. Assemble the standalone RELEASE variant (embedded Hermes bundle) ──────
echo "── assembleRelease"
(cd "$ANDROID_DIR" && ./gradlew assembleRelease --stacktrace)

# ── 6. The embedded-bundle assert (the startup-defect regression, verbatim) ──
echo "── assert the embedded JavaScript bundle"
(
  cd "$ANDROID_DIR"
  BUNDLE=$(find app/build/generated/assets -name 'index.android.bundle' -print -quit || true)
  if [ -z "$BUNDLE" ]; then
    echo "FATAL: no embedded index.android.bundle — the artifact would not launch standalone" >&2
    exit 1
  fi
  echo "embedded bundle: $BUNDLE ($(du -h "$BUNDLE" | cut -f1))"
)

APK_PATH="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
[ -f "$APK_PATH" ] || fail "assembled APK not found at $APK_PATH"
echo "── canonical Android build complete: $APK_PATH"
echo "$APK_PATH"
