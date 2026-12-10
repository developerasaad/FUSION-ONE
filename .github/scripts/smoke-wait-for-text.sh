#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.
#
# Startup-smoke text waiter: poll the emulator's accessibility tree until
# the expected TEXT becomes visible (the rendered-surface proof), bounded
# by a timeout. Fail with the last UI dump on timeout.
#
# Usage: bash smoke-wait-for-text.sh "<expected text>" <max-seconds>
set -euo pipefail

EXPECTED="${1:?expected text required}"
MAX_SECONDS="${2:-90}"
ADB="${ANDROID_HOME}/platform-tools/adb"

dump() {
  # uiautomator writes the window hierarchy to the device's sdcard; RN
  # Text nodes surface as text= attributes in the dump.
  "$ADB" shell uiautomator dump /sdcard/window_dump.xml >/dev/null 2>&1 || true
  "$ADB" shell cat /sdcard/window_dump.xml 2>/dev/null || echo ""
}

ELAPSED=0
INTERVAL=5
while [ "$ELAPSED" -lt "$MAX_SECONDS" ]; do
  XML="$(dump)"
  if printf '%s' "$XML" | grep -qF "$EXPECTED"; then
    echo "verified surface text after ${ELAPSED}s: $EXPECTED"
    exit 0
  fi
  sleep "$INTERVAL"
  ELAPSED=$((ELAPSED + INTERVAL))
done

echo "TIMEOUT after ${MAX_SECONDS}s waiting for: $EXPECTED"
echo "last window dump:"
dump
exit 1
