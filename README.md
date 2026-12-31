# Layerz Wallet

Experience the future of Bitcoin with Layer2-focused wallet. Bitcoin-only, non-custodial, opensource.

* Mobile apps (iOS/Android)
* Browser extension
* Desktop apps (macOS/Linux/Windows)

> **Developer Preview Release**
> This is an early access version for developers. Use with caution and report any issues you encounter.

## L2s supported (current and upcoming)

- [x] Bitcoin base layer
- [x] Rootstock
- [x] Citrea (testnet)
- [x] Alpen (testnet)
- [x] Liquid & Liquid assets
- [x] Ark (by ArkLabs) (testnet)
- [x] Spark
- [x] RGB (testnet)
- [x] Lightning (Spark, Ark)
- [ ] Taproot assets

## Other features (current and upcoming)

- [ ] Hardware wallet support (single-sig & multi-sig)
- [X] Code opensourced
- [ ] Bridging from base layer to Layer 2
- [ ] Swaps between Layers

# Project structure

This is a monorepo with 3 subprojects, `mobile/`, `ext/` & `desktop/`. Mobile app is built with React Native (Expo), Extension is built with React, and the Desktop app is built with [Electrobun](https://electrobun.dev) (Bun runtime) + Vite/React.
Shared code (anything that can be reused, cryptography, network fetchers, react hooks) are shared in `shared/`


## Installing and Running (ext)


- Run `npm install` to install the dependencies.
- Run `npm start`
- Load your extension on Chrome following:
  1.  Access `chrome://extensions/`
  2.  Check `Developer mode`
  3.  Click on `Load unpacked extension`
  4.  Select the `build` folder.

## Installing and Running (mobile)

- Run `npm install` to install the dependencies.
- Run `npm start`
- Use Dev build to scan QR code from terminal

Development build for android (produces apk that has to load bundle remotely): `eas build --platform android --profile development-simulator --local`

## Installing and Running (desktop)

The desktop app uses [Bun](https://bun.sh) (see `desktop/bun.lock`), not npm.

- Run `bun install` to install the dependencies.
- Run `bun start` to build the views (Vite) and launch the app (`electrobun dev`).
- Run `bun run dev` for a watch-mode dev build.

> On Linux the app bundles CEF (Chromium Embedded Framework) instead of WebKitGTK, which is weak for the WASM-heavy wallet UI.

## Tests

TBD

## e2e (ext)

- `npx playwright install`
- `npx playwright install-deps`
- `./utils/add-sepolia.sh`
- `npm run build`
- `npm run e2e`

## e2e (desktop)

Playwright drives the real app (Bun process and native window), not a web page: it starts the app and attaches to its webview over the Chrome DevTools Protocol. Tests are in `desktop/src/tests/e2e/`.

From `desktop/`:

- `bun run e2e:build` builds the app with `LAYERZ_E2E=1`: an open debugging port and its own app identifier, `com.layerzwallet.desktop.e2e`, so the profile of a real wallet is never touched. The build gets no analytics key, so test runs are not reported.
- `bun run e2e` runs the tests. Each one starts the app with an empty profile. A test that asks for `relaunch` can stop the app and start it again on the profile it has filled.

| OS      | Webview under test | Same as shipped                                               | Runs in CI                |
| ------- | ------------------ | ------------------------------------------------------------- | ------------------------- |
| Linux   | CEF                | yes                                                           | yes (`desktop-e2e`, xvfb) |
| Windows | WebView2           | yes                                                           | yes (`desktop-e2e`)       |
| macOS   | CEF                | no: the shipped app uses WKWebView, which cannot be automated | yes (`desktop-e2e`)       |

Seeds with funds: run with `LAYERZ_E2E_HIDE_SECRETS=1 bun run e2e`, as CI does. The app then draws every seed in transparent ink (the typed one and the generated one), so screenshots never show it, and Playwright keeps no trace and no HTML report, which would quote every typed value. Only a dev build started with `LAYERZ_E2E=1`, as the tests start it, takes the variable: a released app ignores it. Set to anything but `0`, an empty value included, it is on. The rest is up to the test author:

- Enter a seed with `typeSecret()` from `helpers.ts`, never with `fill()`: Playwright quotes the value in the log of a failed `fill()`, and the job log is public to everyone who can read the repository. In a run that hides seeds, `typeSecret()` also refuses to type into a field that would show the seed.
- Never assert on a seed or locate an element by it, and never assert on or act on an element once it holds a seed: a failed assertion prints the value it was given and the start of the element's text. Read what you need out of the page with `evaluate()` and assert on that.
- A new screen that shows a seed or a private key hides it only if its element has the class `secret-text`.
- Take a seed with funds from `fundedMnemonic()`: it reads `TEST_MNEMONIC` and skips the test when the variable is missing or the run does not hide seeds. A test on that seed must not broadcast: the three systems run at once, and the extension's tests use the same seed. `send.spec.ts` shows how to make the page unable to.
- The app writes its log to `app.raw.log`. When a test ends, a copy without what `typeSecret()` typed and without `TEST_MNEMONIC` becomes `app.log`, and the raw file is deleted: a seed is found as its words in a row, in any letter case. Not a seed printed word by word or encoded, and not what is derived from it. Never publish `app.raw.log`: it is what is left when a run was killed before the copy was made.
- Never publish `error-context.md` of such a run. Playwright writes the page into it as text, seeds included, and has no switch that covers every case. The `desktop-e2e` job uploads only screenshots and the app's log.

Notes:

- Playwright needs Node 20+ on `PATH`: it does not run under Bun.
- `bun run start` and `bun run dev` build into the same folder as `bun run e2e:build`. The tests refuse to start a build that is not an e2e build: run `bun run e2e:build` again.
- macOS: if `electrobun` exits silently, its downloaded CLI has a broken signature. Fix it with `codesign --force --sign - node_modules/electrobun/bin/electrobun`.
- Windows: an elevated process ignores `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, which is how the tests open the port, so run the tests from a non-elevated shell. The `desktop-e2e` job sets a machine-wide WebView2 policy instead. Do not copy that to a machine with a real wallet: the policy opens the debugging port of every app `bun.exe` hosts, the installed wallet included.

## e2e (mobile)

We are using Maestro. Test flows are located in `mobile/.maestro/`.

On every pull request the app is built and tested on free GitHub-hosted runners: `.github/workflows/e2e-android.yml` (release apk on an Android emulator) and `.github/workflows/e2e-ios.yml` (Release simulator build on an iOS simulator). Both can also be started manually (`workflow_dispatch`). Each workflow builds once, then a single job runs the flows one after another via `mobile/scripts/run-e2e.sh` (up to 5 attempts per flow); Maestro logs and screenshots (plus logcat on Android) of failed attempts are uploaded as an artifact, except for the flows that type the test mnemonic (restore, send-spark, send-token): the artifacts are public and that debug output contains the seed, so for those only the job log is available. Pull requests from forks are skipped, as they have no access to the secrets. On iOS the build and the flows share one macOS job, because GitHub often has no macOS runner to give; "Re-run failed jobs" reuses the app that run already built.

Caches: a cache saved by a pull request is visible to that pull request alone, so both workflows also run on master when a merge changes what the caches are keyed on (the `paths` of the `push` trigger in each workflow: the lockfile, `mobile/app.json`, the Breez script, the workflow itself). Such a run only builds, and saves the caches that pull requests restore: npm, Gradle, CocoaPods, the Breez artifacts and, for iOS, the compiler cache (ccache), which is saved from master only. Nothing refreshes them on a schedule: GitHub drops a cache nobody restored for 7 days, and a new Xcode on the runner makes the compiler cache useless until the next such merge. Every such run saves a compiler cache of its own (about 250 MB) and nothing deletes the earlier ones: they are never restored again, so GitHub drops them first when the repository is over its 10 GB. To refresh by hand, run the build on master: `gh workflow run e2e-ios.yml -f build-only=true`. To drop a compiler cache that went bad, raise the `v1` in all three of its keys in `.github/actions/build-ios-simulator-app/action.yml`.

To run the same thing locally:

- build and install the app on a booted emulator / simulator / USB-connected Android device, for example
  - Android: `npx expo prebuild --platform android && (cd android && ./gradlew assembleRelease) && adb install -r android/app/build/outputs/apk/release/app-release.apk` (or grab `layerz-android-apk` from a CI run)
  - iOS: `eas build --platform ios --profile simulator --local`, then `xcrun simctl install booted LayerzWallet.app`
- run the tests from `mobile/`: `TEST_MNEMONIC="..." ./scripts/run-e2e.sh android` (or `ios`; `MAESTRO_TEST_MNEMONIC` works too); pass flow names to run only some of them, e.g. `./scripts/run-e2e.sh ios home swap`


## Build

* local android build: `eas build --platform android --profile preview --local`
* ext build: `npm run build`
* desktop build: `bun run build` (from `desktop/`) — runs Vite + `electrobun build --env=stable`, emitting distributables to `desktop/artifacts/`.

Electrobun only builds for the host platform/arch, so desktop distributables are produced in CI on a runner per OS: the `desktop-build-macos` (arm64), `desktop-build-linux` (x64), and `desktop-build-windows` (x64) jobs in `.github/workflows/build.yml` run `bun run build` and upload the `artifacts/` folder.

### Store submits (EAS Workflows)

Production builds and store submission run automatically on pushes to **`master`** via `mobile/.eas/workflows/submit-android.yml` (Play Store + release APK) and `submit-ios.yml` (TestFlight). They run **only when that push changes files under `mobile/`**; merges that touch only `ext/`, `shared/`, docs, etc. do not trigger them.

To submit without a `mobile/` change (or to re-run after a skipped push), from `mobile/`:

```
eas workflow:run .eas/workflows/submit-android.yml
eas workflow:run .eas/workflows/submit-ios.yml
```

## iOS Dev Client (TestFlight)

A separate iOS app record exists on App Store Connect for distributing an
Expo Dev Client build via TestFlight (bundle id `com.layerzwallet.mobile.devclient`,
ASC app id `6762009368`). The binary is signed as a regular App Store build but
embeds `expo-dev-client`, so once installed from TestFlight it can load any
branch's JS bundle remotely from `expo start --dev-client`.

The bundle id is swapped at prebuild time via the `APP_VARIANT=devclient`
env var (see `mobile/app.config.js`); the production app's identity is
unaffected.

Build remotely on EAS and auto-submit to TestFlight in one shot:

```
cd mobile
eas build --platform ios --profile development-device-ios --auto-submit-with-profile=devclient
```

Or in two steps if you want to inspect the build first:

```
eas build --platform ios --profile development-device-ios
eas submit --platform ios --profile devclient --latest
```

Credentials (distribution cert + provisioning profile) are managed by EAS;
first run will prompt for an Apple ID and create them automatically.
