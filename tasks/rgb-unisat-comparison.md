# RGB: UniSat wallet vs Layerz

Written 2026-12-10 from reading source; nothing was run. UniSat paths are relative to `/Users/limp/z/_unisat/wallet`, ours to `/Users/limp/z/layerzwallet`. A "request" is an RGB invoice. The "proxy" is the relay server that carries the transfer proof (the "consignment") to the recipient. An "ACK" is the recipient's answer that the proof is valid.

## 1. Summary

- UniSat wrote its own RGB engine in TypeScript (`packages/rgb-service/README.md`). We wrap UTEXO's rgb-lib engine (`shared/class/wallets/rgb-wallet.ts`).
- Both run on public signet and speak proxy protocol 1.0. UniSat pins server 0.4.0 (`packages/wallet-shared/src/constants/common.ts:376-386`). Our engine binary contains the same protocol 1.0 method names, but I could not confirm the version of our proxy server (`sandbox.rgb-proxy.utexo.com`).
- UniSat depends on its own server for the list of coloured coins, for history and for cloud backup (`packages/wallet-api/src/services/rgb.ts`). Our engine keeps state on the device and needs only an indexer, the proxy and UTEXO's backup server.
- UniSat shows far more: a pending/locked/available balance split, about seventeen transfer statuses, a list of issued requests with cancel, and a manual Accept/Reject step. We show one balance and three statuses.
- UniSat handles two asset types only: NIA (plain fungible token) and BFA (the bridged type USDT uses) (`packages/rgb-service/src/protocol/invoice.ts:96-107`). We list NIA, CFA, IFA and UDA, but our list code does not read a BFA bucket (`rgb-wallet.ts:674`), so USDT display on our side is unverified.
- UniSat guards against two devices writing the same wallet with a server "write lease". We have no such guard.
- No USDT asset id is hardcoded in UniSat; it arrives from their server at runtime.
- A node script on their engine is feasible (section 7).

## 2. Side by side

| Topic                          | UniSat                                                                                                                                                                                                                           | Layerz                                                                                                                        | Who is better off                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| RGB engine                     | Own TypeScript code, checked against rgb-lib test vectors (`packages/rgb-service/README.md`)                                                                                                                                     | UTEXO SDK over rgb-lib: wasm in ext, native on mobile (`ext/src/modules/rgb-adapter.ts`, `mobile/src/modules/rgb-adapter.ts`) | Us for maturity; them for control.                                               |
| State and what the server sees | Encrypted in extension storage; server indexes the funding address, its coloured outputs, transfer ids and stores history fragments (`packages/wallet-background/src/rgb/RgbBackendAdapter.ts:168-260`)                          | Files (mobile) or IndexedDB (ext); servers see chain queries and proxy traffic                                                | Us for privacy and independence.                                                 |
| Keys                           | One Taproot address per account: `m/86'/827166'/acct'/0/0` (testnet 827167), fee address on `/1/0` (`packages/keyring-service/src/keyrings/hd-keyring.ts:263-278`)                                                               | Mnemonic handed to the SDK, same coin types, account forced to 0 (`shared/modules/wallet-utils.ts:136-145`)                   | Them for per-account wallets; address reuse costs them privacy.                  |
| UTXOs and fee pool             | Five coloured outputs created on demand when a blind request needs one; separate "fee pool" address pays fees (`packages/wallet-state/src/utils/rgb-utxo-utils.ts`, `controllers/wallet.ts:7841-7880`)                           | Auto-create five 1000-sat outputs when one or fewer are free (`rgb-wallet.ts:412-446`); manual screen                         | Even.                                                                            |
| Transport                      | Named proxy profiles, user or dApp picks by id (`common.ts:209-268`)                                                                                                                                                             | One endpoint per network (`shared/modules/rgb-testnet-endpoints.ts:13`)                                                       | Them, slightly.                                                                  |
| Send order, silent recipient   | Sign, post, wait for ACK, then broadcast; the transfer stays "Awaiting acceptance", inputs locked, until the user cancels (`packages/rgb-service/src/service.ts:7029-7160`, `6544-6640`). Optional "Broadcast before acceptance" | One `onchainSend` call. Expired waiting transfers are failed on sync (`rgb-wallet.ts:357-373`). No per-transfer cancel        | Them: nothing reaches the chain until the recipient agrees; the user can cancel. |
| Incoming transfers             | Manual Accept or Reject after local validation (`service.ts:2907-3260`)                                                                                                                                                          | Automatic on refresh                                                                                                          | Them for safety; us for convenience.                                             |
| Statuses                       | About seventeen (`apps/extension/src/ui/pages/RGB/components/RGBTransferListItem.tsx:34-81`)                                                                                                                                     | Pending, Confirmed, Failed (`rgb-wallet.ts:1145-1156`)                                                                        | Them, though seventeen is too many.                                              |
| Fee display                    | Fee rate picker in sat/vB; exact fee on the signing screen (not confirmed)                                                                                                                                                       | "≈" estimate from a fixed rate and a guessed size (`rgb-wallet.ts:858-863`)                                                   | Them.                                                                            |
| Backup, multi-device           | Encrypted checkpoint on their server, key from `m/827166'/1'` (`hd-keyring.ts:592-615`); export file for all accounts; write lease; conflict dialog                                                                              | UTEXO VSS on testnet, off on mainnet; file export; local state wins                                                           | Them.                                                                            |
| Asset list policy              | Server-sent policy list; official USDT pinned at zero (`packages/wallet-state/src/utils/rgb-usdt.ts:8-45`); unknown assets still shown                                                                                           | No policy, no pin                                                                                                             | Them.                                                                            |
| dApp API                       | `window.rgb` (WebRGB v1) plus `window.unisat.rgb` with payments, issuance, swaps (`docs/api/webrgb.md`, `docs/api/rgb.md`)                                                                                                       | WalletConnect on mobile, receive and read only (`mobile/src/features/walletconnect/modules/wc-provider.ts:35-53`)             | Them; ours cannot pay from a dApp.                                               |
| Schemas                        | NIA, BFA                                                                                                                                                                                                                         | NIA, CFA, IFA, UDA listed; issue NIA                                                                                          | Us on breadth, them on USDT.                                                     |

## 3. Their screens

**Receive** (`apps/extension/src/ui/pages/RGB/RGBReceiveScreen.tsx`, logic `packages/wallet-state/src/ui-hooks/useRGBReceiveScreenLogic.ts`). A sheet offers "RGB Invoices" or "Create RGB Invoice". Creation has three steps: "Select Asset" (including "Any RGB asset"), "Options", "Completed". Options are "Invoice Type" (Blind by default, or Witness, each with a one-line explanation), "RGB Proxy" (only when several exist; shows name, protocol, server version, endpoint), "Amount" ("Any Amount" or "Fixed Amount") and "Invoice expiry" (1 hour, 24 hours, 7 days; default 24 hours). If no free coloured output exists, the user signs a funding transaction first. The result is a QR with "Done". At most ten requests can be open.

**Issued requests** (`RGBInvoiceDetailScreen.tsx`, `rgbInvoicePresentation.ts`). The list shows amount, a Blind/Witness tag, "Expires in 5 hours" and a status line. The detail screen's "⋯" menu offers "Release Invoice" or "Delete Invoice" with a warning that assets already sent to it may be lost. Proxy details appear in the dApp approval and the creation picker, not here.

**Incoming** (`RGBTransferDetailSheet.tsx`, `components/RGBAcceptProgress.tsx`). The home tab shows "Pending acceptance (N)". The user taps "Accept" or "Reject" and watches a progress bar.

**Send** (`SendRGBScreen.tsx`, `useSendRGBScreenLogic.ts`). The pasted request is checked for expiry, asset match and proxy availability. An unknown proxy shows a "Third-party RGB proxy" card with a required consent checkbox. Amount is read-only if the request fixes it. Then come a fee rate bar, the "Broadcast before acceptance" toggle and "Next". Afterwards "Transfer Details" shows "Awaiting acceptance"; "Cancel Transfer" lives in History.

**Asset list and balance** (`Main/WalletTabScreen/RGBList.tsx`, `RGBTokenScreen.tsx`, `components/RGBPendingBalanceModal.tsx`). Cards show settled plus pending with a "(Processing)" tag. The token page shows "TOTAL BALANCE", "Available Balance", "pending: x ›" and "Locking", with a reason per pending item.

**UTXOs and fee pool** (`Settings/RgbUtxoInspectionScreen.tsx`, `RgbFeePoolInspectionScreen.tsx`). Read-only lists tagged "Invoice reserved", "Contains assets" or "Available"; the fee pool screen adds "Transfer to BTC Wallet".

**Backup** (`Settings/RgbBackupExportScreen.tsx`, `RgbBackupRestoreScreen.tsx`). Export has steps "Prepare", "Review accounts", "Complete", no password, and writes `unisat-rgb-hd-backup-YYYY-MM-DD.rgbbackup`. Restore warns "Try cloud recovery first". A second device sees "Another device is using RGB" with "Stay read-only" or "Take control" (`components/RgbWriteLeaseModal.tsx`).

## 4. Ideas worth borrowing, ranked

1. **Pending / locked / spendable split.** Users see why tokens are not yet usable. Small, the engine already returns all three: `rgb-wallet.ts:683` and the token screens.
2. **List of issued requests with expiry and cancel.** Users can re-share a request or free its reserved output. Medium: `rgb-wallet.ts` (list transfers in waiting state, `failTransfers` per item), `mobile/app/receive-rgb-token.tsx`, `ext/src/pages/Popup/ReceiveRgbToken.tsx`.
3. **Pinned official USDT at zero balance.** Shows which USDT is real. Small once we have the asset id and BFA listing: `rgb-wallet.ts:674`, a config constant.
4. **Backup export screen with review step.** Ours is a bare button. Small: `mobile/app/Tools.tsx`, `ext/src/pages/Popup/SettingsPage.tsx`.
5. **Proxy info in request details.** Helps support diagnose "payment never arrived". Small: receive screens.
6. **Wait for ACK before broadcast.** Nothing is spent if the recipient refuses. Cost unknown until we know what the engine already does (see Risks).
7. **Multi-device write lease.** Stops two installs corrupting one wallet. Large, needs a server; the VSS version conflict error is a cheaper hook (`rgb-wallet.ts`).
8. **Explicit accept step.** Protects against spam assets. Large, perhaps impossible: our engine accepts on refresh.

## 5. Risks

**Theirs.** A hand-written engine must track every rgb-lib format change. The wallet depends on UniSat's server for balances, backup and the lease. One reused address links all of a user's RGB activity. Manual accept means an offline recipient blocks the sender.

**Ours.** I could not confirm when our engine broadcasts: the notes say "one call", yet the code handles a "waiting for counterparty" status, and the engine binary contains the proxy call that parks a signed transaction until ACK. This should be tested. Cloud backup is off on mainnet. All accounts share one RGB wallet. The fee shown is a guess. Two installs of one seed have no protection.

## 6. Interop notes

- **Parser** (`packages/rgb-service/src/protocol/invoice.ts:300-380`). Requires `rgb:` and exactly four path parts. Rejects: a `#` checksum suffix, schemas other than NIA/BFA, `assignment_name` other than `assetOwner`, both `expiry` and `expirationTimestamp`, an `enc` value other than `0` or `1`.
- **Send checks** (`service.ts:5421-5480`). Network must match, not expired, at least one endpoint, and the request's asset, schema and amount must match. **Sending BFA requires `pk=` in the request** ("This invoice does not support the selected asset").
- **`pk=`** is the recipient's proxy key and switches on protocol 1.0 with encryption and the parked signed transaction. Without it they use the older plain flow.
- **`enc=`**: absent means encryption is required, `0` means cleartext only, `1` optional (`invoice.ts:357-365`). It only applies when `pk=` is present (`adapters/rgb-proxy.ts:444-446`, `663-671`).
- **Endpoints** are written with `URLSearchParams`, so they are URL-encoded (`rpcs%3A%2F%2F…`) (`protocol/receive.ts:131-134`). Their parser accepts both forms. Whether rgb-lib accepts the encoded form is not confirmed.
- **`rid_nonce`**: witness requests append `?rid_nonce=<32 hex>` to each endpoint (`service.ts:1588-1591`). Our engine binary does not contain this string, so paying a UniSat witness request from Layerz is the riskiest path.
- **Endpoint rules** (`adapters/rgb-proxy.ts:94-131`): HTTPS only, no IP addresses, no localhost, no query except `rid_nonce`. Unknown hosts need user consent, valid until lock.
- **Amounts**: u64 maximum; a witness output carries 330 sats (`protocol/local-nia-encoder.ts:23`); we budget 1000.
- **Expiry** defaults to 24 hours; confirmations default to 1, WebRGB floor 3 (`service.ts:1474`, `docs/api/rgb.md`).
- **USDT id**: none in code. `rgbUsdtAssetId` comes from `GET /v5/default/config` (`packages/wallet-api/src/services/config.ts:24`, `types/app.ts:58`). The only real-looking id, `rgb:ByzWWOsh-yWg6Im0-FB8oump-lf5bv7o-mJTgBls-Z~CmcZ8`, is a test fixture (`packages/wallet-api/test/rgb-service.test.ts:327`); I could not tell what asset it is.

## 7. Using `@unisat/rgb-service` from a node script

**Build.** Nothing is installed or built in the clone. Node 22.23.4 (`.nvmrc`), pnpm 8. Run `pnpm install`, then build `@unisat/base-utils` and `@unisat/rgb-service` with `tsup`, or import the sources with `tsx`.

**Entry points.** `RgbService` (`packages/rgb-service/src/service.ts:289`) takes five adapters (`src/types.ts:883`):

- `storage`: an in-memory map.
- `encoder`: `createLocalRgbProtocolEncoder` (`src/protocol/local-bfa-encoder.ts:532`) or `localNiaProtocolEncoder`.
- `transport`: `createRgbProxyTransport` (`packages/wallet-background/src/adapters/rgb-proxy.ts:759`); plain `fetch`, no auth headers, proof-of-work handled inside.
- `broadcaster`: any signet push-tx API.
- `stateSource`: the hard part. It must return the wallet's coloured outputs with their parent operation ids.

**Calls.** Issue: `encodeNiaGenesis` and `encodeNiaContract`, then `service.queueIssue` (copy `packages/wallet-background/src/rgb/RgbIssueOperations.ts`). Request: `createBlindReceive` or `createWitnessReceive`. Pay: `prepareSend`, sign the PSBT with the Taproot key at `m/86'/827167'/0'/0/0`, `completeSend`, then `syncPendingTransfers` until ACK, then `broadcastPendingSend`. Accept: `processClaimedReceives`, `acceptReceive`.

**Server.** Every `/v5/rgb/...` write needs an `auth` object in the body: a BIP322 signature by the funding key over method, path, body hash, expiry and nonce (`controllers/wallet.ts:4789-4875`), plus the lease from `/v5/rgb/lease/acquire`. A script can skip the server by supplying its own in-memory `stateSource`, as the tests do.

**Tests to adapt.** `packages/rgb-service/test/roundtrip-stress.test.ts` runs issue, request, prepare and complete with the real encoder but fake signatures and no proxy. `packages/wallet-background/test/rgb-proxy.test.ts` mocks the proxy. No test runs two real wallets on signet.

**Bottom line.** Feasible, with the in-memory state source as the main work and real Taproot signing second.
