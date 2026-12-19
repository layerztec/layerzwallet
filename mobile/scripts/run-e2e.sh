#!/usr/bin/env bash
# Runs the mobile Maestro e2e flows one after another against an already booted
# emulator/simulator (or USB device) that has the app installed.
# Used by .github/workflows/e2e-android.yml / e2e-ios.yml and for local runs.
#
# Usage (from anywhere):
#   mobile/scripts/run-e2e.sh <android|ios> [flow ...]
#
#   flow            flow name without extension (e.g. `home swap`); default: the full list below
#   E2E_RETRIES     attempts per flow, default 5
#   E2E_ARTIFACTS   dir for Maestro debug output (logs, screenshots), default mobile/e2e-artifacts
#   MAESTRO_TEST_MNEMONIC  funded test wallet; read by restore / send-spark / send-token
#
# Every flow starts with `launchApp: clearState + clearKeychain`, so sharing one device is safe.

set -uo pipefail

PLATFORM="${1:-}"
[ $# -gt 0 ] && shift

FLOWS=(home wallet-creation-and-selftest receive restore swap biometric-toggle-test send-spark send-token)

case "$PLATFORM" in
  android)
    FLOWS+=(browser)
    ;;
  ios)
    # browser.yml doesn't work on iOS because maestro doesn't recognize ids in the webview
    # https://github.com/mobile-dev-inc/Maestro/issues/2293
    ;;
  *)
    echo "usage: $0 <android|ios> [flow ...]" >&2
    exit 2
    ;;
esac

[ $# -gt 0 ] && FLOWS=("$@")

cd "$(dirname "$0")/.." || exit 2

RETRIES="${E2E_RETRIES:-5}"
ARTIFACTS="${E2E_ARTIFACTS:-e2e-artifacts}"

if [ -z "${MAESTRO_TEST_MNEMONIC:-}" ]; then
  echo "warning: MAESTRO_TEST_MNEMONIC is not set; restore / send-spark / send-token will fail" >&2
fi

group() { [ -n "${GITHUB_ACTIONS:-}" ] && echo "::group::$1" || echo "=== $1"; }
endgroup() { [ -n "${GITHUB_ACTIONS:-}" ] && echo "::endgroup::" || true; }

passed=()
failed=()

for flow in "${FLOWS[@]}"; do
  file=".maestro/${flow}.yml"
  if [ ! -f "$file" ]; then
    echo "error: no such flow: $file" >&2
    failed+=("$flow (missing)")
    continue
  fi

  ok=0
  for attempt in $(seq 1 "$RETRIES"); do
    group "$flow: attempt $attempt/$RETRIES"
    if maestro test --debug-output "$ARTIFACTS/$flow-attempt$attempt" --flatten-debug-output "$file"; then
      ok=1
    fi
    endgroup
    [ "$ok" -eq 1 ] && break
  done

  if [ "$ok" -eq 1 ]; then
    passed+=("$flow (attempt $attempt)")
  else
    failed+=("$flow")
  fi
done

echo
echo "e2e summary ($PLATFORM): ${#passed[@]} passed, ${#failed[@]} failed"
for f in ${passed[@]+"${passed[@]}"}; do echo "  PASS $f"; done
for f in ${failed[@]+"${failed[@]}"}; do echo "  FAIL $f"; done

[ "${#failed[@]}" -eq 0 ]
