import { sha256 } from '@noble/hashes/sha256';
import { UTEXOWallet } from '@utexo/rgb-sdk';
import { accountXpubsFromMnemonic, isEngineError } from '@utexo/rgb-sdk-core';
import { RgbLibRn, restoreBackupFromFile } from '@utexo/rgb-sdk-rn';
import { Directory, File, Paths } from 'expo-file-system';

import { rgbBackupPassword } from '@shared/modules/rgb-backup-password';
import { proxyRgbFacade } from '@shared/modules/rgb-facade-proxy';
import { RGB_EVM_RPC_URLS, RGB_TESTNET_ENGINE_NETWORK, RGB_TESTNET_PROXY, RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-testnet-endpoints';
import type { IRgbAdapter, IRgbAdapterCreateParams, IRgbWallet, RgbNetwork } from '@shared/types/rgb-adapter';

const RGB_DATA_ROOT = 'rgb';
// The L1 engine (rgb-lib) refuses a directory that holds another profile's
// data, so it gets its own subtree next to whatever the retired RLN node left
// under `rgb/<network>/`. `wipeAllRgbData` removes the whole root.
const RGB_ENGINE_DIR = 'l1';

/**
 * Debug tracing for the RGB integration. Prints only in dev builds so
 * invoices and allocation dumps never reach production logs; errors still go
 * through `globalThis.handleError`.
 */
function rgbLog(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  if ((globalThis as { __DEV__?: boolean }).__DEV__) console.log(...args);
}

function toEngineNetwork(network: RgbNetwork): typeof RGB_TESTNET_ENGINE_NETWORK | 'mainnet' {
  return network === 'testnet' ? RGB_TESTNET_ENGINE_NETWORK : 'mainnet';
}

/**
 * Cloud backup (VSS) server, `null` = off. The engine's own default is a dev
 * server on every network, mainnet included, so it is never left implicit:
 * testnet uses that dev server, mainnet has no cloud backup until UTEXO runs
 * a production one.
 */
function vssUrlFor(params: IRgbAdapterCreateParams): string | null {
  return params.vssServerUrl ?? (params.network === 'testnet' ? RGB_TESTNET_VSS_URL : null);
}

/** Connection settings the SDK defaults get wrong or cannot know. */
function engineEndpoints(network: RgbNetwork) {
  return network === 'testnet' ? { proxyEndpoint: RGB_TESTNET_PROXY, evmRpcUrls: RGB_EVM_RPC_URLS } : { evmRpcUrls: RGB_EVM_RPC_URLS };
}

function hex(bytes: Uint8Array, length = bytes.length): string {
  let out = '';
  for (let i = 0; i < length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function mnemonicFingerprint(mnemonic: string): string {
  return hex(sha256(new TextEncoder().encode(mnemonic)), 8);
}

/** sha256 of the RGB (colored) account xpub — public, deterministic per seed. */
async function accountIdFor(mnemonic: string, network: RgbNetwork): Promise<string> {
  const xpubs = await accountXpubsFromMnemonic(toEngineNetwork(network), mnemonic);
  return hex(sha256(new TextEncoder().encode(xpubs.account_xpub_colored)));
}

function dataDirFor(mnemonic: string, network: RgbNetwork): Directory {
  const root = new Directory(Paths.document, RGB_DATA_ROOT, RGB_ENGINE_DIR, toEngineNetwork(network), mnemonicFingerprint(mnemonic));
  if (!root.exists) root.create({ intermediates: true });
  return root;
}

function dataDirSdkPath(dir: Directory): string {
  return dir.uri.replace(/^file:\/\//, '').replace(/\/$/, '');
}

const NOOP_VSS_BACKUP_INFO = { backupExists: false, backupRequired: false, serverVersion: null };

// Mirrors VSS_UNAVAILABLE in shared/class/wallets/rgb-wallet.ts (not imported —
// the adapter deliberately has no dependency on the wallet class). tryBackup
// classifies this as 'unavailable': the ledger records it (banner shows "No
// cloud backup yet") but critical paths don't throw for it.
function vssUnavailableError(): Error {
  const e = new Error('Cloud backup is not available: no VSS server is configured for this network');
  e.name = 'VssUnavailable';
  return e;
}

/**
 * The shared wallet still speaks the older `IRgbWallet` names (the extension
 * adapter implements them natively). Map the few that differ on the
 * `UTEXOWallet` facade; everything else passes straight through, including
 * facade-only members the WebRGB provider reads.
 *
 * Cloud backup: the engine uploads nothing on its own, the shared wallet
 * calls `vssBackup()` after each mutation. Its identity and password are
 * derived from the mnemonic, so configure/disable have nothing to do. With
 * VSS off the calls report "unavailable" rather than pretending.
 */
function adapt(wallet: UTEXOWallet<RgbLibRn>, accountId: string, vssOn: boolean): IRgbWallet {
  return proxyRgbFacade(wallet, {
    send: (params: Parameters<typeof wallet.onchainSend>[0]) => wallet.onchainSend(params),
    estimateFeeRate: async (blocks: number) => (await wallet.estimateFeeRate(blocks)).feeRate,
    // Stable public id for dApp sessions (WalletConnect account). The
    // engine's own identity id is per-installation, so it can't be used.
    getAccountId: () => accountId,
    vssBackup: async () => {
      if (!vssOn) throw vssUnavailableError();
      return wallet.backupToVss();
    },
    vssBackupInfo: async () => (vssOn ? wallet.getVssBackupInfo() : NOOP_VSS_BACKUP_INFO),
    configureVssBackup: async () => {},
    disableVssAutoBackup: async () => {},
    getDefaultVssConfig: async () => null,
  });
}

// One engine per (mnemonic, network): rgb-lib locks its directory while a
// session is open, so a second open of the same wallet in this process would
// fail with WALLET_STORAGE_IN_USE. Promises are cached so concurrent callers
// share the same init.
const walletByKey = new Map<string, Promise<IRgbWallet>>();

const walletKey = (mnemonic: string, network: RgbNetwork) => `${network}:${mnemonicFingerprint(mnemonic)}`;

/**
 * Write an encrypted backup of the wallet's RGB state to the cache dir and
 * return its uri (for the share sheet). Interim recovery path until the
 * engine supports cloud backup: without this file, a lost device loses the
 * RGB assets even though the seed is known.
 */
export async function exportRgbBackupFile(mnemonic: string, network: RgbNetwork): Promise<string> {
  const wallet = (await globalThis.rgbAdapter.createWallet({ mnemonic, network })) as unknown as { exportBackupToFile(p: { filePath: string; password: string }): Promise<unknown> };
  const file = new File(Paths.cache, `layerz-rgb-${network}-${mnemonicFingerprint(mnemonic)}.rgbbackup`);
  if (file.exists) file.delete();
  await wallet.exportBackupToFile({ filePath: file.uri.replace(/^file:\/\//, ''), password: rgbBackupPassword(mnemonic, network) });
  return file.uri;
}

/**
 * Replace the wallet's local RGB state with a backup file made by
 * `exportRgbBackupFile` for the SAME seed and network. The current state is
 * moved aside and only dropped once the restored wallet has actually opened;
 * any failure puts it back. Caller must relaunch the app afterwards: live
 * RgbWallet instances still hold the disposed engine.
 */
export async function importRgbBackupFile(mnemonic: string, network: RgbNetwork, fileUri: string): Promise<void> {
  const key = walletKey(mnemonic, network);
  const open = walletByKey.get(key);
  walletByKey.delete(key);
  if (open) await (await open).dispose();

  const live = dataDirFor(mnemonic, network);
  const parent = live.parentDirectory;
  const name = live.name;
  const aside = new Directory(parent, `${name}.pre-import`);
  if (aside.exists) aside.delete();
  // expo-file-system's move() is async (only moveSync is not): un-awaited, the
  // restore below could race it and the rollback would delete live state.
  await live.move(aside);
  try {
    const fresh = dataDirFor(mnemonic, network);
    await restoreBackupFromFile({ filePath: fileUri.replace(/^file:\/\//, ''), password: rgbBackupPassword(mnemonic, network), dataDir: dataDirSdkPath(fresh) });
    // Prove the restored state opens before giving up the old one.
    await globalThis.rgbAdapter.createWallet({ mnemonic, network });
  } catch (e) {
    const failed = walletByKey.get(key);
    walletByKey.delete(key);
    if (failed) await failed.then((w) => w.dispose()).catch(() => {});
    const broken = new Directory(parent, name);
    if (broken.exists) broken.delete();
    await new Directory(parent, `${name}.pre-import`).move(new Directory(parent, name));
    throw e;
  }
  new Directory(parent, `${name}.pre-import`).delete();
}

async function openEngine(params: IRgbAdapterCreateParams): Promise<UTEXOWallet<RgbLibRn>> {
  const dir = dataDirFor(params.mnemonic, params.network);
  rgbLog('[rgb-adapter] opening RGB_L1 wallet at', dir.uri);
  const engine = new RgbLibRn({ network: toEngineNetwork(params.network), storageDirPath: dataDirSdkPath(dir), vssUrl: vssUrlFor(params), ...engineEndpoints(params.network) }, params.mnemonic);
  const wallet = new UTEXOWallet({ engine });
  await wallet.init();
  return wallet;
}

class RgbAdapter implements IRgbAdapter {
  readonly capabilities = { lightning: false };

  private cached(params: IRgbAdapterCreateParams, open: () => Promise<IRgbWallet>): Promise<IRgbWallet> {
    const key = walletKey(params.mnemonic, params.network);
    const cached = walletByKey.get(key);
    if (cached) return cached;
    const created = open();
    walletByKey.set(key, created);
    // A failed open must not poison the cache — the next call retries.
    created.catch(() => {
      if (walletByKey.get(key) === created) walletByKey.delete(key);
    });
    return created;
  }

  createWallet(params: IRgbAdapterCreateParams): Promise<IRgbWallet> {
    return this.cached(params, async () => adapt(await openEngine(params), await accountIdFor(params.mnemonic, params.network), vssUrlFor(params) !== null));
  }

  /**
   * Open the wallet, pulling the cloud copy in when this install has no local
   * RGB state yet. A wallet that already has local data is returned as is:
   * the engine refuses to overwrite it, and local state is the newer one. An
   * already open wallet is returned from the cache for the same reason.
   *
   * When there is nothing to restore this throws a "backup not found" error
   * rather than returning the empty wallet: the shared RgbWallet then decides
   * between "first creation" and "the backup vanished" (see its init()).
   *
   * Without a VSS server there is nothing to restore from: same as create.
   */
  restoreFromVss(params: IRgbAdapterCreateParams): Promise<IRgbWallet> {
    if (vssUrlFor(params) === null) return this.createWallet(params);
    return this.cached(params, async () => {
      const wallet = await openEngine(params);
      const accountId = await accountIdFor(params.mnemonic, params.network);
      try {
        await wallet.restoreFromVss();
        return adapt(wallet, accountId, true);
      } catch (e) {
        if (isEngineError(e) && e.code === 'WALLET_INVALID_STATE') return adapt(wallet, accountId, true);
        // The engine holds a lock on its directory: release it before
        // reporting, or the retry that follows cannot open the wallet.
        await wallet.dispose().catch(() => {});
        if (isEngineError(e) && e.code === 'VSS_BACKUP_NOT_FOUND') throw Object.assign(new Error('VSS backup not found'), { code: 'VssBackupNotFound' });
        throw e;
      }
    });
  }
}

globalThis.rgbAdapter = new RgbAdapter();

/**
 * Nuke ALL on-disk RGB SDK state (everything under `Documents/rgb`) and drop
 * the in-memory wallet cache. Called from the "Clear All Data" tool because
 * `AsyncStorage.clear()` only wipes the JS side — the rgb-lib database lives
 * on the filesystem, so without this the next import of the same seed would
 * reopen the old wallet.
 */
const RGB_SNAPSHOT_ROOT = 'rgb-snapshot';

/**
 * Dev-only: copy `Documents/rgb/` → `Documents/rgb-snapshot/`. Lets a QA flow
 * roundtrip through Clear All Data without rebuilding the wallet's assets.
 * Overwrites any previous snapshot. Also snapshots the on-disk state exactly
 * as-is; use against a quiescent wallet (no transfers in flight) only.
 */
export async function snapshotAllRgbData(): Promise<{ snapshottedPath: string; empty: boolean }> {
  const src = new Directory(Paths.document, RGB_DATA_ROOT);
  const dst = new Directory(Paths.document, RGB_SNAPSHOT_ROOT);
  if (dst.exists) {
    try {
      dst.delete();
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.warn('[rgb-adapter] snapshotAllRgbData: failed to clear prior snapshot', e?.message ?? e);
    }
  }
  if (!src.exists) {
    return { snapshottedPath: dst.uri, empty: true };
  }
  dst.create({ intermediates: true });
  // expo-file-system's Directory.copy copies the source directory *into* the
  // destination (creates `<dst>/rgb`). We want the contents at the root of
  // the snapshot dir instead, so walk one level and copy each child.
  for (const child of src.list()) {
    await child.copy(dst);
  }
  rgbLog('[rgb-adapter] snapshotAllRgbData: snapshotted to', dst.uri);
  return { snapshottedPath: dst.uri, empty: false };
}

/**
 * Dev-only companion to `snapshotAllRgbData`. Tears down cached wallets +
 * wipes live `Documents/rgb/`, then copies from the snapshot dir back.
 * Caller must force-kill the app afterwards: live RgbWallet instances still
 * hold the engine that was just disposed.
 */
export async function restoreAllRgbData(): Promise<{ restored: boolean; reason?: string }> {
  const src = new Directory(Paths.document, RGB_SNAPSHOT_ROOT);
  if (!src.exists) return { restored: false, reason: 'no snapshot on disk' };
  await wipeAllRgbData();
  const dst = new Directory(Paths.document, RGB_DATA_ROOT);
  dst.create({ intermediates: true });
  for (const child of src.list()) {
    await child.copy(dst);
  }
  rgbLog('[rgb-adapter] restoreAllRgbData: restored from', src.uri);
  return { restored: true };
}

export async function wipeAllRgbData(): Promise<void> {
  rgbLog('[rgb-adapter] wipeAllRgbData start');
  // Close every open engine BEFORE removing its directory: each holds a lock
  // on it, and a later open of the same seed must start from a clean slate.
  const pending = Array.from(walletByKey.values());
  rgbLog('[rgb-adapter] wipeAllRgbData: cached wallet count =', pending.length);
  walletByKey.clear();
  for (const p of pending) {
    try {
      const w: any = await p;
      if (typeof w?.dispose === 'function') {
        rgbLog('[rgb-adapter] wipeAllRgbData: calling sdk.dispose on wallet');
        await w.dispose();
      }
    } catch (e: any) {
      rgbLog('[rgb-adapter] wipeAllRgbData: dispose failed', e?.message ?? e);
    }
  }
  const root = new Directory(Paths.document, RGB_DATA_ROOT);
  if (root.exists) {
    // Deliberately NOT swallowed: Clear All Data's success alert promises
    // "all app data has been cleared", and a leftover `Documents/rgb/`
    // makes the next same-seed import reopen the old wallet. Let the caller
    // surface the failure instead of lying.
    root.delete();
    rgbLog('[rgb-adapter] wipeAllRgbData: deleted', root.uri);
  } else {
    rgbLog('[rgb-adapter] wipeAllRgbData: rgb dir did not exist');
  }
}
