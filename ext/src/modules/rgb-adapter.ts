import { UTEXOWallet } from '@utexo/rgb-sdk';
import { isEngineError } from '@utexo/rgb-sdk-core';
import { RgbLibWeb, type RgbLibWebConfig } from '@utexo/rgb-sdk-web';

import { rgbBackupPassword } from '@shared/modules/rgb-backup-password';
import { rgbExtensionPhrase } from '@shared/modules/rgb-extension-phrase';
import { proxyRgbFacade } from '@shared/modules/rgb-facade-proxy';
import { RGB_EVM_RPC_URLS, RGB_TESTNET_ENGINE_NETWORK, RGB_TESTNET_ESPLORA, RGB_TESTNET_PROXY, RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-testnet-endpoints';
import type { IRgbAdapter, IRgbAdapterCreateParams, IRgbWallet, RgbNetwork } from '@shared/types/rgb-adapter';

type Wallet = UTEXOWallet<RgbLibWeb>;

function vssUnavailableError(): Error {
  const e = new Error('Cloud backup is not available: no VSS server is configured for this build');
  e.name = 'VssUnavailable';
  return e;
}

/**
 * The shared wallet speaks the older `IRgbWallet` names; map the few that
 * differ on the `UTEXOWallet` facade, pass everything else through.
 *
 * With VSS on, the engine configures cloud backup itself on `init()`
 * (identity derived from the mnemonic) and queues an upload after every
 * mutation, so the configure/disable calls have nothing left to do.
 */
function adapt(wallet: Wallet, vssOn: boolean, restoredFromCloud = false): IRgbWallet {
  return proxyRgbFacade(wallet, {
    restoredFromCloud,
    send: (params: Parameters<Wallet['onchainSend']>[0]) => wallet.onchainSend(params),
    estimateFeeRate: async (blocks: number) => (await wallet.estimateFeeRate(blocks)).feeRate,
    // Not on the facade: the engine's own call.
    importContract: (contractBase64: string) => wallet.engine.importContract(contractBase64),
    vssBackup: async () => {
      if (!vssOn) throw vssUnavailableError();
      return wallet.backupToVss();
    },
    vssBackupInfo: async () => (vssOn ? wallet.getVssBackupInfo() : { backupExists: false, backupRequired: false, serverVersion: null }),
    configureVssBackup: async () => {},
    disableVssAutoBackup: async () => {},
    getDefaultVssConfig: async () => null,
  });
}

/**
 * Cloud backup (VSS) server. `null` = off.
 *
 * Testnet uses UTEXO's dev server (the default since rgb-sdk-web beta.18).
 * Mainnet stays off until UTEXO runs a production server: the engine would
 * otherwise fall back to that same dev server, which must not hold the only
 * copy of real funds. A backup made by this engine is not readable by the
 * mobile one and vice versa.
 */
const vssUrlFor = (params: IRgbAdapterCreateParams) => params.vssServerUrl ?? (params.network === 'testnet' ? RGB_TESTNET_VSS_URL : null);

// The engine runs on the extension's own phrase, a child of the wallet phrase,
// never on the wallet phrase itself: this is the only place it is given one.
// It keeps a wallet in IndexedDB under <dataDir>/<fingerprint of the keys>.
// The keys are the same on every network, so each network gets a `dataDir` of
// its own: in one place, the network opened second finds the wallet of the
// first and refuses to open. Seeds have their own fingerprints.
function engineConfig(params: IRgbAdapterCreateParams): RgbLibWebConfig {
  return {
    mnemonic: rgbExtensionPhrase(params.mnemonic),
    dataDir: params.network,
    vssUrl: vssUrlFor(params),
    evmRpcUrls: RGB_EVM_RPC_URLS,
    // One reused bitcoin address would link all of the wallet's activity
    // on-chain. The value is fixed in the wallet when it is created, and in
    // its backups: a wallet made with `true` does not open with this.
    reuseAddresses: false,
    // Signet's SDK default indexer is Electrum, which a browser cannot reach.
    ...(params.network === 'testnet'
      ? { network: RGB_TESTNET_ENGINE_NETWORK, proxyEndpoint: RGB_TESTNET_PROXY, indexerUrl: RGB_TESTNET_ESPLORA }
      : { network: 'mainnet' as const, allowRecklessSchemas: true }),
  };
}

async function open(params: IRgbAdapterCreateParams): Promise<Wallet> {
  const engine = new RgbLibWeb(engineConfig(params));
  const wallet = new UTEXOWallet({ engine });
  await wallet.init();
  return wallet;
}

class RgbAdapter implements IRgbAdapter {
  async createWallet(params: IRgbAdapterCreateParams): Promise<IRgbWallet> {
    return adapt(await open(params), vssUrlFor(params) !== null);
  }

  /**
   * Open the wallet, pulling the cloud copy in when this browser has no local
   * RGB state yet. A wallet that already has local data is returned as is —
   * the engine refuses to overwrite it, and local state is the newer one.
   *
   * When there is nothing to restore this throws a "backup not found" error
   * rather than returning the empty wallet: the shared RgbWallet then decides
   * between "first creation" and "the backup vanished" (see its init()).
   *
   * Without a VSS server there is nothing to restore from: same as create.
   */
  async restoreFromVss(params: IRgbAdapterCreateParams): Promise<IRgbWallet> {
    if (vssUrlFor(params) === null) return this.createWallet(params);
    const wallet = await open(params);
    try {
      await wallet.restoreFromVss();
      return adapt(wallet, true, true);
    } catch (e) {
      if (isEngineError(e) && e.code === 'WALLET_INVALID_STATE') return adapt(wallet, true);
      let missing = false;
      try {
        missing = !(await wallet.getVssBackupInfo()).backupExists;
      } catch {
        // Server unreachable: surface the original restore error below.
      }
      await wallet.dispose().catch(() => {});
      if (missing) throw Object.assign(new Error('VSS backup not found'), { code: 'VssBackupNotFound' });
      throw e;
    }
  }

  /** The caller closes the open wallet first: this adapter keeps no handle to it. */
  async replaceFromVss(params: IRgbAdapterCreateParams): Promise<IRgbWallet> {
    const wallet = await open(params);
    try {
      await wallet.restoreFromVss({ overwrite: true });
    } catch (e) {
      await wallet.dispose().catch(() => {});
      throw e;
    }
    return adapt(wallet, true, true);
  }
}

/**
 * Password of this extension's backup files. Made from the extension's own
 * phrase like everything else here, so a file of the mobile app (another
 * wallet, other keys) never opens with it.
 */
const filePassword = (mnemonic: string, network: RgbNetwork) => rgbBackupPassword(rgbExtensionPhrase(mnemonic), network);

/**
 * Encrypted copy of the wallet's whole RGB state, for the user to keep as a
 * file. With the seed it is the only way to get RGB assets back while there is
 * no cloud backup. `sdk` is the open wallet (`RgbWallet.getSdk()`).
 */
export async function exportRgbBackup(sdk: IRgbWallet, mnemonic: string, network: RgbNetwork): Promise<Uint8Array> {
  return (sdk as unknown as Wallet).exportBackup({ password: filePassword(mnemonic, network) });
}

/**
 * Replace the local RGB state with a backup file this extension made for the
 * SAME seed and network. Caller must reload the popup afterwards: `sdk` is
 * disposed here.
 *
 * A file that does not restore leaves the state as it was: the engine
 * restores into a scratch place, checks that the file is this wallet's, and
 * only then replaces the state. Nothing is put back here. A restore of the
 * old state would change nothing but one thing: after every file restore the
 * engine no longer knows which cloud copy the wallet is on, and the wallet
 * stops as if it had been used in another browser.
 */
export async function importRgbBackup(sdk: IRgbWallet, mnemonic: string, network: RgbNetwork, bytes: Uint8Array): Promise<void> {
  // The engine restores a file only while the wallet is closed.
  await sdk.dispose();
  await RgbLibWeb.restoreBackup({ bytes, password: filePassword(mnemonic, network), overwrite: true }, engineConfig({ mnemonic, network }));
}

// Where the engine keeps its data in this browser: the wallet state of every
// seed it has opened, and what it knows about their cloud backups.
const ENGINE_DATABASES = ['rgb_lib_wallet', '@utexo/rgb-sdk-web'];

/**
 * Removes every RGB wallet state from this browser, for "Clear storage". The
 * caller reloads the page afterwards: a database this page still holds open
 * is deleted by the browser once the page lets go of it, so it is not waited
 * for here.
 */
export async function wipeAllRgbData(): Promise<void> {
  await Promise.all(
    ENGINE_DATABASES.map(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onblocked = () => resolve();
          request.onerror = () => reject(request.error);
        })
    )
  );
}

globalThis.rgbAdapter = new RgbAdapter();
