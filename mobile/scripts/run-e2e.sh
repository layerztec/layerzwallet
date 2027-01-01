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
#   E2E_ARTIFACTS   dir for the debug output of failed attempts (Maestro logs and screenshots, plus logcat
#                   on CI), default mobile/e2e-artifacts
#   MAESTRO_TEST_MNEMONIC  funded test wallet; read by restore / send-spark / send-token.
#                          TEST_MNEMONIC is used when it is not set.
#
# Every flow starts with `launchApp: clearState + clearKeychain`, so sharing one device is safe.
#
# CI uploads E2E_ARTIFACTS from failed runs and the repo is public. Maestro's debug output (maestro.log,
# commands-*.json, screenshots) and logcat (one key press per typed character) record whatever a flow types,
# so on CI nothing from a flow that uses the mnemonic is written there. Maestro also writes every MAESTRO_*
# variable into that output, used by the flow or not, so only a flow whose own file names the mnemonic gets it.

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

# Maestro only hands MAESTRO_* env vars over to the flows, so accept the plain name as well
export MAESTRO_TEST_MNEMONIC="${MAESTRO_TEST_MNEMONIC:-${TEST_MNEMONIC:-}}"

RETRIES="${E2E_RETRIES:-5}"
ARTIFACTS="${E2E_ARTIFACTS:-e2e-artifacts}"

on_ci() { [ -n "${GITHUB_ACTIONS:-}" ]; }
group() { on_ci && echo "::group::$1" || echo "=== $1"; }
endgroup() { on_ci && echo "::endgroup::" || true; }

passed=()
failed=()

for flow in "${FLOWS[@]}"; do
  file=".maestro/${flow}.yml"
  if [ ! -f "$file" ]; then
    echo "error: no such flow: $file" >&2
    failed+=("$flow (missing)")
    continue
  fi

  secret=0
  grep -q 'MAESTRO_TEST_MNEMONIC' "$file" && secret=1

  # without the mnemonic these flows sit on the 5 min restore timeout in every attempt
  if [ "$secret" -eq 1 ] && [ -z "$MAESTRO_TEST_MNEMONIC" ]; then
    echo "error: $flow needs MAESTRO_TEST_MNEMONIC or TEST_MNEMONIC, skipping it as failed" >&2
    failed+=("$flow (test mnemonic is not set)")
    continue
  fi

  ok=0
  for attempt in $(seq 1 "$RETRIES"); do
    out="$ARTIFACTS/$flow-attempt$attempt"
    debug=(--debug-output "$out" --flatten-debug-output)
    # never point a mnemonic flow at the uploaded dir: a job timeout mid-flow would skip the cleanup below
    if on_ci && [ "$secret" -eq 1 ]; then debug=(); fi

    # start every attempt with an empty logcat, so that a dump never carries key presses of an earlier flow
    logcat_clean=0
    if on_ci && [ "$PLATFORM" = android ] && adb logcat -c > /dev/null 2>&1; then logcat_clean=1; fi

    run=(maestro)
    if [ "$secret" -eq 0 ]; then run=(env -u MAESTRO_TEST_MNEMONIC maestro); fi

    group "$flow: attempt $attempt/$RETRIES"
    if "${run[@]}" test ${debug[@]+"${debug[@]}"} "$file"; then
      ok=1
    fi
    endgroup

    # second line of defence: never keep output that has the mnemonic in it
    tainted=$secret
    if [ -n "$MAESTRO_TEST_MNEMONIC" ] && [ -d "$out" ] && grep -rqF -e "$MAESTRO_TEST_MNEMONIC" "$out"; then tainted=1; fi

    if [ "$ok" -eq 1 ] || { on_ci && [ "$tainted" -eq 1 ]; }; then
      rm -rf "$out"
    elif [ "$logcat_clean" -eq 1 ]; then
      mkdir -p "$out"
      adb logcat -d > "$out/logcat.txt" 2> /dev/null || true
    fi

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
