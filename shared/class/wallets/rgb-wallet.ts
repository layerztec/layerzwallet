import assert from 'assert';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';

import { AllNetworkInfos } from '../../models/all-network-infos';
import { getRgbUsdtAsset, rgbAssetLabels } from '../../models/rgb-usdt';
import { canonicalRgbRequest, isRgbRequest, RgbFeeRates } from '../../modules/rgb-screens';
import { CommonTokenTransfer, CommonTransaction } from '../../types/common-transaction';
import { Networks, NETWORK_RGB, NETWORK_RGB_TESTNET } from '../../types/networks';
import { CachedTokenInfo } from '../../types/token-info';
import { IRgbAdapter, IRgbWallet, RgbNetwork } from '../../types/rgb-adapter';
import { getRgbBackupStateStorageKey, getRgbInitializedStorageKey, getRgbOwnRequestStorageKey, getRgbReceiveAddressStorageKey, IStorage } from '../../types/IStorage';
import { AbstractWallet } from './abstract-wallet';
import { InterfaceAccountBasedWallet } from './interface-account-based-wallet';
import { InterfaceCanHaveTokens } from './interface-can-have-tokens';

// Taproot addresses are checked against the curve (see `isAddressValid`).
bitcoin.initEccLib(ecc);

type AnyAsset = {
  assetId: string;
  ticker?: string;
  name: string;
  precision: number;
  balance: { settled: number; future: number; spendable: number };
  media?: { filePath?: string; mime?: string } | null;
};

type SdkTransfer = Awaited<ReturnType<IRgbWallet['listTransfers']>>[number];
type AnnotatedTransfer = SdkTransfer & { assetId?: string };
type BtcTransaction = { txid: string; sent: number; received: number; fee: number };
/** A bitcoin payment that failed, and the transactions the wallet knew before it was tried. */
type FailedPay = { address: string; amountSats: number; known: Set<string> };

export type RgbUnspent = Awaited<ReturnType<IRgbWallet['listUnspents']>>[number];

export interface DecodedInvoice {
  assetId?: string;
  amount?: number;
  expirationTimestamp: number | null;
  recipientId: string;
}

/** The backup server did not answer while the wallet opened: see `init`. Callers match it by `instanceof`. */
export class RgbBackupServerUnreachableError extends Error {
  constructor(message = 'RGB backup server is unreachable') {
    super(message);
    this.name = 'RgbBackupServerUnreachableError';
  }
}

/** The server has no backup of a wallet this install opened before (see `init`). Nothing is created in its place. */
export class RgbBackupLostError extends Error {
  constructor(message = 'RGB backup unexpectedly missing on a wallet that was previously initialized') {
    super(message);
    this.name = 'RgbBackupLostError';
  }
}

/** The RGB test wallet was asked for while test networks are hidden (`lazyInitWallet`). Its text is for the user. */
export class RgbTestnetOffError extends Error {
  constructor(message = 'RGB Testnet is off. Turn on test networks to use it.') {
    super(message);
    this.name = 'RgbTestnetOffError';
  }
}

export const RGB_USED_ELSEWHERE_MESSAGE = 'RGB is paused: the cloud backup of this wallet was changed somewhere else. Restore the wallet from the cloud backup to use RGB here.';

/**
 * The cloud copy of this wallet is not the one this install last uploaded or restored: another install with the same
 * seed wrote it, or this one was rolled back to an older state. The two states cannot be merged, and working on from
 * this one can spend outputs whose assets only the other knows. Every state-changing call rejects with this until
 * `restoreFromCloud()` takes the cloud copy.
 */
export class RgbUsedElsewhereError extends Error {
  constructor(message = RGB_USED_ELSEWHERE_MESSAGE) {
    super(message);
    this.name = 'RgbUsedElsewhereError';
  }
}

/** A failed import of a backup file, in words for the user: the engines name an unreadable file in their own terms. */
export function rgbBackupImportErrorText(error: unknown): string {
  const text = error ? errorMessage(error) : '';
  if (hasEngineCode(error, 'InvalidFilePath') || /InvalidFilePath|backup cannot be read/i.test(text)) return 'This file is not an RGB backup, or it is damaged.';
  // The password comes from the phrase and the network; the web SDK also compares the keys and the network in the file.
  if (hasEngineCode(error, 'WrongPassword') || /wrong ?(backup )?password|password is incorrect|backup (belongs to another wallet|is of a |has other account keys)/i.test(text)) {
    return 'This backup file was made with another recovery phrase or for another RGB network.';
  }
  return text || 'Unknown error.';
}

const RGB_BACKUP_SERVER_UNREACHABLE_TEXT = 'The RGB backup server cannot be reached right now. Check the connection and try again.';
const RGB_STILL_OPENING_TEXT = 'The RGB wallet is still opening. Try again in a moment.';

/**
 * The cloud backup server did not answer an operation (the wallet's own error for it, or either engine's). Narrower
 * than `classifyBackupError` on purpose: that reads any failed connection as the backup server's, which holds for an
 * upload, not for an operation that also talks to the indexer and to a proxy. Only the error itself is read, not its
 * cause: a payment that went out and whose upload then failed carries this error as its cause, and is not this.
 */
export function isRgbBackupServerUnreachable(error: unknown): boolean {
  if (error instanceof RgbBackupServerUnreachableError) return true;
  if ((error as { code?: unknown } | undefined)?.code === 'VSS_NETWORK') return true;
  return /^(VSS server unreachable|Backup store error: HTTP error: .*Failed to fetch)/.test(errorMessage(error));
}

/** A backup retry that failed, in words for the user, from what the ledger kept of the failure. */
export function rgbBackupErrorText(lastError: { kind: RgbBackupErrorKind; message: string } | null | undefined): string {
  if (lastError?.kind === 'network') return RGB_BACKUP_SERVER_UNREACHABLE_TEXT;
  return lastError?.message || 'Unknown error. Try again in a moment, or check your network.';
}

/** A failed operation in words for the user: the engine's own text, except where that is not fit to show. */
export function rgbErrorText(error: unknown, fallback: string): string {
  if (isIndexerUnreachable(error)) return 'The wallet cannot reach the bitcoin network right now. Check the connection.';
  if (isRgbBackupServerUnreachable(error)) return RGB_BACKUP_SERVER_UNREACHABLE_TEXT;
  // A caller that gave up waiting for another one to open the wallet (`lazyInitWallet`), as in `rgbOpenErrorText`.
  if (/waiting for \S+ lock/i.test(errorMessage(error))) return RGB_STILL_OPENING_TEXT;
  // An asset send starts by asking the proxy servers of the request; the engine calls none of them answering "invalid".
  if (hasEngineCode(error, 'InvalidTransportEndpoints') || /transport endpoints/i.test(errorMessage(error))) {
    return 'The transfer could not be handed over: the RGB proxy server named in this request does not answer. Check the connection, or ask the receiver for a new request.';
  }
  const message = (error as { message?: unknown } | undefined)?.message;
  return typeof message === 'string' && message ? message : fallback;
}

/** Why a wallet did not open, in words for the user. */
export function rgbOpenErrorText(error: unknown): string {
  if (error instanceof RgbBackupLostError) return 'The cloud backup of this RGB wallet is no longer on the backup server. The wallet stays closed, so that an empty one does not take its place.';
  // Before the guess below: its text has the word "networks".
  if (error instanceof RgbTestnetOffError) return error.message;
  // Before the guess below, which takes any "timeout" for the network: a caller that gave up waiting for another one
  // to open the wallet (`lazyInitWallet`). In the extension that is a second page, until the engine refuses it (below).
  if (/waiting for \S+ lock/i.test(errorMessage(error))) return RGB_STILL_OPENING_TEXT;
  // The wallet's own `RgbBackupServerUnreachableError` reads as a network failure too.
  if (classifyBackupError(error) === 'network') {
    return 'The RGB backup server cannot be reached. The wallet stays closed until it answers, so that an empty one does not take the place of your backup. Check the connection.';
  }
  // The web engine holds its storage for one page: a second one is refused with an instruction for developers.
  if (/already open in another tab or instance/i.test(errorMessage(error))) {
    return 'The RGB wallet is open in another window of this browser. It works in one window at a time: use it there, or close that window.';
  }
  return `The RGB wallet could not be opened: ${errorMessage(error)}`;
}

/** For a payment that went out and whose upload then stopped the wallet. */
export const RGB_SENT_BUT_PAUSED_MESSAGE = `The payment was sent. ${RGB_USED_ELSEWHERE_MESSAGE}`;

/**
 * Reads the error of a send that reached the network although its backup did not (thrown by `uploadSent`); `undefined`
 * for any other failure. `paused`: refused as a conflict, so the wallet is stopped and no backup retry gets through.
 */
export function sentButNotBackedUp(error: unknown): { txid: string; paused: boolean } | undefined {
  const { txid, cause } = (error ?? {}) as { txid?: unknown; cause?: unknown };
  if (typeof txid !== 'string' || !txid) return undefined;
  return { txid, paused: cause instanceof RgbUsedElsewhereError };
}

/** `conflict`: the cloud copy is another install's, see `RgbUsedElsewhereError`. */
export type RgbBackupErrorKind = 'network' | 'auth' | 'conflict' | 'unknown';
/** Debug tracing, in dev builds only (`__DEV__`), so invoices and allocation dumps never reach production logs. */
function rgbLog(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  if ((globalThis as { __DEV__?: boolean }).__DEV__) console.log(...args);
}

/**
 * A change could not start: the wallet was still busy with an earlier one, usually a slow upload. Nothing was done,
 * and nothing will be: the change is not left waiting to run later, when nobody looks at its result any more.
 */
export class RgbWalletBusyError extends Error {
  constructor(message = 'The wallet is still finishing an earlier operation (usually a backup upload). Nothing was done. Try again in a moment.') {
    super(message);
    this.name = 'RgbWalletBusyError';
  }
}

/** Persisted shape (storage key from getRgbBackupStateStorageKey). */
export interface RgbBackupPersistedState {
  pendingMutations: number;
  lastBackupAt: number | null;
  lastBackupError: { kind: RgbBackupErrorKind; at: number; message: string } | null;
}

export class RgbWallet extends AbstractWallet implements InterfaceAccountBasedWallet, InterfaceCanHaveTokens {
  static readonly type = 'rgb';
  static readonly typeReadable = 'RGB';
  // @ts-ignore: override
  public readonly type = RgbWallet.type;
  // @ts-ignore: override
  public readonly typeReadable = RgbWallet.typeReadable;

  protected adapter: IRgbAdapter;
  private readonly _network: Networks;
  private readonly _sdkNetwork: RgbNetwork;
  private _accountNumber: number = 0;
  private _sdkWallet: IRgbWallet | undefined;
  private _tokens: CachedTokenInfo[] = [];
  /** One lookup of the receive address for callers that ask at the same time. */
  private _receiveAddressLookup: Promise<string> | undefined;
  public _lastTokensFetch: number = 0;
  /** Dedupes concurrent `fetchTokenBalances` calls from different hooks. */
  private _tokensFetchInFlight: Promise<void> | undefined;
  /** Window for skipping a redundant chain sync (ms). */
  private static readonly SYNC_COOLDOWN_MS = 10_000;
  private _lastSync: number = 0;
  private _syncInFlight: Promise<void> | undefined;
  /** Set when the sync pass freed expired-invoice slots; read by failTransfers(). */
  private _freedBySync = false;
  /** The most recent sync, in flight or done: `sync()` returns it within the cooldown, so callers still await it. */
  private _lastSyncPromise: Promise<void> = Promise.resolve();
  /** Tunables of the background top-up of colorable outputs (`prepareWallet`). */
  private static readonly UTXO_PREPARE_DELAY_MS = 1_000;
  private static readonly UTXO_PREPARE_MIN_FREE = 1; // (re)fill when free slots ≤ this
  private static readonly UTXO_PREPARE_TARGET = 5;
  private static readonly UTXO_PREPARE_SIZE_SATS = 1_000;
  private static readonly UTXO_PREPARE_FEE_GATE_SAT_VB = 3; // mainnet only
  // Sizes for `estimateSendCost`, all taproot. Asset transfer: two inputs (the asset's UTXO and one for the fee), the
  // commitment output, asset change, BTC change and, for a witness request, the recipient's output. Plain BTC send:
  // one input, two outputs.
  private static readonly ASSET_TRANSFER_VBYTES = 300;
  private static readonly BTC_SEND_VBYTES = 155;
  // The parts of that 155 as the engine charges them, each rounded up on its own: one-output base, input, change.
  private static readonly BTC_SEND_BASE_VBYTES = 54;
  private static readonly BTC_SEND_INPUT_VBYTES = 58;
  private static readonly BTC_SEND_CHANGE_VBYTES = 43;
  private static readonly DUST_SATS = 546;
  // rgb-lib's default for the output a witness transfer creates for the receiver.
  private static readonly WITNESS_OUTPUT_SATS = 1000;
  private _preparingWallet = false;
  /** Timer of the deferred `prepareWallet`. Cleared in `dispose()`, so it cannot fire on an evicted instance. */
  private _prepareTimer: ReturnType<typeof setTimeout> | undefined;
  private _disposed = false;
  /** Backup ledger (see .agents/rgb.md and `change`). `_storage` is kept from `init()` so the queue can persist it. */
  private _storage: IStorage | undefined;
  private _pendingMutationsSinceBackup: number = 0;
  /** The step under way was counted with `shownWhenMade` (see `change`) and the engine has not answered yet. */
  private _countedAhead = false;
  private _lastBackupAt: number | null = null;
  private _lastBackupError: { kind: RgbBackupErrorKind; at: number; message: string } | null = null;
  /** The cloud copy was seen to be this install's own since the wallet opened. */
  private _cloudCopyChecked = false;
  /** The last payment, if it failed (see `payOnce`). `known`: the transactions there were before it. */
  private _failedPays: FailedPay[] = [];
  /** This install opened the wallet for the first time and got its state from the cloud copy. */
  private _movedHere = false;
  /** How long opening the wallet waits for that check; it goes on after. */
  private static readonly CLOUD_CHECK_WAIT_MS = 10_000;
  /**
   * How long a change waits for its turn in the queue before it is given up (see `RgbWalletBusyError`). The delays
   * between a send's upload retries alone add up to this.
   */
  private static readonly CHANGE_START_WAIT_MS = 30_000;
  /** The pinned USDT (see models/rgb-usdt.ts) is known to the engine. */
  private _usdtContractKnown = false;
  /** Uploads the server took since this wallet opened. Not kept: it orders events within one session. */
  private _uploadsTaken = 0;

  constructor(network: Networks = NETWORK_RGB) {
    super();
    assert(network === NETWORK_RGB || network === NETWORK_RGB_TESTNET, `Unsupported RGB network: ${network}`);
    this._network = network;
    this._sdkNetwork = network === NETWORK_RGB_TESTNET ? 'testnet' : 'mainnet';
    assert(globalThis.rgbAdapter, 'RGB adapter not installed on globalThis.rgbAdapter');
    this.adapter = globalThis.rgbAdapter;
  }

  setAccountNumber(n: number): void {
    this._accountNumber = n;
  }

  /**
   * Opens the engine. The order below defends against overwriting a real cloud backup with an empty local state (see
   * .agents/rgb.md):
   *  1. `restoreFromVss`: a backup exists, it is restored, done.
   *  2. It fails as "missing" (`isVssBackupMissing`): not trusted on its own, see `acquireFreshWalletAfterProbe`.
   *  3. It fails in any other way: rethrown as it is.
   * `STORAGE_KEY_RGB_INITIALIZED_<network>` is the "been here before" signal that makes "backup missing" a red flag.
   */
  async init(storage: IStorage): Promise<void> {
    assert(this.secret, 'Cant init RGB wallet: secret is not set.');
    this._storage = storage;
    await this.loadBackupState();
    await this.loadOwnDefaultRequest();

    const params = { mnemonic: this.secret, network: this._sdkNetwork };
    const firstOpenHere = !(await this.hasInitializedBefore());
    let createdFresh = false;
    // Closed while it was still starting (the app's data was cleared): the engine must not open for it any more.
    this.assertNotClosed();
    try {
      this._sdkWallet = await this.adapter.restoreFromVss(params);
    } catch (e) {
      if (!isVssBackupMissing(e)) {
        globalThis.handleError?.(e, 'rgb-wallet.ts:init:vss');
        throw e;
      }
      this.assertNotClosed();
      // "Missing" is a hint, not a verdict: the probe confirms it, and the wallet it creates for that is the one kept.
      this._sdkWallet = await this.acquireFreshWalletAfterProbe();
      createdFresh = true;
    }
    if (this._disposed) await disposeQuiet(this._sdkWallet);
    this.assertNotClosed();
    if (this._sdkWallet.restoredFromCloud) await this.forgetReceiveAddress();

    // A wallet created just now has no backup yet, and an empty one looks to the engine like a new install: with the
    // flag set, the next open would report its backup as lost. So upload first; every successful backup sets the flag.
    if (createdFresh) void this.retryBackup();
    else await this.markRgbInitialized();

    if (createdFresh) {
      this._cloudCopyChecked = true;
    } else if (this._sdkWallet.restoredFromCloud) {
      // Both engines take the cloud copy on every open of a wallet that holds nothing yet. Only the first open on this
      // install is the wallet arriving from another one.
      this._movedHere = firstOpenHere;
      await this.adoptCloudCopy({ announce: firstOpenHere });
    } else {
      await this.checkCloudCopy();
    }

    // Catch up on a backup an earlier session left undone. In the background: it never blocks the wallet opening.
    if (!this._sdkWallet.restoredFromCloud && (this._pendingMutationsSinceBackup > 0 || this._lastBackupError)) {
      void this.retryBackup();
    }

    // Top up colorable outputs in the background, deferred so it never blocks first paint (cancelled by `dispose()`).
    this.schedulePrepareWallet();
  }

  private schedulePrepareWallet(): void {
    if (this._prepareTimer !== undefined) clearTimeout(this._prepareTimer);
    this._prepareTimer = setTimeout(() => {
      this._prepareTimer = undefined;
      if (this._disposed) return;
      this.prepareWallet().catch((e) => globalThis.handleError?.(e, 'rgb-wallet.ts:prepareWallet:scheduled'));
    }, RgbWallet.UTXO_PREPARE_DELAY_MS);
  }

  /**
   * Asks, once per open, whose the cloud copy is. It has a version, and an install knows the version it last uploaded
   * or restored: another version there means another install wrote it since. An unreachable server leaves the
   * question open: the wallet works on, and the next upload that reaches the server is refused with a conflict, which
   * ends in the same state (see `classifyBackupError`).
   * A version this install does not know is settled by one upload, made in the same queue step so that nothing changes
   * the wallet meanwhile. The server takes an upload only over the version the install knows, so it refuses this one
   * if another install wrote the copy, and the wallet stops. The mobile engine also records an upload before sending
   * it and settles it on the next one: an upload of its own whose answer was lost shows here as an unknown version,
   * and this upload goes through.
   */
  private async checkCloudCopy(): Promise<void> {
    const check = this.askWhoseCloudCopy(this.sdk());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RgbWallet.CLOUD_CHECK_WAIT_MS);
    });
    await Promise.race([check, deadline]).finally(() => clearTimeout(timer));
  }

  private async askWhoseCloudCopy(sdk: IRgbWallet): Promise<void> {
    // What was known when the versions were asked for. The question is asked outside the queue (it downloads the whole
    // copy), so the answer can be older than what the queue did meanwhile.
    const takenAtAsk = this._uploadsTaken;
    const stopAtAsk = this.isUsedElsewhere() ? this._lastBackupError : null;
    let info: Awaited<ReturnType<IRgbWallet['vssBackupInfo']>>;
    try {
      info = await sdk.vssBackupInfo();
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:checkCloudCopy');
      return;
    }
    await this.exclusive(async () => {
      if (this._disposed || this._sdkWallet !== sdk) return;
      // An upload of ours was taken since, over the version we know: the copy is ours, whatever the answer says.
      const outOfDate = this._uploadsTaken !== takenAtAsk;
      const versionsKnown = typeof info.serverVersion === 'number' && info.knownVersion !== undefined;
      if (info.backupExists && versionsKnown && info.serverVersion !== info.knownVersion && !outOfDate) {
        const coveredMutations = this._pendingMutationsSinceBackup;
        try {
          await sdk.vssBackup();
        } catch (e) {
          // Refused, or no answer: stopped until this is asked again.
          this._lastBackupError = { kind: 'conflict', at: Date.now(), message: `The cloud copy is version ${info.serverVersion}; this device has ${info.knownVersion ?? 'none'} (${errorMessage(e)})` };
          await this.persistBackupState();
          return;
        }
        await this.recordUploaded(coveredMutations);
      } else if (info.backupExists && !versionsKnown && this.isUsedElsewhere()) {
        // An answer that cannot say whose the cloud copy is does not end a conflict an earlier session recorded.
        return;
      }
      // A stop found after the versions were asked for is newer than the answer.
      if (this.isUsedElsewhere() && this._lastBackupError !== stopAtAsk) return;
      this._cloudCopyChecked = true;
      // Opening may have stopped waiting for this answer and missed its turn to prepare the wallet: give it another.
      this.schedulePrepareWallet();
      // A conflict recorded by an earlier session is over: the copy is ours, or the server has none to take.
      if (this.isUsedElsewhere()) {
        this._lastBackupError = null;
        await this.persistBackupState();
      }
    });
  }

  /**
   * The state was just taken from the cloud copy: the two are the same, and what the ledger said before is void.
   * `announce` uploads once: the new version tells every other install with this seed that the wallet has moved here.
   */
  private async adoptCloudCopy(opts: { announce: boolean }): Promise<void> {
    this._cloudCopyChecked = true;
    this._pendingMutationsSinceBackup = opts.announce ? 1 : 0;
    this._lastBackupAt = Date.now();
    this._lastBackupError = null;
    await this.persistBackupState();
    if (opts.announce) void this.retryBackup();
  }

  /** The cloud copy is another install's; see `RgbUsedElsewhereError`. */
  isUsedElsewhere(): boolean {
    return this._lastBackupError?.kind === 'conflict';
  }

  private assertNotUsedElsewhere(): void {
    if (this.isUsedElsewhere()) throw new RgbUsedElsewhereError();
  }

  /**
   * A refresh answers senders and broadcasts a send the receiver has acknowledged. Not on a copy that is about to be
   * replaced, and not while the queue holds anything: a transfer whose upload is not answered yet must stay
   * unbroadcast if that upload is refused.
   */
  canRefresh(): boolean {
    return !this.isUsedElsewhere() && this._queued === 0;
  }

  /** This install got its wallet from the cloud copy at its first open: it may still be open on another install. */
  wasMovedHere(): boolean {
    return this._movedHere;
  }

  /**
   * Take the cloud copy: replace this install's RGB state with it and work on from there. What this install did since
   * the two copies parted is lost (the mobile engine keeps the replaced state on disk, see its adapter). The engine is
   * reopened, so handles from `sdk()` are dead afterwards. Nothing is replaced when the stop turns out to be over.
   */
  async restoreFromCloud(): Promise<void> {
    assert(this.secret, 'Cant restore RGB wallet: secret is not set.');
    const params = { mnemonic: this.secret, network: this._sdkNetwork };
    // Replacing throws away what this install did since its last upload, and a stop can be an upload of its own whose
    // answer was lost: ask once more first. When that lifts the stop there is nothing to take from the cloud copy.
    if (this._sdkWallet && this.isUsedElsewhere()) {
      await this.askWhoseCloudCopy(this._sdkWallet);
      if (!this.isUsedElsewhere()) return;
    }
    await this.exclusive(async () => {
      this.assertNotClosed();
      if (this._prepareTimer !== undefined) {
        clearTimeout(this._prepareTimer);
        this._prepareTimer = undefined;
      }
      const previous = this._sdkWallet;
      this._sdkWallet = undefined;
      if (previous) await disposeQuiet(previous);
      try {
        this._sdkWallet = await this.adapter.replaceFromVss(params);
      } catch (e) {
        // Open again on whatever state is there, so the wallet stays readable.
        this._sdkWallet = await this.adapter.restoreFromVss(params).catch(() => undefined);
        await this.forgetReceiveAddress();
        throw e;
      }
      this._tokens = [];
      this._lastTokensFetch = 0;
      this._tokensFetchInFlight = undefined;
      this._usdtContractKnown = false;
      this._lastSync = 0;
      this._syncInFlight = undefined;
      this._lastSyncPromise = Promise.resolve();
      await this.forgetReceiveAddress();
      await this.adoptCloudCopy({ announce: true });
      await this.markRgbInitialized();
      this.schedulePrepareWallet();
    });
  }

  /** Releases scheduled work tied to this instance. Idempotent. Called by `clearWalletCache()` on logout / wipe. */
  dispose(): void {
    this._disposed = true;
    if (this._prepareTimer !== undefined) {
      clearTimeout(this._prepareTimer);
      this._prepareTimer = undefined;
    }
  }

  /**
   * Called only when `restoreFromVss` failed as "missing" (`isVssBackupMissing`). That is not trusted on its own: a
   * candidate wallet is created and asked for `vssBackupInfo`. It is local-only until its first `vssBackup`, so
   * disposing it is safe. Throws `RgbBackupServerUnreachableError`, `RgbBackupLostError` or the second restore's error.
   */
  private async acquireFreshWalletAfterProbe(): Promise<IRgbWallet> {
    const candidate = await this.adapter.createWallet({ mnemonic: this.secret!, network: this._sdkNetwork });

    let info: Awaited<ReturnType<IRgbWallet['vssBackupInfo']>>;
    try {
      info = await candidate.vssBackupInfo();
    } catch (probeErr) {
      // The web SDK throws here instead of answering `{ backupExists: false }` (see `isVssBackupMissing`). Any other
      // failure counts as unreachable: the alternative is overwriting a real backup with empty state.
      if (isVssBackupMissing(probeErr)) {
        info = { backupExists: false } as Awaited<ReturnType<IRgbWallet['vssBackupInfo']>>;
      } else {
        await disposeQuiet(candidate);
        globalThis.handleError?.(probeErr, 'rgb-wallet.ts:init:vssBackupInfoProbe');
        throw new RgbBackupServerUnreachableError();
      }
    }

    if (info.backupExists) {
      // Uploaded by another device with this seed in between: restore once more; a second failure is surfaced as it is.
      await disposeQuiet(candidate);
      return this.adapter.restoreFromVss({ mnemonic: this.secret!, network: this._sdkNetwork });
    }

    if (await this.hasInitializedBefore()) {
      // No backup, on an install that opened RGB before: the backup vanished. Refuse to recreate it silently.
      await disposeQuiet(candidate);
      throw new RgbBackupLostError();
    }

    // Genuine first-creation on this device.
    return candidate;
  }

  /**
   * The raw SDK wallet handle. Outside this class it is for integrations that must speak the SDK's own surface (the
   * WebRGB provider): a change made through it must go through `runChange`, or it bypasses the queue and the backup
   * ledger. `runRefresh` only gives a refreshing call its turn in the queue: what the call itself changes is uploaded
   * with the next change only.
   */
  sdk(): IRgbWallet {
    assert(this._sdkWallet, 'RGB wallet not initialized');
    return this._sdkWallet;
  }

  /**
   * Pulls fresh chain state into the engine, whose balances and lists only reflect what was synced. Indexer errors
   * are logged and swallowed: a degraded network still gives a readable (stale) balance instead of an empty screen.
   */
  private async sync(): Promise<void> {
    if (this._syncInFlight) return this._syncInFlight;
    if (Date.now() - this._lastSync < RgbWallet.SYNC_COOLDOWN_MS) return this._lastSyncPromise;
    const p = (async () => {
      try {
        await this.sdk().syncWallet();
      } catch (e) {
        globalThis.handleError?.(e, 'rgb-wallet.ts:syncWallet');
      }
      await this.refreshIfIdle();
      this._lastSync = Date.now();
    })().finally(() => {
      if (this._syncInFlight === p) this._syncInFlight = undefined;
    });
    this._syncInFlight = p;
    this._lastSyncPromise = p;
    return p;
  }

  /**
   * The RGB half of a sync, on its own turn in the queue, and only when the queue is empty: readers of the balance do
   * not wait behind an upload. Returns whether it ran. Answered when the engine has refreshed: the upload of what that
   * changed follows in the same step, but readers do not wait for the backup server.
   */
  private refreshIfIdle(): Promise<boolean> {
    if (!this.canRefresh()) return Promise.resolve(false);
    return new Promise<boolean>((refreshed) => {
      this.exclusive(async () => {
        const changed = await this.refreshInStep();
        refreshed(true);
        if (changed) await this.uploadInStep();
      }).catch((e) => {
        globalThis.handleError?.(e, 'rgb-wallet.ts:refreshIfIdle');
        refreshed(false);
      });
    });
  }

  /** Inside a step: refresh, then fail expired transfers. Returns whether the wallet changed; the caller uploads. */
  private async refreshInStep(): Promise<boolean> {
    // A refresh is where an incoming transfer is accepted and a sent one acknowledged or confirmed. Until that is
    // uploaded, the cloud copy, restored, would hold an unpaid request (see "The queue" in .agents/rgb.md).
    let moved = false;
    try {
      moved = refreshMovedTransfers(await this.sdk().refresh());
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:refreshWallet');
    }
    // rgb-lib never fails an expired transfer on its own: an unpaid receive invoice keeps its blinded UTXO reserved,
    // and an unacknowledged send its inputs locked, until something calls failTransfers. Without a recipient/txid it
    // fails EXPIRED WaitingCounterparty transfers only, so it is safe on every refresh. A freed slot is a change too.
    let freed = false;
    try {
      freed = Boolean(await this.sdk().failTransfers({ skipSync: true }));
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:failExpiredTransfers');
    }
    if (this._disposed || !(moved || freed)) return false;
    if (freed) this._freedBySync = true;
    this._pendingMutationsSinceBackup += 1;
    await this.persistBackupState();
    return true;
  }

  /**
   * The wallet's bitcoin address: the same one, also in the next session, until bitcoin comes in. The engine scans every
   * address it has given out on each sync, so a new one for every session that shows Receive slows the wallet for good.
   */
  getOffchainReceiveAddress(): Promise<string> {
    this._receiveAddressLookup ??= this.keptOrNewReceiveAddress().finally(() => (this._receiveAddressLookup = undefined));
    return this._receiveAddressLookup;
  }

  private async keptOrNewReceiveAddress(): Promise<string> {
    const sdk = this.sdk();
    const key = getRgbReceiveAddressStorageKey(this._network, this._accountNumber);
    let now: { wallet: string; incoming: number };
    try {
      // As the last sync left it: a payment the wallet has not seen yet keeps its address until it is seen.
      const txs: BtcTransaction[] = await sdk.listTransactions({ skipSync: true });
      const { id } = await sdk.getWalletIdentity();
      assert(id, 'The engine did not say which wallet this is.');
      now = { wallet: id, incoming: txs.filter((tx) => tx.received > tx.sent).length };
      // An address another wallet kept (a storage not cleared between two seeds) is not this wallet's.
      const kept = JSON.parse((await this._storage!.getItem(key)) || 'null');
      if (kept?.wallet === now.wallet && kept.incoming === now.incoming && typeof kept.address === 'string') return kept.address;
    } catch (e) {
      // Nothing to compare with: a new address that is not kept.
      globalThis.handleError?.(e, 'rgb-wallet.ts:keptOrNewReceiveAddress');
      return sdk.getAddress();
    }
    const address = await sdk.getAddress();
    // A closed wallet writes nothing: the storage may already be the next wallet's.
    if (!this._disposed) await this._storage!.setItem(key, JSON.stringify({ ...now, address })).catch((e) => globalThis.handleError?.(e, 'rgb-wallet.ts:keptOrNewReceiveAddress'));
    return address;
  }

  /** The engine's state is another one now (the cloud copy, a backup file): it gives the next address itself. */
  private async forgetReceiveAddress(): Promise<void> {
    if (this._disposed || !this._storage || typeof this._storage.setItem !== 'function') return;
    await this._storage.setItem(getRgbReceiveAddressStorageKey(this._network, this._accountNumber), '').catch((e) => globalThis.handleError?.(e, 'rgb-wallet.ts:forgetReceiveAddress'));
  }

  /**
   * The spendable **vanilla** BTC balance, without the sats on the outputs kept for assets. Starts an asset-list
   * refresh without awaiting it: an indexer failure on the asset side must not fail the BTC balance.
   */
  async getOffchainBalance(): Promise<number> {
    await this.sync();
    const bal = await this.sdk().getBtcBalance();
    this._lastBalanceFetch = Date.now();
    this.fetchTokenBalances().catch((e) => globalThis.handleError?.(e, 'rgb-wallet.ts:fetchTokens'));
    return Number(bal.vanilla.spendable);
  }

  /**
   * Background top-up of colorable outputs, so that Issue and blind Receive do not wait for one. Best-effort: errors
   * are logged, never thrown. Skipped while enough are free, and on mainnet while the fee rate is above the gate.
   */
  async prepareWallet(): Promise<void> {
    // Makes a transaction on its own: only once the cloud copy is known to be ours.
    if (this._preparingWallet || !this._cloudCopyChecked || this.isUsedElsewhere()) return;
    this._preparingWallet = true;
    try {
      await this.ensureUsdtContract().catch((e) => globalThis.handleError?.(e, 'rgb-wallet.ts:ensureUsdtContract'));
      if (this._sdkNetwork === 'mainnet') {
        try {
          // The SDK returns a bare sat/vB number or `{ <blocks>: rate, … }`, depending on the indexer.
          // Tracked upstream: https://github.com/UTEXO-Protocol/rgb-sdk-rn/issues/23
          const raw = await this.sdk().estimateFeeRate(6);
          const feeRate = typeof raw === 'number' ? raw : Number(raw[6] ?? Object.values(raw)[0] ?? NaN);
          if (!Number.isFinite(feeRate) || feeRate > RgbWallet.UTXO_PREPARE_FEE_GATE_SAT_VB) return;
        } catch (e) {
          // No fee estimate → don't risk an expensive top-up.
          globalThis.handleError?.(e, 'rgb-wallet.ts:prepareWallet:estimateFee');
          return;
        }
      }
      const unspents = await this.sdk().listUnspents();
      if (!unspents || unspents.length === 0) return;
      const free = unspents.filter((u) => u.utxo.colorable && !u.pendingBlinded && (u.rgbAllocations?.length ?? 0) === 0);
      if (free.length > RgbWallet.UTXO_PREPARE_MIN_FREE) return;
      const feeRate = await this.defaultFeeRate();
      // `upTo` counts every output that has a slot left, also one that holds an asset or waits for a request: once the
      // first five are in use the engine makes no more here. Requests are then witness ones (`requestReceive`).
      await this.change(() => this.sdk().createUtxos({ upTo: true, num: RgbWallet.UTXO_PREPARE_TARGET, size: RgbWallet.UTXO_PREPARE_SIZE_SATS, feeRate }), { shownWhenMade: true });
    } catch (e) {
      // Stopped while this was looking: the outputs stay as they are.
      if (!(e instanceof RgbUsedElsewhereError)) globalThis.handleError?.(e, 'rgb-wallet.ts:prepareWallet');
    } finally {
      this._preparingWallet = false;
    }
  }

  /**
   * Makes the pinned USDT known to the engine from its contract file, so that a new wallet lists it and can make a
   * request that names it. The engine derives the asset id from the contract: the file can only make the asset it is.
   */
  private async ensureUsdtContract(): Promise<void> {
    const usdt = getRgbUsdtAsset(this._network);
    if (this._usdtContractKnown || !usdt?.contract || !this.sdk().importContract) return;
    const contract = usdt.contract;
    const known = async () => Object.values(await this.sdk().listAssets()).some((assets) => Array.isArray(assets) && assets.some((a: { assetId?: string }) => a.assetId === usdt.assetId));
    // Looked up and imported in one step: two callers do not both import (the engine refuses a contract it knows), and
    // the engine is not replaced between the two.
    const imported = await this.change(
      async (made) => {
        await this.sdk().importContract!(contract);
        made();
        assert(await known(), `The USDT contract file does not make ${usdt.assetId}`);
        this._usdtContractKnown = true;
        return true;
      },
      {
        // The look is no change: it is made after every start and must not show in the notice as one.
        already: async () => {
          if (!this._usdtContractKnown && !(await known())) return undefined;
          this._usdtContractKnown = true;
          return false;
        },
      }
    );
    // Shown now, not at the next refresh of the balance.
    if (imported) this.fetchTokenBalances().catch((e) => globalThis.handleError?.(e, 'rgb-wallet.ts:fetchTokens'));
  }

  /**
   * Makes colorable outputs, which issuing and blind receiving need. Defaults: one output at the default fee rate,
   * `upTo: true` so that nothing is made when the target is already covered, `size` left to rgb-lib.
   */
  async createUtxos(opts: { num?: number; size?: number; feeRate?: number; upTo?: boolean } = {}): Promise<number> {
    const feeRate = opts.feeRate ?? (await this.defaultFeeRate());
    return this.change(() => this.sdk().createUtxos({ upTo: opts.upTo ?? true, num: opts.num ?? 1, size: opts.size, feeRate }));
  }

  /** The engine's UTXO list as it is, after a sync. Used by the UTXO-manager screen. */
  async listUnspents(): Promise<RgbUnspent[]> {
    await this.sync();
    return this.sdk().listUnspents();
  }

  /**
   * Fails every *expired* pending transfer and frees the outputs it held, as every refresh already does (see
   * `refreshInStep`): the UTXO manager's button. Returns `true` if this call or the sync it just ran freed anything.
   */
  async failTransfers(): Promise<boolean> {
    this.assertNotUsedElsewhere();
    this._freedBySync = false;
    await this.sync();
    const freedNow = await this.change(() => this.sdk().failTransfers({}), { changed: Boolean });
    return freedNow || this._freedBySync;
  }

  /**
   * Makes an RGB receive request: **blind** (the sender does not learn which UTXO the asset lands on) while an output
   * for assets is empty, **witness** otherwise (see `type`). No `assetId`: any asset. No `amount`: any amount.
   */
  async requestReceive(
    params: { assetId?: string; amount?: number; durationSeconds?: number; minConfirmations?: number } = {}
  ): Promise<{ invoice: string; type: 'blind' | 'witness'; recipientId: string; expirationTimestamp: number | null }> {
    // A request that names the pinned USDT needs the engine to know it.
    if (params.assetId && params.assetId === getRgbUsdtAsset(this._network)?.assetId) await this.ensureUsdtContract();
    // The Receive screen asks for a default request (any asset, any amount) on every visit, and each new blind request
    // reserves a colorable output until it is paid or expires. So the wallet's open default one is handed out again.
    const isDefault = !params.assetId && params.amount === undefined && params.durationSeconds === undefined && params.minConfirmations === undefined;
    return this.change(
      async () => {
        // The engine's own default is zero confirmations. An asset sent on from there reaches the next wallet with an
        // unconfirmed transaction in its history, which other wallets (UniSat) put aside for up to two hours.
        const request = { ...params, minConfirmations: params.minConfirmations ?? 1 };
        const make = async () => {
          if (!(await this.everyAssetOutputTaken())) {
            try {
              const r = await this.sdk().blindReceive(request);
              return { invoice: r.invoice, type: 'blind' as const, recipientId: r.recipientId, expirationTimestamp: r.expirationTimestamp };
            } catch (e) {
              // Only "no slots" falls through to a witness request: anything else is a real failure.
              if (!isInsufficientAllocationSlots(e)) throw e;
            }
          }
          const r = await this.sdk().witnessReceive(request);
          return { invoice: r.invoice, type: 'witness' as const, recipientId: r.recipientId, expirationTimestamp: r.expirationTimestamp };
        };
        const out = await make();
        if (isDefault) await this.rememberOwnDefaultRequest(out.invoice);
        return out;
      },
      // The request left state in the engine (a concealed seal): without a backup, a recovered wallet cannot recognize
      // the sender's transfer. It is still usable if the upload fails (the ledger records it), unless the upload is
      // refused as a conflict: the cloud copy that will replace this state may not know the request, and assets sent
      // to it would be out of reach.
      { upload: 'refuse-conflict', already: isDefault ? () => this.findOpenDefaultRequest() : undefined }
    );
  }

  /**
   * A blind request waits on an output of this wallet. The engine takes the emptiest one it has, and with none empty
   * one that holds an asset or waits for another request: that asset then cannot be sent until the request is paid or
   * runs out, a day later. With every output for assets taken the request is a witness one, which waits on none. A
   * wallet without such outputs is left to the engine, which refuses a blind request itself.
   */
  private async everyAssetOutputTaken(): Promise<boolean> {
    const outputs = ((await this.sdk().listUnspents()) ?? []).filter((u) => u.utxo.colorable);
    return outputs.length > 0 && outputs.every((u) => u.pendingBlinded > 0 || (u.rgbAllocations?.length ?? 0) > 0 || u.utxo.exists === false);
  }

  /** Reuse only a request that still has this long to live. */
  private static readonly REUSE_REQUEST_MIN_LIFETIME_SEC = 6 * 3600;

  /**
   * The open request for any asset and any amount that this wallet made for its own Receive screen. Found by its text,
   * which the wallet keeps, not by its shape: the engine's list also holds the requests a website asked for over
   * WalletConnect, and one of those shown here as the wallet's own would be given to a second sender. And not by its
   * recipient alone: two installs that parted from one state give their next witness request the same recipient.
   */
  private async findOpenDefaultRequest(): Promise<{ invoice: string; type: 'blind' | 'witness'; recipientId: string; expirationTimestamp: number | null } | undefined> {
    const own = this._ownDefaultRequest;
    if (!own) return undefined;
    try {
      const now = Math.floor(Date.now() / 1000);
      const transfers: { status?: string; kind?: string; invoiceString?: string; recipientId?: string; expiration?: number }[] = await this.sdk().listTransfers();
      // Of either kind: a wallet without an empty output gets witness requests, and would make one at every visit.
      const open = transfers.find(
        (t) =>
          t.invoiceString === own &&
          t.status === 'WaitingCounterparty' &&
          (t.kind === 'ReceiveBlind' || t.kind === 'ReceiveWitness') &&
          typeof t.expiration === 'number' &&
          t.expiration - now > RgbWallet.REUSE_REQUEST_MIN_LIFETIME_SEC
      );
      return open ? { invoice: own, type: open.kind === 'ReceiveWitness' ? 'witness' : 'blind', recipientId: open.recipientId!, expirationTimestamp: open.expiration! } : undefined;
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:findOpenDefaultRequest');
      return undefined;
    }
  }

  /** The text of the request this wallet last made for its own Receive screen. */
  private _ownDefaultRequest: string | undefined;

  private async loadOwnDefaultRequest(): Promise<void> {
    if (!this._storage || typeof this._storage.getItem !== 'function') return;
    try {
      this._ownDefaultRequest = (await this._storage.getItem(getRgbOwnRequestStorageKey(this._network, this._accountNumber))) || undefined;
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:loadOwnDefaultRequest');
    }
  }

  private async rememberOwnDefaultRequest(invoice: string): Promise<void> {
    this._ownDefaultRequest = invoice;
    // A closed wallet writes nothing: the storage may already be the next wallet's.
    if (this._disposed || !this._storage || typeof this._storage.setItem !== 'function') return;
    try {
      await this._storage.setItem(getRgbOwnRequestStorageKey(this._network, this._accountNumber), invoice);
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:rememberOwnDefaultRequest');
    }
  }

  /**
   * Issues a Non-Inflationary Asset (NIA): fungible, single-issuance. It needs a free colorable output. Without one
   * the engine refuses (`isInsufficientAllocationSlots`), and that is what the caller gets: making an output is a
   * bitcoin transaction with a fee, for the user to agree to. With `makeOutput` the caller has that agreement: the
   * issue is still tried first, and only when the engine has no output is one made and the issue tried again.
   */
  async issueAssetNia(
    params: { ticker: string; name: string; precision: number; amounts: number[] },
    opts: { makeOutput?: boolean } = {}
  ): Promise<{ assetId: string; ticker: string; name: string; precision: number }> {
    const issue = async () => {
      // The asset exists once the engine answers. A failed upload is the banner's to say and to retry, not an error
      // here: an error would read as "not issued", and the second try would issue a second asset of the same name.
      const asset = await this.change(() => this.sdk().issueAssetNia(params), { upload: 'refuse-conflict' });
      return { assetId: asset.assetId, ticker: asset.ticker, name: asset.name, precision: asset.precision };
    };
    try {
      return await issue();
    } catch (e) {
      if (!opts.makeOutput || !isInsufficientAllocationSlots(e)) throw e;
    }
    // A step of its own, with its own upload: if that finds the cloud copy to be another install's, the wallet stops
    // here, before an asset is issued into a state that the cloud copy will replace.
    try {
      // Not `upTo`: that counts outputs reserved by open receive requests as available and then creates nothing.
      await this.createUtxos({ upTo: false });
    } catch (e) {
      if (isInsufficientBitcoins(e)) throw new Error('Not enough bitcoin in this wallet to make an output for the asset. Send some bitcoin to it and try again.');
      throw e;
    }
    return issue();
  }

  async pay(receiverAddress: string, amountSats: number, feeRate = RgbWallet.feeRateFor(this._network)): Promise<string> {
    assertFeeRate(feeRate);
    // The payment is ALREADY broadcast when its upload runs, so a backup failure carries the txid (see `uploadSent`):
    // callers must treat it as "sent, but not backed up" and never re-enable a confirm button.
    return this.change(() => this.payOnce(receiverAddress, amountSats, feeRate), { upload: (txid) => this.uploadSent(txid) });
  }

  /**
   * The answer to a broadcast can get lost. The payment is then on the network, the engine knows nothing of it, and
   * made again it would be a second one: a payment that failed is looked for, at once and before it is tried again,
   * until it is found or made.
   */
  private async payOnce(address: string, amountSats: number, feeRate: number): Promise<string> {
    // The rows carry no outputs: a transaction new to the wallet that takes at least the amount out is taken for the payment.
    const wentOut = (txs: BtcTransaction[], pay: FailedPay) => txs.find((tx) => !pay.known.has(tx.txid) && tx.sent - tx.received - tx.fee >= pay.amountSats);
    // The engine syncs for this list: with no connection the payment is not tried.
    const before: BtcTransaction[] = await this.sdk().listTransactions();
    const failed = this._failedPays.find((pay) => pay.address === address && pay.amountSats === amountSats);
    const trying: FailedPay = failed ?? { address, amountSats, known: new Set(before.map((tx) => tx.txid)) };
    // Found or made, it is not looked for any more, and its transaction is not that of another payment still looked for.
    const settled = (txid?: string) => {
      this._failedPays = this._failedPays.filter((pay) => pay !== trying);
      if (txid) this._failedPays.forEach((pay) => pay.known.add(txid));
    };
    if (failed && wentOut(before, failed)) {
      settled();
      throw new Error('The payment you tried before went out after all, so nothing was sent now. To pay the same amount once more, send again.');
    }
    try {
      const txid = await this.sdk().sendBtc({ address, amount: amountSats, feeRate });
      settled(txid);
      return txid;
    } catch (e) {
      // The engine says it in numbers ("needed=284209, available=284208").
      if (isInsufficientBitcoins(e)) throw new Error('Not enough bitcoin for this amount and the network fee.');
      const after: BtcTransaction[] | undefined = await this.sdk()
        .listTransactions()
        .catch(() => undefined);
      const found = after && wentOut(after, trying);
      // One that another payment still looked for could have made is not taken for this one: it is found when tried again.
      if (found && !this._failedPays.some((pay) => pay !== trying && wentOut([found], pay))) {
        settled(found.txid);
        return found.txid;
      }
      if (!failed) this._failedPays.push(trying);
      throw after ? e : new Error('The connection was lost during the payment, and it may have gone out. Look at the balance before you pay again.');
    }
  }

  /**
   * The upload of a step that sent something: a failure carries the txid, so the screens show "sent, but backup
   * failed" instead of offering to send again. Retried with backoff first: a server timeout is usually transient, and
   * restoring from a backup that predates this send permanently loses the send's change allocation. The queue is held
   * meanwhile: nothing changes the wallet, and nothing refreshes it, until this send's upload is answered.
   */
  private async uploadSent(txid: string): Promise<void> {
    const first = await this.uploadInStep();
    if (!first) return;
    rgbLog(`[rgb] critical post-broadcast backup attempt failed (retrying): ${errorMessage(first.error)}`);
    for (const delay of [2_000, 8_000, 20_000]) {
      // Another install holds the cloud copy: no retry gets past that.
      if (this.isUsedElsewhere()) break;
      await new Promise((r) => setTimeout(r, delay));
      if (!(await this.uploadInStep())) return;
      rgbLog('[rgb] critical post-broadcast backup retry failed');
    }
    // Never mutate the SDK's rejection: it can be frozen or a primitive, and the txid marker would silently vanish.
    // Throw our own error; callers detect it by `.txid` (`sentButNotBackedUp`).
    const cause = this.isUsedElsewhere() ? new RgbUsedElsewhereError() : first.error;
    const err = new Error(`Backup failed after broadcast: ${errorMessage(cause)}`) as Error & { txid: string; cause?: unknown };
    err.name = 'RgbSentNotBackedUpError';
    err.txid = txid;
    err.cause = cause;
    throw err;
  }

  /**
   * `typedInvoice` must be a full `rgb:`/`utxob:` invoice, `tokenId` is the RGB asset id, `amount` is in the asset's
   * base units. `_memo` is ignored: the RGB send API has no memo field. The asset id is always passed to the engine:
   * the React Native binding refuses a send without it, even when the invoice names the asset
   * (https://github.com/UTEXO-Protocol/rgb-sdk-rn/issues/25).
   */
  async transferToken(tokenId: string, amount: bigint, typedInvoice: string, _memo?: string, feeRate = RgbWallet.feeRateFor(this._network)): Promise<string> {
    this.assertNotUsedElsewhere();
    assertFeeRate(feeRate);
    const invoice = canonicalRgbRequest(typedInvoice);
    // The SDK takes `amount: number`: an amount above the safe-integer range fails here rather than being sent rounded.
    assert(amount <= BigInt(Number.MAX_SAFE_INTEGER), `RGB send amount ${amount} exceeds Number.MAX_SAFE_INTEGER (2^53). Reduce the amount or wait for SDK bigint support.`);
    const decoded = await this.sdk().decodeRGBInvoice({ invoice });
    const invoiceAmount = embeddedAmount(decoded);
    // The engine sends the amount it is given and never reads the one in the invoice, so the amount is always passed.
    // When the invoice names one too, they must agree.
    assert(invoiceAmount === undefined || BigInt(invoiceAmount) === amount, `RGB send amount ${amount} does not match the invoice's embedded amount ${invoiceAmount}`);
    // A request that names its asset is paid with that asset. The engines do not agree on what to do otherwise: the
    // web one sends the asset of the request, the mobile one the asset it is told. The screens refuse this before they
    // get here (`planRgbSend`); other callers get it here.
    assert(!decoded.assetId || decoded.assetId === tokenId, 'This request asks for a different asset.');
    const params: Parameters<IRgbWallet['send']>[0] = {
      invoice,
      assetId: tokenId,
      feeRate,
      amount: Number(amount),
    };
    // A witness request names a script, not an existing output: the sender creates that output and has to say how many
    // sats go into it. Without this the engine refuses with "missing witness data".
    if (`${decoded.recipientId ?? ''} ${invoice}`.includes('wvout:')) {
      params.witnessData = { amountSat: RgbWallet.WITNESS_OUTPUT_SATS };
    }
    // The transfer is handed to the receiver but not broadcast: a refresh does that once the receiver has acknowledged.
    // The send and its upload are one queue step, and no refresh runs while the queue holds anything (`canRefresh`).
    // Refused as a conflict, the wallet stops and the transfer stays unbroadcast; with any other answer it goes on.
    const sent = await this.change(
      async (made) => {
        try {
          try {
            return await this.sdk().send(params);
          } catch (e) {
            // The engine is out of free colorable outputs: make one and try once again. It pays a transfer's fee and
            // a witness request's output from colorable outputs alone, and at a fee rate where spending a small one
            // costs more than it holds it uses them all up and still refuses. So this one carries the whole cost.
            if (!isInsufficientAllocationSlots(e)) throw e;
            const size = RgbWallet.estimateSendCost(this._network, invoice, feeRate).totalSats + RgbWallet.UTXO_PREPARE_SIZE_SATS;
            // Not `upTo`, for the reason given in `issueAssetNia`.
            await this.sdk().createUtxos({ upTo: false, num: 1, size, feeRate: params.feeRate });
            // The outputs exist whatever the second try answers.
            made();
            return await this.sdk().send(params);
          }
        } catch (e) {
          // An asset transfer pays its fee in bitcoin from this same wallet: say so to someone holding only the asset.
          if (isInsufficientBitcoins(e)) {
            const need = RgbWallet.estimateSendCost(this._network, invoice, feeRate).totalSats;
            throw new Error(`Not enough bitcoin in this wallet to pay the network fee (about ${need} sats). Send some bitcoin to it and try again.`);
          }
          throw e;
        }
      },
      {
        // Critical: a recovery without this backup would have the wrong allocation map (see `uploadSent`). Refused as a
        // conflict it keeps its txid too: the cloud copy may hold the transfer (the web engine uploads on its own ahead
        // of this, and the answer can get lost), and it can then go out after a restore.
        upload: (result) => this.uploadSent(result.txid).finally(() => this.watchSendUntilBroadcast(tokenId, result.txid)),
      }
    );
    return sent.txid;
  }

  /** Where a transfer made by `transferToken` is now, from the engine's local state (no refresh is made here). */
  async getSendState(assetId: string, txid: string): Promise<RgbSendState> {
    const transfers: { txid?: string; kind?: string; status?: string }[] = await this.sdk().listTransfers(assetId);
    return sendStateOf(transfers.find((t) => t.txid === txid && t.kind === 'Send')?.status);
  }

  private static readonly SEND_WATCH_INTERVAL_MS = 10_000;
  private static readonly SEND_WATCH_ATTEMPTS = 30;
  /** After the first five minutes: once a minute, for as long as a request lives. */
  private static readonly SEND_WATCH_SLOW_INTERVAL_MS = 60_000;
  private static readonly SEND_WATCH_SLOW_ATTEMPTS = 24 * 60;

  /**
   * `send` returns with the transaction signed and handed to the receiver, not yet on the network: the engine
   * publishes it only when a later refresh sees the receiver's answer. Nothing guarantees that refresh, so keep
   * refreshing here until the transfer has left the waiting state: every ten seconds for five minutes, then once a
   * minute (a receiver whose wallet is closed answers when it is opened). Fire-and-forget: the caller has its txid.
   */
  private watchSendUntilBroadcast(assetId: string, txid: string): void {
    void (async () => {
      for (let i = 0; i < RgbWallet.SEND_WATCH_ATTEMPTS + RgbWallet.SEND_WATCH_SLOW_ATTEMPTS && !this._disposed; i++) {
        const wait = i < RgbWallet.SEND_WATCH_ATTEMPTS ? RgbWallet.SEND_WATCH_INTERVAL_MS : RgbWallet.SEND_WATCH_SLOW_INTERVAL_MS;
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (this._disposed || this.isUsedElsewhere()) return;
        try {
          // The queue holds something: next turn.
          if (!(await this.refreshIfIdle())) continue;
          const transfers = await this.sdk().listTransfers(assetId);
          const mine = transfers.find((t) => t.txid === txid);
          if (!mine || sendStateOf(mine.status) !== 'waiting_receiver') return;
        } catch (e) {
          globalThis.handleError?.(e, 'rgb-wallet.ts:watchSendUntilBroadcast');
        }
      }
    })();
  }

  /** Invoice metadata (asset, embedded amount, expiration) for the send screens. Null when it cannot be decoded. */
  async decodeInvoice(invoice: string): Promise<DecodedInvoice | null> {
    try {
      const d = await this.sdk().decodeRGBInvoice({ invoice: canonicalRgbRequest(invoice) });
      return {
        assetId: d.assetId,
        amount: embeddedAmount(d),
        expirationTimestamp: d.expirationTimestamp,
        recipientId: d.recipientId,
      };
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:decodeInvoice');
      return null;
    }
  }

  async fetchTokenBalances(): Promise<void> {
    if (this._tokensFetchInFlight) return this._tokensFetchInFlight;
    this._tokensFetchInFlight = (async () => {
      try {
        await this.sync();
        const sdk = this.sdk();
        const list = await sdk.listAssets();
        // `bfa` holds bridged assets, which is what USDT on Bitcoin is.
        const assets: AnyAsset[] = [...(list.nia ?? []), ...(list.cfa ?? []), ...(list.ifa ?? []), ...(list.bfa ?? []), ...(list.uda ?? [])];

        const chainId = AllNetworkInfos[this._network].chainId;
        // The asset calls itself "USDTBitcoin", and so can any other asset: the pinned id alone is shown as USDT, and
        // one that borrows its looks is marked (see `rgbAssetLabels`).
        const tokens: CachedTokenInfo[] = assets.map((a) => ({
          id: a.assetId,
          chainId,
          ...rgbAssetLabels(this._network, a),
          decimals: a.precision,
          balance: String(a.balance.spendable),
          pendingBalance: incomingPending(a.balance),
          logoURI: a.media?.filePath,
        }));

        this._tokens = tokens;
        this._lastTokensFetch = Date.now();
      } finally {
        this._tokensFetchInFlight = undefined;
      }
    })();
    return this._tokensFetchInFlight;
  }

  getTokenBalances(): CachedTokenInfo[] {
    return this._tokens;
  }

  /** Loads the asset list if this instance never has, for a screen that shows an asset without the BTC balance. */
  async ensureTokenBalancesLoaded(): Promise<void> {
    if (!this._lastTokensFetch) await this.fetchTokenBalances();
  }

  async getCommonTransactions(): Promise<CommonTransaction[]> {
    const sdk = this.sdk();
    await this.sync();
    // `listTransfers()` without an assetId gives transfers with no asset id, so ask per known asset and annotate each.
    const [txs, assetIds] = await Promise.all([sdk.listTransactions(), this.knownAssetIds()]);
    const perAssetTransfers = await Promise.all(assetIds.map(async (aid) => (await sdk.listTransfers(aid)).map((t) => ({ ...t, assetId: aid }) as AnnotatedTransfer)));
    const transfers: AnnotatedTransfer[] = perAssetTransfers.flat();

    const transfersByTxid = new Map<string, AnnotatedTransfer[]>();
    for (const t of transfers) {
      if (!t.txid) continue;
      const arr = transfersByTxid.get(t.txid) ?? [];
      arr.push(t);
      transfersByTxid.set(t.txid, arr);
    }

    const explorerBase = AllNetworkInfos[this._network].explorerUrl;
    const common: CommonTransaction[] = [];
    const seenTxids = new Set<string>();
    const seenTransferIds = new Set<string>();

    for (const tx of txs) {
      seenTxids.add(tx.txid);
      const netSats = tx.received - tx.sent;
      const related = transfersByTxid.get(tx.txid) ?? [];
      const tokenTransfers = this.annotatedTransfersToCommon(related);
      const hasTokens = tokenTransfers.length > 0;
      const direction: CommonTransaction['direction'] = hasTokens ? (related.some((r) => r.kind === 'Send') ? 'send' : 'receive') : netSats > 0 ? 'receive' : 'send';
      // For token transactions the on-chain BTC delta is just dust + fee, not what the user moved. `amount` stays
      // undefined so that the UI shows the token amount as the primary figure (it gates that on `!transaction.amount`).
      const sendCounterparty = direction === 'send' ? related.find((r) => r.kind === 'Send')?.recipientId : undefined;
      common.push({
        network: this._network,
        txid: tx.txid,
        timestamp: tx.confirmationTime?.timestamp ?? Math.floor(Date.now() / 1000),
        direction,
        amount: hasTokens ? undefined : Math.abs(netSats),
        fee: tx.fee,
        status: tx.confirmationTime ? 'confirmed' : 'pending',
        statusNote: !tx.confirmationTime && hasTokens ? 'Waiting for confirmation' : undefined,
        blockHeight: tx.confirmationTime?.height,
        tokenTransfers: hasTokens ? tokenTransfers : undefined,
        counterparty: sendCounterparty,
        explorerUrl: explorerBase ? `${explorerBase}/tx/${tx.txid}` : undefined,
      });
    }

    // Transfers the transaction list does not hold (yet), keyed in a namespace that cannot collide with raw txids.
    for (const t of transfers) {
      if (t.txid && seenTxids.has(t.txid)) continue;
      // A receive request is a transfer for the engine from the moment it is made. Until somebody pays it there is no
      // transaction and it is not history. Only requests: an issued asset has no transaction either and stays.
      if (!t.txid && (t.kind === 'ReceiveBlind' || t.kind === 'ReceiveWitness')) continue;
      const key = `transfer:${t.txid ?? t.invoiceString ?? `idx-${t.idx}`}`;
      if (seenTransferIds.has(key)) continue;
      seenTransferIds.add(key);
      const tokenTransfers = this.annotatedTransfersToCommon([t]);
      const direction: CommonTransaction['direction'] = t.kind === 'Send' ? 'send' : 'receive';
      // Transfer timestamps: the RN binding hands back unix SECONDS, but the core SDK types do not say the unit and
      // older test fixtures used ms, so handle both. Drop the heuristic once the SDK settles the unit:
      // https://github.com/UTEXO-Protocol/rgb-sdk-rn/issues/48
      const rawTs = t.updatedAt || t.createdAt;
      const timestamp = rawTs > 1e12 ? Math.floor(rawTs / 1000) : rawTs;
      rgbLog('[rgb][getCommonTransactions] transfer:', JSON.stringify({ idx: t.idx, kind: t.kind, status: t.status, createdAt: t.createdAt, updatedAt: t.updatedAt, resolvedTimestamp: timestamp }));
      common.push({
        network: this._network,
        txid: t.txid ?? key,
        timestamp,
        direction,
        status: transferStatusToCommon(t.status),
        statusNote: transferStatusNote(t.kind, t.status),
        tokenTransfers: tokenTransfers.length > 0 ? tokenTransfers : undefined,
        counterparty: direction === 'send' ? t.recipientId : undefined,
        explorerUrl: explorerBase && t.txid ? `${explorerBase}/tx/${t.txid}` : undefined,
      });
    }

    common.sort((a, b) => b.timestamp - a.timestamp);
    return common;
  }

  /** Asset ids known to the wallet. Fills `_tokens` first if it is empty, so that transfers have metadata to join. */
  private async knownAssetIds(): Promise<string[]> {
    if (this._tokens.length === 0) await this.fetchTokenBalances();
    return this._tokens.map((t) => t.id);
  }

  private annotatedTransfersToCommon(list: AnnotatedTransfer[]): CommonTokenTransfer[] {
    const out: CommonTokenTransfer[] = [];
    for (const t of list) {
      const metadata = t.assetId ? this._tokens.find((m) => m.id === t.assetId) : undefined;
      // For `Send` transfers `assignments[]` is the sender's *change*, not the amount transferred: that is on
      // `requestedAssignment` (set from the invoice). For Receive/Issuance `assignments[]` is the inbound amount.
      const sourceAssignments = t.kind === 'Send' && t.requestedAssignment ? [t.requestedAssignment] : (t.assignments ?? []);
      for (const a of sourceAssignments) {
        // An assignment in another shape is skipped: an older iOS binding emitted `{Fungible: 100}` with no `type`
        // (https://github.com/UTEXO-Protocol/rgb-sdk-rn/issues/28).
        if (a.type !== 'Fungible' && a.type !== 'NonFungible') continue;
        out.push({
          tokenId: t.assetId ?? '',
          amount: a.amount === undefined ? undefined : Number(a.amount),
          decimals: metadata?.decimals ?? 0,
          name: metadata?.name,
          symbol: metadata?.symbol,
          address: t.recipientId,
          logoURI: metadata?.logoURI,
        });
      }
    }
    return out;
  }

  private async defaultFeeRate(): Promise<number> {
    return RgbWallet.feeRateFor(this._network);
  }

  /** sat/vB of what the wallet does on its own (outputs for assets), and of a send while no estimate is known. */
  static feeRateFor(network: Networks): number {
    return network === NETWORK_RGB_TESTNET ? 1 : 5;
  }

  /**
   * The rates a send is offered, as the engine's indexer estimates them for the block targets of the Bitcoin screens.
   * Whole sat/vB, never rising from fast to slow.
   */
  async feeRates(): Promise<RgbFeeRates> {
    const rate = async (blocks: number): Promise<number | undefined> => {
      try {
        // A bare number or `{ <blocks>: rate, … }`, depending on the indexer (see `prepareWallet`).
        const raw = await this.sdk().estimateFeeRate(blocks);
        const feeRate = Math.ceil(typeof raw === 'number' ? raw : Number(raw[blocks] ?? NaN));
        if (Number.isFinite(feeRate) && feeRate >= 1) return feeRate;
      } catch (e) {
        rgbLog(`[rgb] no fee estimate for ${blocks} blocks: ${errorMessage(e)}`);
      }
    };
    const [inOne, in18, in144] = [await rate(1), await rate(18), await rate(144)];
    // A target without an estimate takes the faster one's (too much fee rather than a transaction that waits: there
    // is no raising it later); the fastest takes a slower one's, and with none at all the rate is the fixed one.
    const fast = inOne ?? in18 ?? in144 ?? RgbWallet.feeRateFor(this._network);
    const medium = Math.min(fast, in18 ?? fast);
    const slow = Math.min(medium, in144 ?? medium);
    return { fast, medium, slow };
  }

  /**
   * What a send will cost in BTC, for the confirm screen. An estimate: the engine builds and signs the transaction in
   * one call, and its "begin" form reserves inputs, so no exact fee can be asked for. The fee rate is the one the send
   * uses, the size a typical one. A witness request ("wvout") has the sender fund the asset's output: part of the cost.
   */
  static estimateSendCost(network: Networks, to: string, feeRate = RgbWallet.feeRateFor(network)): { feeSats: number; witnessOutputSats: number; totalSats: number } {
    const isAssetTransfer = isRgbRequest(to);
    const witnessOutputSats = isAssetTransfer && to.includes('wvout:') ? RgbWallet.WITNESS_OUTPUT_SATS : 0;
    const feeSats = feeRate * (isAssetTransfer ? RgbWallet.ASSET_TRANSFER_VBYTES : RgbWallet.BTC_SEND_VBYTES);
    return { feeSats, witnessOutputSats, totalSats: feeSats + witnessOutputSats };
  }

  /**
   * The most bitcoin one send can carry, for "max" and for refusing an amount that leaves nothing for the fee. A send
   * of everything spends every plain output into one output, so its fee grows with their number. One vB more per input
   * than the engine was seen to charge: a sat too few makes it refuse the send, a sat too many goes to the fee. Never
   * below the typical fee, so that "max" of a wallet with one output and the fee shown for it add up to the balance.
   */
  static maxBtcSend(network: Networks, spendableSats: number, plainOutputs: number, feeRate = RgbWallet.feeRateFor(network)): number {
    const feeSats = feeRate * Math.max(RgbWallet.BTC_SEND_VBYTES, RgbWallet.BTC_SEND_BASE_VBYTES + (RgbWallet.BTC_SEND_INPUT_VBYTES + 1) * plainOutputs);
    const max = spendableSats - feeSats;
    return max >= RgbWallet.DUST_SATS ? max : 0;
  }

  /**
   * An estimate (the engine picks the inputs) of the fee of a bitcoin send, for the confirm screen: the largest plain
   * outputs first until they cover the amount and its fee; a rest too small to come back as change goes to the fee.
   */
  static btcSendFee(network: Networks, amountSats: number, plainOutputSats: number[], feeRate = RgbWallet.feeRateFor(network)): number {
    let inputSats = 0;
    for (const [index, sats] of [...plainOutputSats].sort((a, b) => b - a).entries()) {
      inputSats += sats;
      const feeSats = feeRate * (RgbWallet.BTC_SEND_BASE_VBYTES + RgbWallet.BTC_SEND_INPUT_VBYTES * (index + 1));
      const rest = inputSats - amountSats - feeSats;
      if (rest < 0) continue;
      const changeFeeSats = feeRate * RgbWallet.BTC_SEND_CHANGE_VBYTES;
      return rest - changeFeeSats >= RgbWallet.DUST_SATS ? feeSats + changeFeeSats : feeSats + rest;
    }
    // The wallet cannot pay this amount: the send is refused before it matters.
    return feeRate * RgbWallet.BTC_SEND_VBYTES;
  }

  async maxBtcSendSats(feeRate?: number): Promise<number> {
    const spendable = await this.getOffchainBalance();
    return RgbWallet.maxBtcSend(this._network, spendable, (await this.plainOutputSats()).length, feeRate);
  }

  async btcSendFeeSats(amountSats: number, feeRate?: number): Promise<number> {
    return RgbWallet.btcSendFee(this._network, amountSats, await this.plainOutputSats(), feeRate);
  }

  /** The outputs a bitcoin send can spend: the ones not kept for assets. */
  private async plainOutputSats(): Promise<number[]> {
    const unspents = await this.sdk().listUnspents();
    return unspents.filter((u) => !u.utxo.colorable).map((u) => Number(u.utxo.btcAmount));
  }

  /**
   * One queue for everything that changes the engine's state or uploads it. A step is a change together with the
   * upload that carries it, and nothing else runs between the two: an upload holds exactly the changes made before it,
   * and a wallet stopped by one step is seen by the next when it starts. See .agents/rgb.md for the ledger.
   * Never await a queued method (`change`, `retryBackup`, `refreshIfIdle`, the public ones built on them) from inside
   * a step: it would wait for itself.
   */
  private _queue: Promise<unknown> = Promise.resolve();
  /** Steps waiting or running. */
  private _queued = 0;
  private exclusive<T>(step: () => Promise<T>, opts: { startWithin?: number } = {}): Promise<T> {
    this._queued += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let givenUp = false;
    const turn = async () => {
      clearTimeout(timer);
      // The caller was told it was not done: it is not done later either.
      if (givenUp) throw new RgbWalletBusyError();
      return step();
    };
    const next = this._queue.then(turn, turn).finally(() => {
      this._queued -= 1;
    });
    this._queue = next.catch(() => {});
    if (opts.startWithin === undefined) return next;
    const gaveUp = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        givenUp = true;
        reject(new RgbWalletBusyError());
      }, opts.startWithin);
    });
    return Promise.race([next, gaveUp]);
  }

  /** Closed while something waited (a wipe, or a backup file put in its place): the storage may be the next wallet's by now. */
  private assertNotClosed(): void {
    if (this._disposed) throw new Error('The RGB wallet was closed.');
  }

  /** At the start of a step that changes the wallet. */
  private assertCanChange(): void {
    this.assertNotClosed();
    this.assertNotUsedElsewhere();
  }

  /**
   * A step that changes the engine: refused on a stopped wallet, then the change, then its upload. What a failed
   * upload does to the caller:
   *  - 'quiet' (default): nothing. The ledger and the banner have it.
   *  - 'refuse-conflict': as 'quiet', but an upload refused as a conflict throws: the cloud copy that will replace
   *    this state may not know the change.
   *  - 'required': any failed upload throws. Only for a change that is harmless if made again (a receive request).
   *  - a function: the step's own upload, for sends (see `uploadSent`).
   * `changed` says whether the engine's answer means anything changed. `already` looks first for an answer that needs
   * no change at all: given as it is, with nothing counted, so neither the ledger nor the notice moves. `mutate` calls
   * `made()` when part of it is done and the rest can still fail: that part then stays counted and is uploaded.
   * `shownWhenMade`: the notice is told of the count only once the engine has answered. For what the wallet asks on
   * its own and mostly for nothing (the top-up of outputs), never for what the user started: if the engine does not
   * answer after a payment went out, the count is all that says the cloud copy is behind.
   * A change that cannot start within `CHANGE_START_WAIT_MS` is refused and never made (`RgbWalletBusyError`).
   */
  private change<T>(
    mutate: (made: () => void) => Promise<T>,
    opts: {
      upload?: 'quiet' | 'refuse-conflict' | 'required' | ((result: T) => Promise<void>);
      changed?: (result: T) => boolean;
      already?: () => Promise<T | undefined>;
      shownWhenMade?: boolean;
    } = {}
  ): Promise<T> {
    const upload = opts.upload ?? 'quiet';
    return this.exclusive(
      async () => {
        this.assertCanChange();
        const already = await opts.already?.();
        if (already !== undefined) return already;
        // Counted before it is made: an app killed between a change and its upload still opens with the warning.
        this._pendingMutationsSinceBackup += 1;
        this._countedAhead = opts.shownWhenMade === true;
        await this.persistBackupState();
        const uncount = async () => {
          this._pendingMutationsSinceBackup = Math.max(0, this._pendingMutationsSinceBackup - 1);
          await this.persistBackupState();
        };
        let result: T;
        let partlyMade = false;
        try {
          try {
            result = await mutate(() => {
              partlyMade = true;
            });
          } finally {
            // Answered: what stays counted from here is a change, and what is not is taken off before anyone reads.
            this._countedAhead = false;
          }
        } catch (e) {
          if (partlyMade) await this.uploadInStep();
          else await uncount();
          throw e;
        }
        if (opts.changed && !opts.changed(result)) {
          await uncount();
          return result;
        }
        if (typeof upload === 'function') {
          await upload(result);
          return result;
        }
        const failed = await this.uploadInStep();
        if (failed?.kind === 'conflict' && upload !== 'quiet') throw new RgbUsedElsewhereError();
        // The caller asked for the result only with its backup (see `runChange`).
        if (failed && upload === 'required') throw new Error('The wallet could not back this up, so it was not handed out. Try again when the backup works.');
        return result;
      },
      { startWithin: RgbWallet.CHANGE_START_WAIT_MS }
    );
  }

  /**
   * A change made through the raw engine handle (see `sdk()`), as a queue step with its upload. A conflict throws;
   * with `'required'` any failed upload throws: for a result that goes to someone who does not see the backup notice.
   */
  runChange<T>(action: () => Promise<T>, upload: 'refuse-conflict' | 'required' = 'refuse-conflict'): Promise<T> {
    return this.change(action, { upload });
  }

  /**
   * A call through the raw engine handle that refreshes: on its own turn, not on a stopped wallet. The engine refreshes
   * inside the call, where the wallet cannot see what moved, so the wallet refreshes first and uploads what that moved.
   */
  runRefresh<T>(action: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      this.assertCanChange();
      if (await this.refreshInStep()) {
        const failed = await this.uploadInStep();
        if (failed?.kind === 'conflict') throw new RgbUsedElsewhereError();
      }
      return action();
    });
  }

  /**
   * For what replaces the engine's state from outside the wallet (importing a backup file): on its own turn in the
   * queue, and the wallet is closed after it, so nothing waiting behind it runs on the engine that is gone.
   */
  runAndClose<T>(action: () => Promise<T>): Promise<T> {
    return this.exclusive(
      async () => {
        this.assertNotClosed();
        try {
          return await action();
        } finally {
          await this.forgetReceiveAddress();
          this.dispose();
        }
      },
      { startWithin: RgbWallet.CHANGE_START_WAIT_MS }
    );
  }

  /** Inside a step: one upload. Returns what went wrong, if anything did. */
  private async uploadInStep(): Promise<{ kind: RgbBackupErrorKind; error: unknown } | undefined> {
    const coveredMutations = this._pendingMutationsSinceBackup;
    try {
      await this.sdk().vssBackup();
      await this.recordUploaded(coveredMutations);
      return undefined;
    } catch (e) {
      const kind = await this.recordUploadFailed(e);
      globalThis.handleError?.(e, 'rgb-wallet.ts:vssBackup');
      return { kind, error: e };
    }
  }

  /** The ledger after a taken upload: it covers the mutations that existed when it started; later ones stay pending. */
  private async recordUploaded(coveredMutations: number): Promise<void> {
    this._uploadsTaken += 1;
    this._pendingMutationsSinceBackup = Math.max(0, this._pendingMutationsSinceBackup - coveredMutations);
    this._lastBackupAt = Date.now();
    this._lastBackupError = null;
    // Taken only over the version this install knows: the copy is ours, also when that could not be asked at the start.
    if (!this._cloudCopyChecked) {
      this._cloudCopyChecked = true;
      this.schedulePrepareWallet();
    }
    await this.persistBackupState();
    await this.markRgbInitialized();
  }

  /** The ledger after an upload that failed. */
  private async recordUploadFailed(e: unknown): Promise<RgbBackupErrorKind> {
    const kind = classifyBackupError(e);
    this._lastBackupError = { kind, at: Date.now(), message: errorMessage(e) };
    await this.persistBackupState();
    return kind;
  }

  /**
   * Snapshot of the backup ledger for the UI hook. It equals the stored state (the ledger changes only inside queue
   * steps), except that a count made with `shownWhenMade` is in this one only once the engine has answered.
   */
  getBackupStatus(): RgbBackupPersistedState {
    return {
      pendingMutations: this._pendingMutationsSinceBackup - (this._countedAhead ? 1 : 0),
      lastBackupAt: this._lastBackupAt,
      lastBackupError: this._lastBackupError,
    };
  }

  /** Re-attempt a backup outside any specific mutation. Used by the "Retry backup" CTA in the warning banner. */
  async retryBackup(): Promise<boolean> {
    if (!this._sdkWallet || this.isUsedElsewhere()) return false;
    return this.exclusive(async () => {
      // A step ahead of this one found the conflict, or lost the engine.
      if (this._disposed || !this._sdkWallet || this.isUsedElsewhere()) return false;
      return !(await this.uploadInStep());
    });
  }

  // ── Persistence helpers for the backup ledger + the "initialized" flag. ──
  // Best-effort by design: a broken storage layer, or a test's `init({} as any)`, must not crash wallet init.

  private async hasInitializedBefore(): Promise<boolean> {
    if (!this._storage || typeof this._storage.getItem !== 'function') return false;
    try {
      const v = await this._storage.getItem(getRgbInitializedStorageKey(this._network));
      return v === 'true';
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:hasInitializedBefore');
      return false;
    }
  }

  private async markRgbInitialized(): Promise<void> {
    if (this._disposed || !this._storage || typeof this._storage.setItem !== 'function') return;
    try {
      await this._storage.setItem(getRgbInitializedStorageKey(this._network), 'true');
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:markRgbInitialized');
    }
  }

  private async loadBackupState(): Promise<void> {
    if (!this._storage || typeof this._storage.getItem !== 'function') return;
    try {
      const raw = await this._storage.getItem(getRgbBackupStateStorageKey(this._network, this._accountNumber));
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<RgbBackupPersistedState>;
      if (typeof parsed.pendingMutations === 'number') this._pendingMutationsSinceBackup = parsed.pendingMutations;
      if (parsed.lastBackupAt === null || typeof parsed.lastBackupAt === 'number') this._lastBackupAt = parsed.lastBackupAt;
      if (parsed.lastBackupError === null || (parsed.lastBackupError && typeof parsed.lastBackupError === 'object')) this._lastBackupError = parsed.lastBackupError ?? null;
    } catch (e) {
      // Corrupt persisted state must not brick init: start from a clean ledger, the next mutation re-establishes it.
      globalThis.handleError?.(e, 'rgb-wallet.ts:loadBackupState');
    }
  }

  private async persistBackupState(): Promise<void> {
    // A closed wallet writes nothing: a wipe closes wallets first, and the storage may already be the next wallet's.
    if (this._disposed || !this._storage || typeof this._storage.setItem !== 'function') return;
    const state: RgbBackupPersistedState = {
      pendingMutations: this._pendingMutationsSinceBackup,
      lastBackupAt: this._lastBackupAt,
      lastBackupError: this._lastBackupError,
    };
    try {
      await this._storage.setItem(getRgbBackupStateStorageKey(this._network, this._accountNumber), JSON.stringify(state));
    } catch (e) {
      globalThis.handleError?.(e, 'rgb-wallet.ts:persistBackupState');
    }
  }

  /**
   * An RGB payment request, by its shape only (the engine decodes it at send time), or a bitcoin address of this
   * wallet's chain, of whatever kind the receiver has. An address of the other chain is not valid here.
   */
  static isAddressValid(input: string, network: Networks): boolean {
    const s = input.trim();
    if (!s) return false;
    // RGB invoices: the scheme prefix plus a reasonably long payload. The permissive payload check is intentional.
    if (/^rgb:\S{10,}$/i.test(s)) return true;
    if (/^utxob:\S{10,}$/i.test(s)) return true;
    try {
      // Signet, the test network's chain, writes its addresses as testnet does.
      bitcoin.address.toOutputScript(s, network === NETWORK_RGB ? bitcoin.networks.bitcoin : bitcoin.networks.testnet);
      return true;
    } catch {
      return false;
    }
  }

  isAddressValid(input: string): boolean {
    return RgbWallet.isAddressValid(input, this._network);
  }
}

function isInsufficientBitcoins(e: unknown): boolean {
  const err = e as { code?: string; message?: string; cause?: { code?: string } } | undefined;
  // Where each engine keeps the code: see `hasEngineCode`.
  if ([err?.code, err?.cause?.code].some((code) => typeof code === 'string' && code.endsWith('InsufficientBitcoins'))) return true;
  return /InsufficientBitcoins|insufficient bitcoin/i.test(String(err?.message ?? e));
}

/**
 * Whether an engine error carries a code that ends as given. The web engine names the error; the React Native bridge
 * has codes of its own and keeps the engine's one in the cause (`RGB_LIB_InvalidIndexer`).
 */
function hasEngineCode(e: unknown, ending: string): boolean {
  const err = e as { code?: string; cause?: { code?: string } } | undefined;
  return [err?.code, err?.cause?.code].some((code) => typeof code === 'string' && code.endsWith(ending));
}

/**
 * The engine did not get through to its bitcoin indexer (the web engine says so with a debug dump and a stack trace).
 * An answer of the indexer about a request (a transaction it rejects) is not that, unless the answer sends the wallet
 * away (429) or the server is broken (5xx).
 */
function isIndexerUnreachable(e: unknown): boolean {
  const err = e as { message?: string } | undefined;
  const text = String(err?.message ?? e ?? '');
  if (!hasEngineCode(e, 'Indexer') && !/invalid indexer|indexer error|esplora/i.test(text)) return false;
  const status = /status:\s*(\d{3})/.exec(text)?.[1];
  return !status || status === '429' || status.startsWith('5');
}

/**
 * The engine has no free colorable output for what was asked: rgb-lib's `InsufficientAllocationSlots`. Each engine
 * says it its own way: the iOS bridge names the error in the message, the Android one only in the cause's `code`
 * (its own code is "INSUFFICIENT_FUNDS"), the web one in a sentence of its own ("Insufficient allocations").
 */
export function isInsufficientAllocationSlots(e: unknown): boolean {
  if (hasEngineCode(e, 'InsufficientAllocationSlots')) return true;
  return /InsufficientAllocationSlots|insufficient.*allocation/i.test(String((e as { message?: string } | undefined)?.message ?? e));
}

/** Classify a backup failure: 'conflict' stops the wallet, 'network' has a text of its own. */
function classifyBackupError(e: unknown): RgbBackupErrorKind {
  if (!e) return 'unknown';
  const err = e as { code?: string; name?: string; message?: string; statusCode?: number; status?: number };
  const text = typeof err.message === 'string' ? err.message : String(e);
  // The server holds a version this install did not upload or restore. The mobile engine has a code for it; the web
  // engine passes rgb-lib's `BackupStoreVersionConflict` through.
  if (err.code === 'VSS_VERSION_CONFLICT' || /BackupStoreVersionConflict|version conflict/i.test(text)) return 'conflict';
  if (err.code === 'NetworkError' || err.name === 'NetworkError') return 'network';
  // Engine error codes of the L1 engines (rgb-sdk-rn / rgb-sdk-web).
  if (err.code === 'VSS_NETWORK') return 'network';
  if (err.code === 'VSS_AUTH') return 'auth';
  if (/network|fetch|timeout|connection|reachable|enotfound|econn/i.test(text)) return 'network';
  if (err.statusCode === 401 || err.statusCode === 403 || err.status === 401 || err.status === 403) return 'auth';
  if (/unauthor|forbidden|invalid\s+(?:token|credential)|signature/i.test(text)) return 'auth';
  return 'unknown';
}

// The engine takes a whole number, and refuses one below 1 only after the confirm.
function assertFeeRate(feeRate: number): void {
  assert(Number.isInteger(feeRate) && feeRate >= 1, 'The fee rate must be a whole number of sat/vB, 1 or more');
}

function errorMessage(e: unknown): string {
  if (!e) return 'unknown';
  const err = e as { message?: string };
  if (typeof err.message === 'string' && err.message) return err.message;
  return String(e);
}

/** Whether the engine's refresh moved a transfer to another state. One that failed to refresh did not move. */
function refreshMovedTransfers(result: Awaited<ReturnType<IRgbWallet['refresh']>>): boolean {
  return Object.values(result?.transfers ?? {}).some((transfer) => transfer?.updatedStatus != null);
}

/** Best-effort dispose. Tolerates partial/test mocks that don't implement it. */
async function disposeQuiet(w: IRgbWallet): Promise<void> {
  try {
    const r = (w as { dispose?: () => unknown | Promise<unknown> }).dispose?.();
    if (r && typeof (r as Promise<unknown>).then === 'function') await r;
  } catch {
    // ignore
  }
}

function isVssBackupMissing(e: unknown): boolean {
  // Only "the server has no backup for this mnemonic", or "the backup we have is unreadable", is an expected path into
  // creating a new wallet. Every other error rethrows, so a real remote backup is never overwritten with empty state.
  // "Missing" by SDK: a code (RN), a non-Error object with only a `toString()` (web), a NotFoundError or 404 (HTTP).
  // "Unreadable" is a bincode/parse error on a backup an older SDK wrote. Treated as missing, so that the next mutation
  // rewrites the backup. Accepted risk: a transient decoder bug could discard a good remote backup on first unlock,
  // but the alternative is a permanent boot loop with no recovery path.
  // "VSS backup not configured" / "VSS not initialized" is the web SDK's answer to `vssBackupInfo()` on a wallet that
  // has not run `restoreFromVss` first, which is the candidate of `acquireFreshWalletAfterProbe`: no probe, so the
  // restore's verdict ("missing") stands. Tracked upstream: https://github.com/UTEXO-Protocol/rgb-sdk-web/issues/6
  // and https://github.com/UTEXO-Protocol/rgb-sdk-rn/issues/20
  if (!e) return false;
  const err = e as { name?: string; message?: string; statusCode?: number; status?: number; code?: string };
  if (err.code === 'VssBackupNotFound') return true;
  if (err.name === 'NotFoundError') return true;
  if (err.statusCode === 404 || err.status === 404) return true;
  const text = typeof err.message === 'string' ? err.message : String(e);
  if (/VssBackupNotFound|backup\s*not\s*found|backup\s+(does\s+not\s+exist|missing)/i.test(text)) return true;
  if (/VSS\s+backup\s+not\s+configured|VSS\s+not\s+initialized/i.test(text)) return true;
  if (/bincode error while reading entry|failed to fill whole buffer/i.test(text)) return true;
  return false;
}

/**
 * What belongs to the wallet but cannot be spent yet: accepted transfers waiting for their confirmation, and the
 * change of our own sends on its way back. It is what `future`, the balance once all settles, holds above `spendable`.
 */
function incomingPending(balance: { future: number; spendable: number }): string | undefined {
  const pending = BigInt(balance.future) - BigInt(balance.spendable);
  return pending > 0n ? pending.toString() : undefined;
}

/**
 * The amount a request asks for, if it asks for one. A request that names an asset but leaves the amount open decodes
 * to amount 0, not to no amount: 0 must not be read as a fixed amount.
 */
function embeddedAmount(decoded: { assignment?: { amount?: unknown } }): number | undefined {
  // A number up to rgb-sdk-core beta.12, a bigint since beta.13.
  const raw = decoded.assignment?.amount;
  const amount = typeof raw === 'bigint' ? Number(raw) : raw;
  return typeof amount === 'number' && amount > 0 ? amount : undefined;
}

/** Where a transfer we sent is: see RgbWallet.getSendState. */
export type RgbSendState = 'waiting_receiver' | 'broadcast' | 'confirmed' | 'failed' | 'unknown';

function sendStateOf(status: string | undefined): RgbSendState {
  switch (status) {
    case 'Initiated':
    case 'WaitingCounterparty':
    case 'WaitingSafeHeight':
    case 'WaitingBroadcast':
      return 'waiting_receiver';
    case 'WaitingConfirmations':
      return 'broadcast';
    case 'Settled':
      return 'confirmed';
    case 'Failed':
      return 'failed';
    default:
      return 'unknown';
  }
}

/** A line for the history row that says what a pending transfer waits for. */
function transferStatusNote(kind: string | undefined, status: string): string | undefined {
  if (status === 'WaitingConfirmations') return 'Waiting for confirmation';
  if (kind === 'Send' && sendStateOf(status) === 'waiting_receiver') return 'Waiting for the receiver';
  return undefined;
}

function transferStatusToCommon(status: string): CommonTransaction['status'] {
  switch (status) {
    case 'Settled':
      return 'confirmed';
    case 'Failed':
      return 'failed';
    case 'WaitingCounterparty':
    case 'WaitingConfirmations':
    default:
      return 'pending';
  }
}
