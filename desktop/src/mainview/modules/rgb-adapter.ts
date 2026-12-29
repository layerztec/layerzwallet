import { UTEXOWallet } from '@utexo/rgb-sdk';
import { isEngineError } from '@utexo/rgb-sdk-core';
import initRgbLibWasm from '@utexo/rgb-lib-wasm';
import rgbLibWasmUrl from '@utexo/rgb-lib-wasm/rgb_lib_wasm_bindings_bg.wasm?url';
import { RgbLibWeb, type RgbLibWebConfig } from '@utexo/rgb-sdk-web';

import { rgbExtensionPhrase } from '@shared/modules/rgb-keys';
import { proxyRgbFacade, RGB_EVM_RPC_URLS, RGB_TESTNET_ENGINE_NETWORK, RGB_TESTNET_ESPLORA, RGB_TESTNET_PROXY, RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-engine';
import type { IRgbAdapter, IRgbAdapterCreateParams, IRgbWallet } from '@shared/types/rgb-adapter';

type Wallet = UTEXOWallet<RgbLibWeb>;

function vssUnavailableError(): Error {
  const e = new Error('Cloud backup is not available: no VSS server is configured for this build');
  e.name = 'VssUnavailable';
  return e;
}

/**
 * Maps the few `IRgbWallet` names that differ on the `UTEXOWallet` facade, passes everything else through.
 * With VSS on, the engine configures cloud backup itself on `init()` (identity derived from the mnemonic) and
 * queues an upload after every mutation, so the configure/disable calls have nothing left to do.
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
 * Cloud backup (VSS) server, `null` = off. Testnet uses UTEXO's dev server. Mainnet stays off until UTEXO runs a
 * production one: the engine would otherwise fall back to that same dev server, which must not hold the only
 * copy of real funds. A backup made by this engine is not readable by the mobile one and vice versa.
 */
const vssUrlFor = (params: IRgbAdapterCreateParams) => params.vssServerUrl ?? (params.network === 'testnet' ? RGB_TESTNET_VSS_URL : null);

// The engine runs on the same phrase as in the browser extension, a child of the wallet phrase: the same engine,
// the same backups, so the two are one RGB wallet, and the stop keeps it to one install at a time. This is the only
// place the engine is given a phrase. It keeps a wallet in IndexedDB under <dataDir>/<fingerprint of the keys>.
// The keys are the same on every network, so each network gets a `dataDir` of its own: in one place, the network
// opened second finds the wallet of the first and refuses to open.
function engineConfig(params: IRgbAdapterCreateParams): RgbLibWebConfig {
  return {
    mnemonic: rgbExtensionPhrase(params.mnemonic),
    dataDir: params.network,
    vssUrl: vssUrlFor(params),
    evmRpcUrls: RGB_EVM_RPC_URLS,
    // One reused bitcoin address would link all of the wallet's activity on-chain. The value is fixed in the wallet
    // when it is created, and in its backups: a wallet made with `true` does not open with this.
    reuseAddresses: false,
    // Signet's SDK default indexer is Electrum, which a browser cannot reach.
    ...(params.network === 'testnet'
      ? { network: RGB_TESTNET_ENGINE_NETWORK, proxyEndpoint: RGB_TESTNET_PROXY, indexerUrl: RGB_TESTNET_ESPLORA }
      : { network: 'mainnet' as const, allowRecklessSchemas: true }),
  };
}

let wasmLoad: Promise<unknown> | undefined;
let engineOpened = false;

/** True once this page has started to open the engine: from then on it may hold the engine's databases open until the page is gone. */
export const rgbEngineInUse = (): boolean => engineOpened;

/**
 * Loads the engine before its first use. The app's pages come over `views://`, where a fetch answers without an HTTP
 * status, and the engine's own loader takes that for a failed download. Given the bytes, it has nothing to check.
 */
function loadWasm(): Promise<unknown> {
  wasmLoad ??= fetch(rgbLibWasmUrl)
    .then((response) => response.arrayBuffer())
    .then((bytes) => initRgbLibWasm({ module_or_path: bytes }))
    .catch((e) => {
      wasmLoad = undefined;
      throw e;
    });
  return wasmLoad;
}

async function open(params: IRgbAdapterCreateParams): Promise<Wallet> {
  // Before the first wait: "Clear storage" pressed during an open has to see it.
  engineOpened = true;
  await finishWipe();
  await loadWasm();
  // The wallet's state lives in IndexedDB and cannot be rebuilt from the phrase: ask the webview not to evict it.
  // Not every webview grants it: the cloud backup is what covers a loss.
  void navigator.storage?.persist?.().catch(() => {});
  const engine = new RgbLibWeb(engineConfig(params));
  const wallet = new UTEXOWallet({ engine });
  await wallet.init();
  return wallet;
}

class RgbAdapter implements IRgbAdapter {
  async createWallet(params: IRgbAdapterCreateParams): Promise<IRgbWallet> {
    return adapt(await open(params), vssUrlFor(params) !== null);
  }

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

// Where the engine keeps its data in this app: the wallet state of every seed it has opened, and what it knows about their cloud backups.
const ENGINE_DATABASES = ['rgb_lib_wallet', '@utexo/rgb-sdk-web'];

const WIPE_PENDING_KEY = 'rgb.wipePending';

async function deleteEngineDatabases(): Promise<void> {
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

/**
 * Removes every RGB wallet state from this app, for "Clear storage". If the engine was opened in this page
 * (`rgbEngineInUse`), the caller reloads the page afterwards: WebKit does not delete a database the page still holds
 * open, not even once that page is gone, so the page the reload makes deletes again (`finishWipe`).
 */
export async function wipeAllRgbData(): Promise<void> {
  if (engineOpened) {
    try {
      sessionStorage.setItem(WIPE_PENDING_KEY, '1');
    } catch {
      // No session storage: the first pass is all there is.
    }
  }
  await deleteEngineDatabases();
}

function wipePending(): boolean {
  try {
    return sessionStorage.getItem(WIPE_PENDING_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * The second pass of a wipe, in the page the reload made. It fails while the old data cannot be removed, and `open`
 * waits for it: no wallet opens over the data of a cleared one, and a wipe left over never meets a later wallet.
 */
async function finishWipe(): Promise<void> {
  if (!wipePending()) return;
  await deleteEngineDatabases();
  sessionStorage.removeItem(WIPE_PENDING_KEY);
}

// At the start of the page, so that the data goes even if RGB is never opened again.
void finishWipe().catch((e) => console.error('RGB data of a cleared wallet could not be removed', e));

globalThis.rgbAdapter = new RgbAdapter();
