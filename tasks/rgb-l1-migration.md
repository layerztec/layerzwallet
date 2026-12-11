# RGB migration: rgb-sdk-rn beta.39 (RLN) → beta.41 (`RgbLibRn`, L1 only)

Status: IN PROGRESS on branch `rgb-l1` (2026-11-18). UTEXO answered (below).
Decisions (user, 2026-11-18):

- nothing shipped with RGB → no backup compatibility needed; Lightning dropped;
- migrate NOW without cloud backup (phase 3 option C as the interim state:
  ledger kept as scaffolding, "no cloud backup" banner, manual file
  export/import in Tools);
- mainnet USDT IS in scope → mainnet enablement is GATED on cloud recovery
  (option A if UTEXO ships VSS on RgbLibRn, else option B — our own). The
  migration itself lands on testnet first; the mainnet switch is the last
  step and does not flip until restore-by-seed is proven (X2/X11/X13/X15);
- ext migrates in the same effort (rgb-sdk-web beta.13, `RgbLibWeb`).

## UTEXO answers (chat, 2026-11-18)

- LN may come back, not anytime soon (RLN production readiness: Q1).
- File backup only for now; VSS on L1 "soon" → option A stays the target
  for mainnet recovery, option C is the interim.
- Use the SDK through `UTEXOWallet` (more shared functionality will land
  there; eases Web↔RN).
- Release: RGB USDT on-chain on bitcoin mainnet + a Mint UI (mint by locking
  USDT on any chain). Public-signet Mint UI link promised, not available yet
  → proceed without it; WebRGB burn/mint surface stays out of v1.

## Target stack

| package                            | now                              | target                                                       |
| ---------------------------------- | -------------------------------- | ------------------------------------------------------------ |
| `@utexo/rgb-sdk-rn`                | beta.39 (UTEXOWallet + RLN 0.17) | beta.41 (`RgbLibRn` engine, native rgb-lib bfa.6)            |
| `@utexo/rgb-sdk`                   | —                                | beta.10 (`UTEXOWallet({engine})` facade, `/webrgb` provider) |
| `@utexo/rgb-sdk-core`              | beta.9                           | beta.10 (`SharedWalletApi` v1)                               |
| `@utexo/webrgb` / `-walletconnect` | 0.1.3 / 0.1.3                    | 0.1.6 / 0.1.5                                                |
| WalletConnect / WalletKit          | 2.25 / 1.6.0                     | unchanged (walletkit pins 2.25)                              |

## What the new engine gives / takes away

Same names, mostly same shapes (keep): `getAddress`, `getBtcBalance`,
`listUnspents`, `createUtxos`, `sendBtc`, `blindReceive`, `witnessReceive`,
`failTransfers`, `syncWallet`, `refreshWallet`, `refreshTransfers`,
`listAssets`, `listTransfers`, `listTransactions`, `issueAssetNia`,
`decodeRGBInvoice`, `estimateFeeRate`, `isDisposed`, `dispose`.

Changed:

- construct: `new RgbLibRn({network:'utexo', storageDirPath, …}, mnemonic)` →
  `init()` (no params) → auto-connect / `goOnline()`. No `createWallet`, no
  RLN password, no signer, no unlock params, no LSP.
- send: `onchainSend(...)` single call (no `sendBegin/sendEnd`); `skipSync`
  refused. Native parses the invoice itself and uses its transport endpoints
  → our `PATCH(layerz)` endpoints patch should become unnecessary (verify on
  iOS, then delete `patches/@utexo+rgb-sdk-rn+*.patch`).
- errors: `WalletBackendError` with codes (`KEYS_UNAVAILABLE`,
  `WALLET_STORAGE_IN_USE`, `INSUFFICIENT_FUNDS`, …) — remap our classifiers.
- identity: `getNodeInfo()` gone; `getWalletIdentity()` = `{id, network,
protocol}` (no pubkey). WalletConnect `account` needs a new stable public
  id (derive from the colored account xpub / master fingerprint ourselves).
- WebRGB provider moved to `@utexo/rgb-sdk/webrgb`; `WebRgbProvider` now
  REQUIRES `burn.operations` in options even if burn isn't offered — check
  whether a no-op store is acceptable or we must gate the method list.

Gone:

- Lightning entirely (channels, LN invoices, LSP, lightning address).
- VSS: `vssBackup`, `vssBackupInfo`, `restoreFromVss`, fence, auto-backup.
  Only `exportBackup({password}) → bytes`, `exportBackupToFile`, and module
  fn `restoreBackupFromFile({filePath,password,dataDir})` (dataDir must be
  new/empty). Facade README: VSS on RgbLibRn = **no**, on RgbLibWeb = yes.
  Core still ships `deriveVssSigningKeyFromMnemonic`,
  `buildVssConfigFromMnemonic`, `DEFAULT_VSS_SERVER_URL`.

Build requirements:

- TurboModule-only (New Architecture) — RN 0.86 / Expo 57: already on.
- iOS deployment target 16.0 (set via expo-build-properties).
- Android ABIs: only `arm64-v8a`, `x86_64` (we currently also build
  `armeabi-v7a`, `x86`) → `reactNativeArchitectures` in gradle.properties via
  config plugin. Check breez/spark natives are fine with that (they are
  per-ABI .so; dropping ABIs is safe).
- iOS xcframeworks are NOT in the tarball: SDK `postinstall` downloads them
  (macOS, https + sha256). EAS local sandbox runs npm install → needs
  network; add a loud check like `ensure-breez-artifacts.js`.
- Android: Maven `com.utexo:rgb-lib-bfa-android` — check repo is reachable
  from the EAS gradle config (may need a `maven {}` entry).

## Phases

### 0. Branch + spike (½ day)

- [ ] branch `rgb-l1` off `rgb-two`.
- [ ] bump deps, add `@utexo/rgb-sdk`, drop the beta.39 patch (keep file
      until iOS send is verified).
- [ ] app.json: iOS 16, ABI filter; build both platforms with an EMPTY
      adapter stub → proves native linking before touching logic.
- [ ] 20-line smoke on device: construct → init → getAddress → blindReceive
      → faucet → refresh → balance. Confirms network `utexo` endpoints
      (indexer / proxy defaults) match our signet faucet setup.

### 1. Delete Lightning (mechanical, ~−2.5k lines)

- [ ] screens: `rgb-open-channel`, `send-rgb-ln`, `rgb-lightning-address`,
      `pay-rgb-external`, `request-rgb-external`, `pay-rgb-address`;
      `receive-rgb-ln` (mixed → keep only what on-chain needs, likely delete).
- [ ] routes in `ProtectedRouteStack`, "Channel" home action, Receive/Send
      sheet rows ("over Lightning", "My Lightning address", "external
      invoice") for RGB networks.
- [ ] `rgb-wallet.ts:536-715` LN methods; `shared/types/rgb-adapter.ts` LN
      types; `mobile/src/modules/rgb-adapter.ts` LSP/signer/unlock code
      (129-260, 345-506); `rgb-lsp-errors.ts`; `getRgbUseLspStorageKey`.
- [ ] LN unit tests; LN rows in the test plan → archived section.

### 2. New adapter + wallet core

- [ ] `rgb-adapter.ts`: build `RgbLibRn` + `UTEXOWallet({engine})`; storage
      dir per network/account; mnemonic via reader fn (SecureStore), not a
      long-lived string.
- [ ] `IRgbWallet`/`IRgbAdapter`: shrink to the L1 surface; `send` →
      `onchainSend`; drop `shimVssMethods` proxy.
- [ ] `rgb-wallet.ts`: init path without VSS probe/gate; error mapping to
      `WalletBackendError` codes; keep `sync()` + expired-transfer auto-fail
      (same `failTransfers` shape); keep slot logic (`createUtxos`,
      blind→witness fallback).
- [ ] unit tests: rewrite the adapter mock; keep on-chain cases.

### 3. Backup / recovery ← depends on UTEXO answer + decision below

Common to every option: the ledger (`pendingMutations`, banner, critical
post-broadcast backup, pre-send probe) is transport-agnostic and stays; only
the `vssBackup()` call site changes.

- A. UTEXO ships VSS on RgbLibRn → re-point ledger at `backupToVss()` /
  `restoreFromVss()`, keep onboarding gate. Smallest diff.
- B. Our own cloud backup on `exportBackup()` bytes: encrypt-by-seed is
  already done by the SDK password (derive password from mnemonic), upload
  blob + monotonically increasing version to (b1) UTEXO VSS server via
  core's `buildVssConfigFromMnemonic` if the protocol is usable from JS,
  or (b2) our backend / user's iCloud-Drive. Restore = download →
  `restoreBackupFromFile` into an empty dir → consistency check on first
  sync. Needs single-writer rule (X4/#62) designed by us.
- C. No cloud backup for the soft launch: banner "No cloud backup — export a
  backup file" + manual export/import in Tools. Testnet-only acceptable;
  not for mainnet funds.

### 4. WalletConnect / WebRGB

- [ ] imports → `@utexo/rgb-sdk/webrgb`; webrgb 0.1.6 types
      (`burnDestination`, optional `getReceivedMint` — not offered in v1).
- [ ] WC account id from our own derivation; `resolveAccount()` no longer
      needs the node online → bootstrap gets simpler.
- [ ] `burn.operations` requirement — resolve (no-op store or method gate).
- [ ] webrgb-walletconnect 0.1.5 "resume" semantics: re-check our
      restart path (dApp re-enable now handled upstream).
- [ ] ledger-first `notePendingMutation` around `blindReceive` stays.

### 5. UI cleanup

- [ ] onboarding "Verifying RGB backup…" gate → per option A/B/C.
- [ ] `send-confirm` probe + "Sent — backup pending" → per option.
- [ ] `RgbBackupBanner`, `useRgbBackupStatus` → per option.
- [ ] UTXO manager unchanged; Tools: add export/import backup file (C, or
      as a power-user fallback in A/B).

### 6. Verification

- [ ] tsc, unit suites (mobile + ext).
- [ ] device matrix re-run on the new engine: C1–C8 core flows, X2 (wipe →
      restore), X9 (expired slots), X11/X13 (kill/wipe windows) for the
      chosen backup option, WC E2E both platforms, cross-platform restore.
      Videos to ~/Desktop/rgb-test-videos.
- [ ] dual review (codex + superpowers) before merge.

### 7. Ext (same effort, after mobile phase 2)

- [ ] `rgb-sdk-web` beta.9 → beta.13 (`RgbLibWeb` on rgb-lib-wasm 1.0.0-beta.4),
      `rgb-sdk-core` beta.3 → beta.10, add `@utexo/rgb-sdk` facade.
- [ ] ext adapter on the same shrunken `IRgbWallet`; drop ext LN UI
      (ReceiveLightning/SendLightning RGB branches) and LN adapter code.
- [ ] RgbLibWeb HAS the VSS extension → wire ledger to `backupToVss()` /
      `restoreFromVss()` there first: it is the cheapest place to learn the
      new VSS API and proves option A's shape before RN gets it.
- [ ] ext tsc + units + Playwright smoke; manual restore check in Chrome.

### 8. Mainnet (last, gated)

- [ ] cloud recovery live on RN (A or B) and re-tested.
- [ ] NETWORK_RGB endpoints (indexer/proxy/evm) confirmed with UTEXO.
- [ ] "one seed = one device" rule decided (X4/#62 equivalent on L1).
- [ ] only then expose NETWORK_RGB in the switcher.

## Open questions

- Upstream (#74): RLN future; VSS on L1; facade vs engine; release plan.
- Ours: see the questions asked in chat on 2026-11-18 (backup option, ext
  timing, mainnet in scope?).

## Risks

- No VSS on RN = no restore-by-seed. Biggest product risk; drives phase 3.
- `WALLET_STORAGE_IN_USE` directory lock + our lazy-init cache: make sure
  dispose/re-import paths release the engine (Clear & Import, account switch).
- iOS bindings download at install time (network in EAS sandbox).
- beta churn: two breaking releases in two weeks; pin exact versions.

## Progress log

- 2026-11-18 phase 0 (code): deps bumped (rgb-sdk-rn beta.41, rgb-sdk beta.10,
  core beta.10, webrgb 0.1.6, webrgb-walletconnect 0.1.5 now a direct dep),
  beta.39 patch removed, `rgb-adapter.ts` rewritten on `RgbLibRn` +
  `UTEXOWallet` (801 → ~250 lines), Android `buildArchs` arm64-v8a/x86_64.
  iOS bindings downloaded by the SDK postinstall. tsc + units green.
  Native build + device smoke: PENDING.
- 2026-11-18 phase 1: Lightning removed (−2756 lines): 7 screens, LSP
  constants/errors, action-sheet rows, Channel button, use-LSP toggle, LN
  methods/types, LN tests. mobile 584 units, ext 537 units, tsc both green.
- Phase 4 (partly): WC provider on `@utexo/rgb-sdk/webrgb`; account id =
  sha256(colored account xpub) exposed by the adapter as `getAccountId()`
  (engine identity id is per-install); provider gets a no-op burn journal and
  `getInfo().methods` is filtered to the v1 list. Device E2E: PENDING.
- Interim backup state needs no new UI: the adapter throws `VssUnavailable`,
  which the ledger already classifies as `unavailable` → banner "No cloud
  backup yet", critical paths don't throw.
- 2026-11-18 evening — DEVICE RESULTS (new engine, builds `lzw-l1-ios.tar.gz`
  137MB / `lzw-l1-android.apk` 305MB; were ~190MB / ~500MB with RLN):
  - iOS (wallet17) + Android (wallet16): import → RGB testnet opens, BTC
    balance + October tx history show (same on-chain keys as the RLN wallet;
    RGB assets from the RLN era are gone, as expected — no restore path).
  - iOS: blind invoice, issue asset (NIA, 100000 units) PASS.
  - iOS → Android 500 units PASS; Android → iOS 200 units PASS; balances
    reconcile (iOS 99700, Android 300). Videos in ~/Desktop/rgb-test-videos
    (`l1 ios — …`, `l1 android — …`).
  - beta.39 endpoints patch NOT needed: native parses the invoice endpoints.
  - ext: Playwright smoke `rgb-smoke.spec.ts` — RgbLibWeb opens + syncs.
- FOUND: UTEXO retired the RLN-era hosts — `esplora-api.utexo.com`,
  `rln-signet.utexo.com` (faucet), `vss-server.utexo.com` are NXDOMAIN on
  8.8.8.8 / 1.1.1.1 / 9.9.9.9. Consequences:
  - the beta.39 build on `rgb-two` is dead (no indexer, no VSS) → this
    migration is mandatory, not optional;
  - new `utexo` endpoints (engine defaults): esplora
    `dev.esplora-01.mint.utexo.com`, proxy `dev.rgb-proxy.utexo.com`; mainnet
    `electrs-01.utexo.com:50002`, `rgb-proxy.utexo.com`;
  - NO faucet → tests use a self-issued asset; USDT needs the Mint UI;
  - web engine's default VSS url is the dead host → ext runs with VSS OFF
    (`RGB_VSS_URL = null` in ext adapter) until UTEXO gives a new server.
    Ext therefore has NO recovery path at all right now (no file export UI).
- UX fixes from the run: banner no longer claims the seed alone restores the
  wallet; send-confirm shows a plain "export a new backup file" note instead
  of "backup service unreachable / send at your own risk"; single-option
  Send sheet removed.
- e2e trap: `idb ui text` drops characters on a 239-char invoice unless typed
  in ≤8-char chunks with ~1.2s gaps (and chunks need `--`, some start with
  `-`). Android `input text '<invoice>'` is exact.
- Two proxy bugs found on device and fixed (`shared/modules/rgb-facade-proxy.ts`
  - unit test on the real `UTEXOWallet`): facade getters need `this` = the
    wallet (#private engine), and its read-only extension properties must be
    returned untouched. Symptoms were WebRGB `getInfo` → INTERNAL_ERROR and
    "RGB backup export failed".
- Review (independent subagent) → fixed: backup key now bound to the network,
  awaited `move()`/`copy()` (async in expo-file-system 57), old state dropped
  only after the restored wallet opens; dead Node-SDK integration test removed.
- WalletConnect on Android (pre-fix build): pairing + session approve PASS
  with the new account id; `getInfo` failed on the proxy bug → re-test.

## Open items

- [x] iOS: backup file export + import on device — PASS (build
      `lzw-l1d-ios`): export 39KB file → wipe app → seed-only import shows NO
      tokens → Import RGB Backup File (Files picker) → relaunch → 99700 LZ and
      the 3 transfers are back. Video `l1 ios — wipe, seed only…`.
- [x] Send FROM the file-restored iOS wallet — PASS (300 units to Android,
      credited; Android now 600, iOS 99400).
- [x] Android: export/import run — PASS 2026-11-19 (export → pm clear → seed
      only shows no tokens → Tools import via DocumentsUI → 600 LZ back).
      AOSP emulator has no share targets ("No apps can perform this action");
      the file was taken from the app cache.
- [ ] X-matrix on the new engine: X9 (expired slots), kill/relaunch
      mid-send, wipe → import file → balances.
- [x] WalletConnect E2E on Android — PASS (build `lzw-l1d-android`): pair →
      approve → enable/getInfo/listAssets promptless (`protocol: RGB_L1`,
      methods = our v1 list only) → blindReceive consent sheet → invoice to
      the dApp → paid from iOS → credited. Old pre-migration sessions do not
      match the new account id (expected; re-pair).
- [~] WalletConnect on iOS + restart/resume — pair, approve, enable, getInfo,
  listAssets PASS; after kill + relaunch the session resumes (dApp lib
  re-enables by itself) and the consent sheet shows. The invoice itself
  could not be made: UTEXO dev RGB proxy was down (see below). Re-run.
- [x] ext: file export/import in Settings (23bc0bd8), Playwright round trip.
      A native (RN) backup file does NOT import into the web engine
      ("Invalid backup data"): files are per-platform.
- [ ] ask UTEXO: new VSS server URL (web engine default is dead), a faucet
      or Mint UI link for test USDT, whether `dev.*` hosts are the intended
      public signet.
- [ ] mainnet stays gated (phase 8).

## 2026-11-19 findings

- BLOCKER (ext): the web engine kills the renderer (SIGTRAP, no JS error) when
  it syncs a wallet whose state was loaded rather than freshly created — a
  reopen from IndexedDB or a `restoreBackup()`. Minimal repro, no app code:
  `createWallet → syncWallet → dispose`, repeated, same seed. About one reopen
  in ten on an empty wallet, nearly every reopen on a wallet with history
  (wallet17/wallet16). rgb-sdk-web beta.13 and beta.14 (same rgb-lib-wasm
  beta.4). Seen in Playwright's Chromium (Chrome for Testing 1208); not yet
  checked in a regular Chrome. Repro kept as `test.fixme` in
  `ext/src/tests/e2e/rgb-smoke.spec.ts`. The earlier ext smoke never hit it:
  it only ever used the document the wallet was imported in.
- UTEXO dev RGB proxy (`dev.rgb-proxy.utexo.com`, 46.101.112.9) refused
  connections on 2026-11-19 ~09:45 UTC+?; mainnet proxy answers. Every
  receive fails with `NoValidTransportEndpoint` (WC dApp sees INTERNAL_ERROR).
  Blocks: X9, kill-mid-send, WC invoice on iOS. WC path now reports the raw
  engine error through `handleError`.
- Questions for UTEXO (added): the reopen crash; is the dev proxy meant to be
  stable; are backup files meant to be portable between native and web.

## 2026-11-20 — testnet moved to public signet

UTEXO answer: SDK network `utexo` is their private dev chain; the Mint console
(`mint.utexo.com`, backend `sandbox.gateway.mint.utexo.com`) mints on public
signet, so the wallet must use SDK network `signet`.

- Done (`007467df`): engine network `signet` on mobile + ext, WC chain `rgb:signet`.
- SDK signet defaults are not usable as shipped:
  - proxy `staging.rgb-proxy.utexo.com` answers 404 → pinned `sandbox.rgb-proxy.utexo.com`
  - indexer is Electrum (`electrum.iriswallet.com:50033`): fine for native,
    unusable in the browser → ext uses `https://mempool.space/signet/api`
    (rate-limits: 429s seen in the smoke run; ask UTEXO for an Esplora)
- Engine now gets an Arbitrum RPC (`evmRpcUrls`), needed to validate BFA mints.
- Open: the Mint console hardcodes WalletConnect network `utexo`
  (`getInfo().network` check), so a signet wallet will be refused over WC;
  pasting an invoice still works. Ask UTEXO.
- Old test wallets (wallet16/17, LZ token) live on the dev chain and are empty
  on signet. Need signet sats + a first mint to test receive/send again.
- Mint deposits are real USDT0 (Arbitrum mainnet); unverified limit 100 USDT.

## 2026-12-01 — SDK bump to the 1 December betas

Versions: rgb-sdk beta.14, rgb-sdk-core beta.12, rgb-sdk-rn beta.44,
rgb-sdk-web beta.17 (rgb-lib-wasm beta.7), webrgb 0.2.0,
webrgb-walletconnect 0.2.0. No source change was needed for types or units.

- **iOS bindings vs Xcode 27.2**: the SDK's `setup-rgb-lib-bindings.mjs`
  fails with `emitting module interface files requires '-language-mode'`, and
  because its postinstall runs with `--optional` the failure is silent until
  `pod install`. Patched (`-language-mode 5`, patch-package) and rerun from
  our postinstall. Report upstream.
- **VSS on React Native** exists since beta.44, but `vss-server.utexo.com`
  still does not resolve. Mobile opens the engine with `vssUrl: null`; the
  wiring is the next step once UTEXO gives a server. VSS backups are
  per-engine (a native backup does not restore on web).
- **Mainnet + BFA** needs `allowRecklessSchemas: true` (rn beta.43, web
  beta.15); without it USDT operations reject with `UNSUPPORTED_CAPABILITY`.
  Not set: mainnet stays gated.
- **Web engine takes a Web Lock** per wallet: a second open of the same
  wallet (another tab, or the same page) rejects with
  `WALLET_STORAGE_IN_USE`.
- **Web engine crash is not fixed** — see the fixme in
  `ext/src/tests/e2e/rgb-smoke.spec.ts`. The earlier "pass" on signet was
  false: mempool.space throttled the sync (429), so the crashing path never
  ran. The test now requires all ten syncs to complete.
- **Signet Esplora** for ext moved from mempool.space to
  `blockstream.info/signet/api` (no throttling, CORS ok).
- SDK defaults changed: signet proxy is now `proxy.iriswallet.com/0.2`; the
  `utexo` network defaults (`rgb-proxy-utexo.utexo.com`,
  `esplora-api.utexo.com`) do not resolve.
- Verified: ext units 542, mobile units 589, tsc clean, ext smoke 2/2 (twice);
  iOS wallet17 opened its beta.41 state on beta.44, balance and UTXOs intact,
  blinded invoice created through the sandbox proxy.
- Not rerun: Android build, WalletConnect against webrgb 0.2.0 on a device,
  send/receive of an asset (no asset on signet yet).
- Tooling: after the Xcode 27.2 update `idb` can no longer tap or describe
  the simulator; Maestro works. `ios_*` helpers in `tasks/rgb-e2e/lib.sh`
  need porting.
- **Ext is unusable on an RGB network** (found after the bump commit): with
  the wallet imported, opening the popup again on `rgb_testnet` crashes the
  renderer 15 to 30 s in, 3 of 3 runs; the balance row never leaves the dash.
  The smoke test asserted only the ticker label, so it passed. It now waits
  for a numeric balance. Cause and fix: see the next entry.

### 2026-12-01, later — the ext crash was our bundling, not the engine

The "web engine crash" recorded above and earlier in this file (the BLOCKER
notes, "KNOWN UPSTREAM BUG") was misdiagnosed. A standalone page reproduced
it only when three things held together: the wasm loaded from a `data:` URL,
`syncWallet()` running, and a DevTools protocol client attached. Our webpack
rule inlined every `.wasm` (`asset/inline`), a 26 MB data URL in the popup
bundle. Crash dumps of the real popup show a PartitionAlloc out-of-memory
abort on a 52 MiB allocation (the URL as UTF-16) with ~15 GB committed.

- Fix: `.wasm` is emitted as a file (`asset/resource`). Popup bundle 55 → 11
  MB, background 27 → 9 MB.
- Verified: rgb-smoke 3/3 with no fixme (open + numeric balance, backup
  round trip, ten reopen/sync cycles); the other ext e2e 10 passed.
- Without DevTools attached the old build did not leak in a standalone page,
  so end users were probably not affected; not checked in Chrome stable.
- No upstream issue filed. Possibly a Chromium bug; not pursued.
- Public signet Esplora servers rate-limit a test run: Blockstream allows
  about 3600 requests an hour per IP, mempool.space less. A local indexer is
  being set up in `/Users/limp/z/signet-indexer`.

### 2026-12-01, evening — rgb-sdk-rn beta.45, cloud backup on mobile

UTEXO shipped beta.45 the same day: signet defaults now point at their own
Electrum (`ssl://stage.electrs-signet.mint.utexo.com:60602`) and the sandbox
proxy, and the default VSS server is a dev one that resolves
(`https://dev.vss-server.mint.utexo.com/vss`). rgb-sdk-web was not
re-released: its default VSS is still the dead `vss-server.utexo.com`.

- Mobile adapter uses the engine's VSS for real: `vssBackup` →
  `backupToVss()`, `vssBackupInfo` → `getVssBackupInfo()`, and
  `restoreFromVss` restores into an empty wallet (a wallet with local data is
  kept: `WALLET_INVALID_STATE`; no backup → `VssBackupNotFound`, which the
  shared wallet already handles).
- VSS is on for testnet only. The engine's default would use the dev server
  on mainnet too, and UTEXO says not to keep the only backup there, so
  mainnet passes `vssUrl: null` until a production server exists. Mainnet
  USDT stays gated on that.
- `RgbWallet.init` now retries a backup an earlier session left undone;
  before, a stale "No cloud backup yet" survived until the next mutation.
- Verified on iOS (wallet17, signet): creating an invoice uploaded the
  backup (ledger 12 pending → 0, no error). After uninstalling the app and
  importing the seed on a clean install, the UTXO Manager showed the two
  blinded allocations of invoices made before the wipe: state that exists
  only in the backup.
- Not verified: restore on Android, `VSS_VERSION_CONFLICT` handling (two
  installs of one wallet), restore of a wallet that holds assets (none on
  signet yet), ext with VSS (left off: no web release with a live default).
- Own signet indexer: compose stack ready in `/Users/limp/z/signet-indexer`
  (bitcoind + mempool/electrs), not synced: needs 50 to 65 GB, the machine
  has about 25. `https://mempool.sgn.space/signet/api` is a working public
  Esplora with CORS from another operator.
- Maestro on the seed screen: `hideKeyboard` fails and the on-screen keyboard
  covers Import; tap an empty area (200,480) to dismiss it, then tap Import.

### 2026-12-01, night — Mint console over WalletConnect

Checked `https://mint.utexo.com/console` (sandbox, signet) against iOS
wallet17 on beta.45.

- The console's WalletConnect network is `signet` now (it was `utexo` in the
  bundle read on 2026-11-20). Required methods: `getAddress`, `blindReceive`.
- Pairing works: paste the `wc:` link, approve, the console shows the wallet
  address. The console allows 120 s for the whole pairing.
- With only `blindReceive` exposed the console refused to create the invoice
  ("This wallet does not support generating witness invoices") and offered
  manual paste. `witnessReceive` and `getReceivedMint` are now in the
  WalletConnect surface; after reconnecting, "Generate invoice" prompts in
  the wallet (witness, any asset, any amount, 3 confirmations, 24 h) and the
  console fills in an `rgb:~/~/~/sb:wvout:…` invoice.
- Not done: the deposit itself (real USDT, the user's step), so
  `getReceivedMint` and BFA validation of an incoming mint are still
  unverified end to end.
- Maestro: the app's deep link scheme for tests is `layerzwallet://` (the
  `bitcoin://` scheme opens BlueWallet on this simulator); iOS asks to
  confirm the open.

## 2026-12-07: rebase onto master (expo 58, RN 0.88), rgb-sdk-web beta.18, ext cloud backup

- Branch rebased onto master `d11045c1`. The 55 commits made before the
  October merge of master are one commit now (they could not be replayed
  one by one without redoing that merge's conflict resolutions); the 31
  later commits are kept. The resulting tree equals a plain merge of the old
  branch with the new master. Old tip: local branch `rgb-l1-pre-rebase`.
- Lockfiles regenerated. `expo-document-picker` moved to the SDK 58 line.
  Four spots in RGB screens changed for the React hook lint rules that come
  with expo 58 (no behaviour change intended).
- Only new UTEXO release: `@utexo/rgb-sdk-web` 1.0.0-beta.18. Its default VSS
  is the live dev server now, each network has its own store, and there are
  static `inspectConsignment` / `validateConsignmentOffchain`.
- Ext: cloud backup on for testnet (same dev server as mobile), mainnet off.
- Found while turning it on, fixed in shared (affects mobile too): a wallet
  created fresh was flagged "initialized" before any backup existed. An
  empty wallet has no local data for the engine, so the next open asked the
  server, found nothing and reported the backup as lost. The flag is now set
  by the first successful backup, which init starts right after creation.
- A backup that appears between the failed restore and the probe (second
  device, or parallel e2e workers on one seed) is restored instead of
  failing the init.
- UTEXO's `rgb-lib-swift` GitHub repository answers 404 since about this
  date, and rgb-sdk-rn downloads its iOS bindings from a release there: a
  clean install can no longer build iOS. Stopgap:
  `mobile/scripts/ensure-rgb-lib-ios-bindings.js` keeps a per-machine copy in
  `~/Library/Caches/layerzwallet/rgb-lib-ios/`. CI and machines that never
  built the bindings stay broken until UTEXO publishes the release again.
- iOS simulator build on expo 58 / RN 0.88 with rgb-sdk-rn beta.45: builds,
  wallet17 opens on RGB testnet with its balance and history. Android not
  rebuilt.

## 2026-12-10: UTEXO wallet UX guide v2.0, first pass

UTEXO sent a UX guide for wallets. Three bugs found while comparing it with
our screens, and its first three recommendations, are in:

- Receive is one step: the screen opens on a ready request (any asset, any
  amount) with its QR. Asset and amount are an optional "Set amount" block,
  amount typed in normal units. No blind/witness badge, no protocol text.
- A request without an amount can be paid: mobile goes to the amount screen,
  ext shows an amount field (and an asset select when the request names no
  asset and the wallet holds several). An expired request is refused upfront.
- The confirm screen shows the fee as an estimate ("≈"). The engine builds,
  signs and broadcasts in one call, so there is no exact fee to ask for:
  `RgbWallet.estimateSendCost` = fee rate x typical size (300 vB for an
  asset transfer, 155 vB for BTC) + 1000 sats for a witness request. Sizes
  not yet checked against a real transaction.
- Mainnet RGB was hidden only by the "testnet" flag, so with test networks
  on it showed up labelled Testnet and without cloud backup. Now gated by
  `RGB_MAINNET_ENABLED` in `shared/types/networks.ts`.
- `rgb_testnet` explorer is `mempool.space/signet`.

Not done from the guide: copy pass (no protocol terms), the seven history
statuses, asset-ID allowlist, background refresh with a notification.

Idea to do next: put RGB USDT into the existing USDT tile (`NETWORK_USDT`),
next to Liquid, Rootstock and Spark. Needs the mainnet asset ID from UTEXO
and stays behind `RGB_MAINNET_ENABLED`.

Checked on the iOS simulator (wallet17, expo 58 build): Receive opens on a
ready request; that request, pasted into Send, goes to the amount screen
(test asset UXT issued for this) and the confirm screen shows
"≈ 0.000003 tBTC". The send itself was not confirmed. Typing a request with
Maestro `inputText` corrupts it ("Could not decode"): paste it instead.

## 2026-12-11: UniSat interop night, RGB in the USDT layer

UniSat shipped RGB on signet with its own open-source stack (not rgb-lib).
Details in three files: `tasks/rgb-unisat-comparison.md` (how they built it,
ideas to borrow), `tasks/rgb-unisat-interop-results.md` (live transfers
against their library, six bugs found on our side and fixed),
`tasks/rgb-unisat-checklist.md` (manual pass with their real wallet).

- USDT layer: RGB wired in behind `shared/models/rgb-usdt.ts`, an allowlist
  of asset ids. It is empty: no id is published. Checked on iOS and in the
  extension with a test asset put there temporarily.
- UniSat peer script lives outside the repo in `~/z/_unisat/peer/` (their
  repo is cloned next to it). It keeps real signet assets in `state/`.
- Paste requests into the simulator through the Mac clipboard (`pbcopy`); the
  simulator shares it. `simctl pbcopy` does not stick, and Maestro
  `inputText` corrupts long requests.

## 2026-12-11 (day): one confirmation before spending, send states, UTEXO dev update #001

Two decisions from the UniSat night, done:

- **Incoming assets need one confirmation before they can be spent.** Both
  SDKs default a receive to zero confirmations (`rgb-sdk-rn` backend.ts,
  `rgb-sdk-web` the same), so an asset was spendable the moment the transfer
  was accepted. `RgbWallet.requestReceive` now asks for
  `RECEIVE_MIN_CONFIRMATIONS = 1`. Until then the amount is in the new
  `CachedTokenInfo.pendingBalance` (the engine's `future - settled`), the
  token row shows "+N pending", and the Receive screen shows "Incoming" and
  turns to "Received" on the confirmation (`shared/modules/rgb-incoming.ts`).
  Requests made through WalletConnect keep what the dApp asked for.
- **The screen after a send follows the transfer** like UniSat's "Awaiting
  acceptance": "Waiting for the receiver" until the transaction is broadcast,
  then "Sent" (`RgbWallet.getSendState`, `shared/hooks/useRgbSendState.ts`).
  History rows say "Waiting for the receiver" / "Waiting for confirmation"
  (`CommonTransaction.statusNote`). No cancel button yet (UniSat has one).

UTEXO Dev Update #001 (rgb-lib 0.3.0-beta.8, reusable invoices with a quota,
opt-in address reuse fixed at wallet creation):

- Nothing to update on mobile: the newest `@utexo/rgb-sdk-rn` is still
  beta.45 (1 Dec), built on `0.3.0-beta.7-upstream-dev-bfa.8`.
- Extension: `@utexo/rgb-lib-wasm` 1.0.0-beta.8 came out on 11 Dec and
  `rgb-sdk-web` beta.18 accepts it by its version range, but the wallet does
  not start with it: "Invalid bitcoin network: signet", all six e2e tests
  fail. Stay on beta.7 (the lock file pins it) until a matching
  `rgb-sdk-web` is out. Do not run `npm update` on it.
- Why we care: a reusable invoice is the proper fix for "every visit to
  Receive reserves an output" (we now hand out the open request again), and
  it makes a standing deposit address possible. Address reuse is chosen when
  the wallet is created and cannot be changed, so it has to be decided before
  the first mainnet wallet exists.

Extension e2e uses Blockstream's public signet Esplora, which answers 429
after a few full runs in an hour. Failing tests with "Too Many Requests" in
the page are that, not a regression: wait and run again.
