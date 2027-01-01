# RGB (USDT on Bitcoin)

RGB assets on Bitcoin L1 through UTEXO's SDKs (rgb-lib). The asset that matters is USDT on Bitcoin; any other RGB asset works the same way.

## What ships, what is off

- Two networks in `shared/types/networks.ts`: `rgb` (mainnet) and `rgb_testnet`. RGB testnet is the public Bitcoin **signet**, the chain UTEXO's Mint sandbox mints to.
- Mainnet (`rgb`, shown as "RGB") is a network like any other. Everyone has it in the network list, its USDT is the "via Bitcoin" USDT of the USDT layer, and a seed import checks the backup of its wallet. Its servers are in `shared/modules/rgb-engine.ts` (`RGB_MAINNET_VSS_URL`, `RGB_MAINNET_PROXY`, `RGB_MAINNET_ESPLORA`).
- RGB testnet is a test network: it shows only with "Show testnets" on.
- The RGB-only parts outside an RGB network work on mainnet: the step at seed import, the backup entries in Tools and Settings (these act on the test network while it is the selected one). The test wallet is never made for a user with test networks hidden: opening an RGB wallet creates it and uploads its backup to a UTEXO server (`lazyInitWallet` refuses, see "WalletConnect"). The Issue and UTXOs buttons of the mobile RGB home show on both RGB networks once "Show RGB Tools" is on (Tools, off by default). The WalletConnect client is for the test network only.
- Mobile (iOS, Android), the browser extension and the desktop app have RGB. The desktop app has the core of it: balance, assets, receive, send, the backup notice (see "Known limits" for what it lacks).
- Lightning over RGB is not part of this.

## Where the code is

| What                               | Where                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wallet logic (all of it)           | `shared/class/wallets/rgb-wallet.ts`                                                                                                                               |
| Platform boundary                  | `shared/types/rgb-adapter.ts` (`IRgbAdapter`, `IRgbWallet`), set as `globalThis.rgbAdapter`                                                                        |
| Mobile engine                      | `mobile/src/modules/rgb-adapter.ts` (`@utexo/rgb-sdk-rn`, native rgb-lib)                                                                                          |
| Extension engine                   | `ext/src/modules/rgb-adapter.ts` (`@utexo/rgb-sdk-web`, WASM rgb-lib)                                                                                              |
| Desktop engine                     | `desktop/src/mainview/modules/rgb-adapter.ts` (the same web engine, in the app's webview)                                                                          |
| Pinned USDT, asset labels          | `shared/models/rgb-usdt.ts`                                                                                                                                        |
| Logic behind the screens           | `shared/modules/rgb-screens.ts` (which asset a request is paid with, receive request parameters, incoming transfers)                                               |
| Testnet servers, SDK wrapper       | `shared/modules/rgb-engine.ts`                                                                                                                                     |
| Phrase and backup-file password    | `shared/modules/rgb-keys.ts` (the extension's own phrase, BIP-85)                                                                                                  |
| Backup state for the UI            | `shared/hooks/useRgbBackupStatus.ts`, `RgbBackupBanner.tsx` in each app                                                                                            |
| Screens, mobile                    | `mobile/app/receive-rgb-token.tsx`, `send/send-address.tsx`, `send/send-confirm.tsx`, `utxo-manager.tsx`, `issue-asset.tsx`, `onboarding/verifying-rgb-backup.tsx` |
| Screens, extension                 | `ext/src/pages/Popup/SendRgb.tsx`, `ReceiveRgbToken.tsx`, `OnboardingVerifyingRgbBackup.tsx`                                                                       |
| Screens, desktop                   | `desktop/src/mainview/pages/SendRgb.tsx`, `ReceiveRgb.tsx`, `components/rgb/RgbBackupBanner.tsx`                                                                   |
| WalletConnect (mobile only)        | `mobile/src/features/walletconnect/`                                                                                                                               |

## Engine and SDK versions

- `@utexo/rgb-sdk` is the facade (`UTEXOWallet`); `@utexo/rgb-sdk-rn` and `@utexo/rgb-sdk-web` are the engines behind it; `@utexo/rgb-sdk-core` holds the shared types. All are pinned to exact versions. `rgb-lib-wasm` comes in through the lockfile: do not bump it on its own, it has to match the web SDK.
- Both engines must run the same rgb-lib release, or a transfer made by one is not understood by the other.
- iOS: the SDK ships no binaries. Its setup script downloads a rgb-lib-swift release and builds the bindings at install time. `mobile/scripts/ensure-rgb-lib-ios-bindings.js` runs that script again after `patch-package` (our patch makes it compile the bindings in Swift 5 mode) and keeps a copy of the built bindings in `~/Library/Caches/layerzwallet/rgb-lib-ios/`, used when the download fails.
- Android: rgb-lib comes from Maven Central and exists for `arm64-v8a` and `x86_64` only, so `mobile/app.json` builds those two (`buildArchs`). 32-bit Android devices are not supported by the app any more.
- A bump of the mobile SDK usually changes the native bridge: the app needs a native rebuild, an over-the-air update is not enough.
- Extension: the engine runs in the side panel's page (`popup.html`) only. It keeps its state in two IndexedDB databases, `rgb_lib_wallet` and `@utexo/rgb-sdk-web`. The background script has no engine.
- Desktop: the same web engine and the same two databases, in the app's webview. The app's pages come over `views://`, where a fetch answers without an HTTP status and the engine's own loader takes that for a failed download, so the adapter fetches the wasm itself and hands the bytes over (`loadWasm`). The testnet servers allow that origin (CORS). On macOS the state survives a restart; the webview does not grant `navigator.storage.persist()`. Linux and Windows have RGB too but were not tried: the wallet lives in the webview's IndexedDB, and whether that survives a restart there is not known (the cloud copy covers a loss up to the last upload).
- Mobile keeps the engine's files under `Documents/rgb/l1/<network>/<seed fingerprint>`.

## The queue

`RgbWallet` runs everything that changes the engine's state, or uploads it, through one queue (`exclusive`, `change`, `retryBackup`, `refreshIfIdle`). A step is a change together with the upload that carries it, and nothing runs between the two. So an upload holds exactly the changes made before it. Refused as a conflict, it does not prove that the cloud copy knows nothing of that step: the web engine also uploads on its own after every change, ahead of the wallet, and when the answer to that upload is lost the wallet's one is refused over a copy that holds the step.

Never await a queued method from inside a step: it would wait for itself.

A refresh is a change too when it moved a transfer (an incoming one accepted, a sent one acknowledged or confirmed) or freed an expired one: `refreshInStep()` counts it and it is uploaded in the same step. Without that, the cloud copy of a wallet that only receives would still hold an unpaid request.

## Cloud backup and the stop

An RGB wallet cannot be recovered from the seed alone: the seed gives the keys, and the engine's state says which outputs hold which assets. Lose the state and the assets are lost. So every change is uploaded to UTEXO's backup server (VSS), under an identity derived from the seed.

**Opening a wallet (`RgbWallet.init`).** The cloud copy is tried first. "There is no backup" from the server is not trusted on its own: a second call confirms it. The outcomes are: restored; server unreachable (`RgbBackupServerUnreachableError`, the wallet does not open and no empty wallet is made); backup gone on an install that had one (`RgbBackupLostError`, same); no backup and no earlier use here (a new wallet is created and uploaded). `STORAGE_KEY_RGB_INITIALIZED_<network>` is what makes "no backup" a red flag later. A wallet that did not open is not shown as an empty one: `useRgbBackupStatus` reports `openError`, and the banner on the RGB home says why (`rgbOpenErrorText`) and tries again on a tap.

**The backup ledger.** `STORAGE_KEY_RGB_BACKUP_STATE_<network>_<account>` keeps how many changes wait for an upload, when the last upload succeeded and how the last one failed. It survives a restart, so a failed upload cannot be hidden by killing the app. `useRgbBackupStatus` reads it and `RgbBackupBanner` shows it on the RGB home with a retry. A change is counted in storage before the engine is asked for it, so that a wallet killed in between opens with the warning, and the notice shows it from then on. A look that finds nothing to change is not counted at all (`already`): the open request handed out again, the USDT contract the engine knows. One exception to "shown from then on": the wallet's own top-up of outputs after every start, which only the engine can say is needed and which it mostly answers with "nothing to do", is shown only once the engine has answered (`shownWhenMade`). Nothing the user started is held back that way: if the engine never answers after a payment went out, the count is all that says the cloud copy is behind.

**Uploads that must not be lost.** After a send the upload is retried with backoff while the queue is held. If it still fails, the error carries the txid (`sentButNotBackedUp`): the screens say that the backup failed, never offer to send again, and word the rest by the state of the transfer (`rgbSentNotBackedUpText`: an asset transfer that still waits for the receiver is not called sent). An issued asset or a receive request whose upload failed is still returned: the ledger and the banner have the failure, and the Receive screens show the banner. Restoring a backup that predates a send loses that send's change, with the assets on it.

**A bitcoin payment whose broadcast got no answer** may be on the network while the engine knows nothing of it. `payOnce()` looks for it among the transactions, at once and again before the same payment is tried a second time, until it is found or made. The engines' rows carry no outputs, so a payment is known by its amount: a transaction new to the wallet that takes at least that much out. One that two failed payments could have made is taken for neither at once. The memory is the session's: after a restart a failed payment is not looked for.

**The stop.** Two installs on one seed cannot be merged: each would spend outputs whose assets only the other one knows. When the cloud copy is not the one this install last uploaded or restored, the wallet stops (`RgbUsedElsewhereError`, `isUsedElsewhere()`): every change is refused until the user takes the cloud copy (`restoreFromCloud()`). The aim is not to make two installs work side by side. It is to notice the situation early and stop before assets are lost. An asset transfer whose upload is refused this way keeps its txid and is called not finished: this install does not put it on the network, but the cloud copy may hold it, and then it can go out after a restore. A bitcoin payment has already left by then: the screen says it was sent and that RGB is paused here.

**Backup file.** Tools (mobile) and Settings (extension) export and import an encrypted backup file. Its password is derived from the seed and the network (`shared/modules/rgb-keys.ts`), so seed plus file is all that is needed. Importing a file while a cloud copy exists ends in the stop, by design. A file that is refused changes nothing. On mobile the old state is set aside (`<fingerprint>.pre-import`) while the file is restored; if the app dies in between, the next open puts it back (`finishInterruptedImport`). A finished import renames the old state (`.import-done`) before deleting it, so a delete that was cut short is never taken for a state to put back. In the extension the engine restores into a scratch place first, so nothing is put back there: a second restore would make the engine forget which cloud copy the wallet is on.

The two engines store their cloud copies apart and cannot read each other's backups or backup files.

**Engines and their data.** Mobile keeps one open engine per wallet (`walletByKey`); closing an engine takes it out of that cache, so a closed one is never handed out again. The extension gives each network a `dataDir` of its own: the web engine stores a wallet under `<dataDir>/<fingerprint of the keys>`, and the keys are the same on every network. Only the RGB engine's wasm is emitted as a file by the extension's webpack config (inlined, it ran the popup out of memory); every other wasm stays inlined, because Breez loads its own in the background script, where a file name is not a valid URL.

## The extension and the desktop app run on their own keys

Because the engines cannot see each other, a phone and an extension on one seed would not be stopped by anything. The extension therefore never gives the wallet phrase to its engine. It uses a BIP-85 child phrase:

- 12 English words at `m/83696968'/39'/0'/12'/827166'` (index 827166 is "RGB" in ASCII).
- `rgbExtensionPhrase()` is applied in one place per app, `ext/src/modules/rgb-adapter.ts` and `desktop/src/mainview/modules/rgb-adapter.ts`. Keys, cloud identity, local data and the backup-file password all follow from it.
- To derive it outside the app, use any BIP-85 tool: BIP-39 application, English, 12 words, index 827166. `shared/tests/unit-vi/bip85.test.ts` has the vectors.

The RGB wallet of the extension is a different wallet from the one in the mobile app: other addresses, other balances. The RGB home of the extension and of the desktop app says so (`RGB_SEPARATE_WALLETS_NOTE`); the mobile one does not. Assets move between them by a normal send.

The desktop app runs the same engine on the same child phrase, so the extension and the desktop app are one RGB wallet with one cloud copy. They are two installs of it: the stop keeps it to one of them at a time. Seen on 2026-12-29: the desktop app opened the extension's wallet from the cloud copy, and the extension then showed "RGB is paused in this browser".

## USDT and look-alikes

- `RGB_USDT_ASSETS` in `shared/models/rgb-usdt.ts` pins the asset id and the contract file per network. Only a pinned id is shown as USDT (`USDT`, `Tether USD`; the asset calls itself `USDTBitcoin`).
- A new wallet imports the contract file, so USDT is listed at balance zero and a request for USDT can be made before anything was received. The engine derives the asset id from the contract, so a wrong file cannot take the id.
- USDT on Bitcoin is a bridged asset: validating a transfer checks the deposit behind each mint on Arbitrum, so the engine needs an Arbitrum RPC (`RGB_EVM_RPC_URLS`).
- Anyone can issue an asset named USDT. `rgbAssetLabels()` marks any other asset that uses the ticker or name, or letters outside ASCII, as `unverified`, in the wallet's own asset list, so every screen shows the mark. On RGB networks the Tether icon follows the asset id, never the ticker (`mobile/src/modules/token-icon.ts`).

## Sending and receiving

- `planRgbSend()` decides which asset a payment request is paid with, the same way on both apps: only balances above zero count, an amount above the balance is refused, an expired request is refused, a request for another asset than the one the user chose is refused rather than switched. `isRgbRequest()` tells a request (`rgb:…`) from a bitcoin address. An asset cannot be sent to a bitcoin address.
- The RGB wallet also holds plain bitcoin (it pays the fees and backs the outputs that carry assets). `RgbWallet.pay()` sends it, to any kind of bitcoin address of the wallet's own chain (`isAddressValid(input, network)`); `estimateSendCost()` prices both kinds of send.
- An asset sits on a bitcoin output kept for it. `prepareWallet()` makes five of them, 1000 sats each, as soon as the wallet has bitcoin and has fewer than two free ones (on mainnet only while the fee rate is at most 3 sat/vB). That bitcoin is not in the balance the screens show: the balance is what can be spent as bitcoin (`getOffchainBalance()`). So 300 000 sats sent to a new wallet read as 294 673 a moment later. The mobile UTXO screen lists the outputs; the extension has no such screen.
- `maxBtcSendSats()` is the most one bitcoin send can carry: the balance less the fee of a transaction that spends every plain output. "Max" on mobile and the amount check on both apps go by it, so an amount that leaves nothing for the fee is refused before the confirm, not by the engine after it. The engine's coin selection charges 54 vB for the transaction with one output and 58 per taproot input, each rounded up on its own (seen on a device: 170 sats for two inputs into one output); "max" leaves one vB more per input, because a sat too few makes the engine refuse the send and a sat too many goes to the fee.
- `btcSendFeeSats(amount)` is the fee the confirm screens show for a bitcoin send: largest plain outputs first until the amount is covered, and what cannot come back as change goes to the fee. An estimate, because the engine picks the inputs. The engine's "not enough bitcoin" (the React Native bridge gives it as `INSUFFICIENT_FUNDS` with numbers for a message) is put into words in `pay()` and `transferToken()`.
- `transferToken()` refuses a request that names another asset than the one being sent; the screens refuse it earlier (`planRgbSend`).
- `buildRgbReceiveParams()` turns the Receive form into a request. An amount needs an asset to take the precision from.
- `requestReceive()` makes a blind request only while an output for assets is empty (no asset on it, no other request waiting for it). The engine would otherwise place the request on an output that holds an asset, and that asset reads "0, +N pending" and cannot be sent until the request is paid or runs out. With every such output taken the request is a witness one, which waits on no output; so is the request of a wallet that has no bitcoin yet. The request for any asset and any amount that the wallet made for its own Receive screen is handed out again while it is open, blind or witness. It is found by its text, which the wallet keeps in storage (`STORAGE_KEY_RGB_OWN_REQUEST`), not by its shape and not by its recipient alone (two installs that parted from one state give their next witness request the same recipient): the engine's list also holds the requests a website asked for over WalletConnect, and the Mint console asks for exactly this shape. Those are never shown on Receive. An install that took the state from the cloud copy makes a request of its own. Because of the reuse Receive can show a request before the list of assets has come from a sync: the form's amount is read against the wallet's own list (`rgbReceiveParamsFromForm`).
- The bitcoin address of Receive (`getOffchainReceiveAddress()`) is kept in `STORAGE_KEY_RGB_RECEIVE_ADDRESS_<network>_<account>` with the engine's wallet id and the count of incoming transactions it was given at, and shown again, also in the next session, while both are the same. The engine scans every address it has given out on each sync and never drops one, so a new address for every session that shows Receive slows the wallet for good. The count is read without a sync: a payment the wallet has not seen yet keeps its address until it is seen. Whatever puts another state under the engine forgets the kept address: the cloud copy taken at an open or on request, an imported backup file. A new install still takes one new address, and every witness request takes one more.
- Incoming transfers are accepted when the wallet refreshes, and it refreshes only while an RGB screen is open. There is no background job.

## WalletConnect (mobile)

A link into the mobile app can open any screen with any parameters. `lazyInitWallet`, where every wallet is made, does not make the RGB test wallet while test networks are hidden (it reads the setting from storage; a wallet that is already open stays in use). `networkFromLink()` keeps the RGB test network, for a user with test networks hidden, out of the screens that show or select the network a link names (Receive, RGB Receive, Send, LNURL withdraw). The RGB and WalletConnect screens and the whole send flow (`send/*`, every network's) are in the list of screens that lock again with the app (`MAIN_APP_SCREENS`).

`mobile/src/features/walletconnect/` lets a dApp (UTEXO's Mint console) talk to the wallet over WalletConnect with the WebRGB methods. It serves RGB testnet only: read calls and receive requests. Connecting a dApp asks the user first, and so does every call that creates a receive request. A receive request is handed to the dApp only when its upload went through (`runChange(…, 'required')`): the dApp pays it at once and shows nothing of the wallet's backup notice, so with the backup server down the call fails and is made again later. It needs `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` at build time and does not start while test networks are hidden. Hidden while it runs, it answers no request and accepts no new connection until they are shown again.

## Clearing a wallet

- Mobile: `wipeAllRgbData()` removes the engine's files. It runs on "Clear All Data" and on "Clear & Import".
- Both: `clearWalletCache()` forgets the seed held in memory and closes an RGB wallet that is still opening, so a poll that was under way cannot make the cleared wallet again.
- Extension: "Clear storage" drops the cached wallets of the popup and the background, `chrome.storage.local`, `localStorage` and the engine's IndexedDB data (`wipeAllRgbData()` in `ext/src/modules/rgb-adapter.ts`), then reloads the page. It closes the other open pages of the wallet first (`ext/src/modules/wallet-pages.ts`).
- Desktop: "Clear storage" (`resetAppState()`) drops the cached wallets, the app's storage and the engine's IndexedDB data. If RGB was opened in that session it then reloads the page (otherwise it goes to onboarding in place, as before RGB). WebKit does not delete a database the page still holds open, so the reloaded page deletes once more before any wallet opens (`finishWipe` in the desktop adapter). The reload is of the address without its hash: with one, `views://` answers nothing.

The cloud copy is not deleted by any of them.

## Tests

- Unit: `shared/tests/unit-vi/rgb-*.test.ts`, `bip85.test.ts`, `lazy-init-rgb-pinning.test.ts`; `ext/src/tests/unit-vi/rgb-adapter.test.ts`; `mobile/src/tests/unit-vi/rgb-adapter.test.ts`, `token-icon.test.ts`, `wc-*.test.ts`.
- Extension e2e: `ext/src/tests/e2e/rgb-*.spec.ts`. They talk to UTEXO's servers (every import checks the mainnet backup on the production one, the rest runs on the test network) and leave an empty backup there for each seed. The seeds in `rgb-e2e-seeds.ts` are made anew for every run: a seed kept across runs grows by an address with every new install's Receive and with every witness request, the engine scans all of them on each sync, and after some hundreds the wallet no longer opens in time.

## Known limits

- Extension: closing the side panel stops the engine mid-operation. The queue and the ledger make this safe for funds, and the user may have to retry.
- Extension: the engine holds its storage for one page. Chrome keeps a side panel per browser window, and the one that opens closes the other, and any tab with the wallet (`ext/src/modules/wallet-pages.ts`). A second page opened after the panel shows the wallet as not open, with the reason from `rgbOpenErrorText()`, and opens it by itself once the first page is closed.
- No history of RGB transfers in the extension. On mobile the USDT layer lists the RGB transfers of mainnet (`useTransactions`).
- A wallet that holds nothing yet (no asset, transfer, request or bitcoin) takes the cloud copy at every open, so it opens only while the backup server answers. Once it holds anything it opens from the local state. The notice says why and retries.
- One RGB wallet for every pocket (account number): the engines have no account to pass, so `lazyInitWallet` pins RGB to account 0, as it does for Liquid. Switching the pocket shows the same RGB wallet.
- With the indexer or the whole network out of reach, a wallet that holds something still opens and shows its last known balances and open requests. Nothing marks them as unchecked (the other networks of the app behave the same). Seen on Android with the network off and in the extension with the indexer blocked; a send in that state was not tried.
- A send or a receive is not held back by a failing backup (only a stop refuses them). An asset transfer whose upload failed still goes to the network when the receiver answers, and until an upload succeeds the cloud copy does not know the change it left: the screens say so and offer the retry. WalletConnect is the exception, see above.
- Backup file, both apps: after a file restore the engine knows no cloud copy, so while one exists the next upload is refused and the wallet stops, also with a file made from that very copy, and the stop offers only the cloud copy. Opening a new wallet uploads an empty state, so on a new install there always is one.
- A WalletConnect call that refreshes inside the engine (`getTransferStatus`, `getReceivedMint`) can move a transfer after the wallet's own refresh; that move is uploaded with the next change, not at once.
- The Receive screen reports what arrived since it was opened (amount and asset). It does not check that the payment was for the request on screen.
- The history lists a receive only once a payment for it is on the network. A request nobody has paid (waiting or expired) is a transfer for the engine, but it is not a history row.
- The result screen of an asset send follows the transfer until it is on the network ("Sent"). It does not turn to "confirmed" while it stays open: nothing refreshes the wallet there after the broadcast. The home and the history show the confirmation.
- The request without an asset that this install made for its own Receive screen is shown again while it is open and has more than six hours left, instead of a new one each time.
- Amounts go through the SDK as JS numbers. A send above 2^53 base units is refused.
- The Tether icon is loaded from tether.to.
- Nothing shows the extension's child phrase to the user.
- Desktop lacks: the backup file (export and import), the RGB step at seed import (the wallet takes the cloud copy at its first open instead, without the notice), the USDT layer, a history screen, a QR scanner on Send, the buttons on an asset row. Its Send asks for no password before the confirm, like the other desktop sends.

## Still open

1. The production VSS server (`RGB_MAINNET_VSS_URL`, named by UTEXO on 2026-12-30) has run only under the extension e2e suite. Still to run against it: the import step and the stop on a phone and on desktop, and the Maestro restore flows.
2. Mainnet endpoints. The proxy (`rpcs://rgb-proxy.utexo.com/json-rpc`) and the indexer (`https://esplora-01.mint.utexo.com`) are UTEXO's and pinned in `rgb-engine.ts`, for the native engine too (its own default is an Electrum server of a third party). Open: a bitcoin indexer of our own, and an Arbitrum RPC that is not the public one (`RGB_EVM_RPC_URLS`).
3. A way to see the extension's child phrase, so its wallet can be recovered without the extension.
4. The extension's engine out of the side panel, so an operation survives the panel closing.
5. Accept incoming transfers without an RGB screen open, and tell the user about them.
6. UTEXO's Wallet UX Guide asks for USDT as a plain asset without the word "RGB" and without a network of its own in the default flows, for its seven transfer states by name, and for a "USDT · Bitcoin" tag with a "send only USDT" warning on Receive. None of this is done.
7. Fees: a send pays the rate the user picks from the indexer's estimates (`feeRates()`, `useRgbFeeRate`: slow, medium, fast for 144, 18 and 1 blocks; medium unless changed; the extension also takes a typed rate), but the size is a typical one, to be checked against real transactions. What the wallet does on its own (outputs for assets) and a send while no estimate has come still pay the fixed `RgbWallet.feeRateFor` (1 sat/vB on testnet, 5 on mainnet). There is no way to raise the fee of a transaction that is already out. Amounts as `bigint` once the SDK takes them.
8. One full pass with real USDT: mint, receive, send back.
9. Decide whether an empty wallet that this install has opened before may open without the backup server (see "Known limits"): on mainnet a user's first receive would otherwise depend on that server.
10. Decide whether a send may reach the network while its backup is failing (see "Known limits"). Holding it back means no refresh until an upload succeeds, so the wallet also stops seeing incoming transfers for that time.
11. Recovery from a backup file while there is a cloud copy (see "Known limits"): needs a way to make the imported state the cloud copy. The mobile SDK has one (`backupToVss({ replaceVersion })`), the web SDK does not. It also has to work while the wallet does not open: the import goes through the open wallet, so with the cloud copy lost on the server the file cannot be used.
12. Say on the RGB home how much bitcoin sits in asset outputs. The balance is the spendable rest, so a wallet funded with 0.003 shows 0.00294673 after its five outputs are made, and the history (a row with only the fee) does not add up to it.
13. More outputs for blind requests, or not. A blind request waits on an output of the wallet; one made with an asset or an amount is a new one each time and holds its output for 24 hours. `prepareWallet()` asks the engine with `upTo`, which counts every output that has a slot left, so after the first five are in use (an asset on them, or a request waiting) no more are made, and from then on the wallet gives out witness requests (see "Sending and receiving"). Making new outputs by number would bring blind requests back at 1000 sats each plus a fee, taken from the balance without a word; it was tried and taken out for that (2026-12-26). Decide which it is. Also open: the same open request handed out again for the same asset and amount (a visit of Receive for USDT makes a new request every time), and a request for a blind one that comes over WalletConnect, which goes to the engine as it is. And: "open" is what the engine knew at its last refresh. A request paid while no RGB screen was open is shown again until the next refresh has run (Receive opened as the first RGB screen can be ahead of it); a second sender given that request is refused. Refreshing inside the step before the request is shown again closes it, at the price of a network call before the code appears, also when offline.
14. The fee line of a bitcoin send counts one input. When the engine spends two, more goes than the screen said (213 sats where it said about 155, extension, 2026-12-26).
