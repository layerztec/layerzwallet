/**
 * Bridges a WalletConnect session context to a WebRGB backend built on our RGB wallet. Surface: the read set, the two
 * receive-invoice methods and the mint check (what the UTEXO Mint console drives a mint with); nothing else is exposed.
 *
 * The SDK's WebRgbProvider wraps the RAW SDK wallet (our IRgbWallet proxy). Mutations through that handle bypass
 * RgbWallet's backup ledger, and a receive that exists only locally is lost on the next restore: see `buildBackend`.
 */
import { BurnOperations, WebRgbProvider, type WebRgbApproval, type WebRgbWallet } from '@utexo/rgb-sdk/webrgb';
import type { WalletConnectBackend, WalletConnectWalletContext } from '@utexo/webrgb-walletconnect';

import { BackgroundExecutor } from '@/src/modules/background-executor';
import { RgbUsedElsewhereError, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { proxyRgbFacade, RGB_TESTNET_ENGINE_NETWORK } from '@shared/modules/rgb-engine';
import { NETWORK_RGB, NETWORK_RGB_TESTNET } from '@shared/types/networks';

/** The RGB wallets a website can ask for, by the engine's name of their network: a session's chain is `rgb:<name>`. */
export const WC_NETWORKS = { mainnet: NETWORK_RGB, [RGB_TESTNET_ENGINE_NETWORK]: NETWORK_RGB_TESTNET } as const;
export type WcNetwork = keyof typeof WC_NETWORKS;

/**
 * Method surface (WebRGB names). `witnessReceive`: the Mint console creates the receiving invoice with it and offers only
 * manual paste without. `getReceivedMint` (a read): lets the console check the mint before the user pays the EVM lock.
 */
export const WC_METHODS = [
  'enable',
  'getInfo',
  'getAddress',
  'blindReceive',
  'witnessReceive',
  'listAssets',
  'getAssetBalance',
  'listTransfers',
  'getTransferStatus',
  'decodeRgbInvoice',
  'getReceivedMint',
] as const;

/** Methods that create an invoice: prompted, and recorded in the backup ledger. */
const RECEIVE_METHODS: readonly string[] = ['blindReceive', 'witnessReceive'];

/**
 * Reads that refresh the engine first, which answers senders and broadcasts a send. Refused, like the receive
 * methods, on a wallet whose cloud copy is another install's (see `RgbUsedElsewhereError`).
 */
const REFRESHING_METHODS: readonly string[] = ['getTransferStatus', 'getReceivedMint'];

/** Same set as wire RPC names, for session validation. */
export const WC_RPC_METHODS = WC_METHODS.map((m) => `rgb_${m}`);

async function getRgbWallet(network: WcNetwork): Promise<RgbWallet> {
  const wallet = await BackgroundExecutor.lazyInitWallet(WC_NETWORKS[network], 0); // account 0, like the rest of RGB
  if (!(wallet instanceof RgbWallet)) throw new Error('RGB wallet is unavailable');
  return wallet;
}

/** `rgb:<network>:<account id>`: the account identity the transport binds sessions to. */
export async function resolveAccount(network: WcNetwork): Promise<string> {
  const wallet = await getRgbWallet(network);
  // Provided by the mobile adapter's proxy (hash of the RGB account xpub); the shared IRgbWallet type doesn't declare it.
  const sdk = wallet.sdk() as unknown as { getAccountId?: () => string };
  if (typeof sdk.getAccountId !== 'function') throw new Error('RGB wallet does not expose an account id');
  return `rgb:${network}:${sdk.getAccountId()}`;
}

// The provider insists on a burn journal even though no burn method is served. Nothing is ever written to this store.
const NO_BURN_STORE = { readAll: async () => [], write: async () => {} };

type Host = {
  enqueue<T>(action: () => Promise<T>): Promise<T>;
  /** Whether the user can reach the RGB wallet this serves (the test one: only with test networks shown). */
  rgbShown(): Promise<boolean>;
  confirm(title: string, origin: string, details: string, expiresAt: number, signal?: AbortSignal): Promise<boolean>;
};

export async function buildBackend(context: WalletConnectWalletContext, host: Host): Promise<WalletConnectBackend> {
  const rgbWallet = await getRgbWallet(context.network as WcNetwork);
  // Looked up at each call: "Restore from cloud backup" closes the engine and opens another one in the same wallet.
  const rawSdk = new Proxy({} as ReturnType<RgbWallet['sdk']>, { get: (_, prop) => Reflect.get(rgbWallet.sdk(), prop) });
  // The provider turns any engine failure into a bare INTERNAL_ERROR for the dApp; report the real one here or it is lost.
  const reported =
    <A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await call(...args);
      } catch (e) {
        globalThis.handleError?.(e, `wc-provider.ts:${name}`);
        throw e;
      }
    };
  // A receive goes through the wallet's queue, like the wallet's own changes. Only the engine call takes a turn there:
  // the provider asks the user first, and a prompt nobody answers must not hold the wallet. The invoice is handed out
  // only when its upload went through: losing the blinding data of an invoice that is not backed up is permanent funds
  // loss, and the website pays it at once and shows no notice. The website gets the provider's bare internal error;
  // the wallet's own notice says that the backup is due.
  // One address for a connection, for as long as the app runs. The engine's call gives a new one each time and scans
  // every address it gave out for good: a website that asks in a loop, which needs no consent, would slow the wallet
  // down. Not the address of the wallet's own Receive: payments to that one are not a website's to watch.
  let address: Promise<string> | undefined;
  const sdk = proxyRgbFacade(rawSdk, {
    getAddress: reported('getAddress', () => (address ??= Promise.resolve(rawSdk.getAddress()).catch((e) => ((address = undefined), Promise.reject(e))))),
    blindReceive: reported('blindReceive', (params: Parameters<typeof rawSdk.blindReceive>[0]) => rgbWallet.runChange(() => rawSdk.blindReceive(params), 'required')),
    witnessReceive: reported('witnessReceive', (params: Parameters<typeof rawSdk.witnessReceive>[0]) => rgbWallet.runChange(() => rawSdk.witnessReceive(params), 'required')),
  }) as unknown as WebRgbWallet;
  const provider = new WebRgbProvider(sdk, {
    burn: { operations: new BurnOperations(sdk, NO_BURN_STORE) },
    origin: context.origin,
    // The transport session was already approved (or restored), so enable() must not prompt a second time.
    sessionApproved: true,
    assertAuthorized: () => context.assertAuthorized(),
    confirm: (request: WebRgbApproval) => {
      // Prompt text must match what is being approved; an unexpected method gets a hard reject, not a mislabeled dialog.
      if (request.method === 'blindReceive' || request.method === 'witnessReceive') {
        const details = [
          `Invoice type: ${request.method === 'witnessReceive' ? 'witness (to a new address of this wallet)' : 'blinded (to a prepared UTXO)'}`,
          `Asset: ${request.params.assetId ?? 'Any asset (including a new one)'}`,
          `Amount: ${request.params.amount ?? 'Any amount'} base units`,
          `Network: ${context.network}`,
          `Confirmations: ${request.params.minConfirmations}`,
          `Expires in: ${request.params.durationSeconds} seconds`,
        ].join('\n');
        return host.confirm('Create RGB receive invoice?', request.origin, details, Date.now() + 240_000, context.requestSignal);
      }
      if (request.method === 'enable') {
        return host.confirm('Reconnect website?', request.origin, 'The website asks to re-enable its wallet connection.', Date.now() + 240_000, context.requestSignal);
      }
      return Promise.resolve(false);
    },
  });
  context.signal.addEventListener('abort', () => provider.revoke(), { once: true });

  const run =
    <A extends unknown[], R>(method: string, action: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> =>
      host.enqueue(async () => {
        context.assertAuthorized();
        // The session was approved while the test wallet was shown. Hidden since, that wallet is not served.
        if (!(await host.rgbShown())) throw new Error('RGB is turned off in this wallet.');
        // These refresh inside the engine (not all through `refreshWallet`, so wrapping that is not enough), which
        // answers senders and can broadcast a transfer: the whole call on its own turn in the queue, after any transfer
        // and its upload. They ask the user nothing.
        if (REFRESHING_METHODS.includes(method)) return rgbWallet.runRefresh(() => action(...args));
        if (!RECEIVE_METHODS.includes(method)) return action(...args);
        // Refused before the user is asked anything.
        if (rgbWallet.isUsedElsewhere()) throw new RgbUsedElsewhereError();
        try {
          return await action(...args);
        } catch (e) {
          // The provider reports any engine failure as a bare internal error: say that it was the wallet being stopped.
          if (rgbWallet.isUsedElsewhere()) throw new RgbUsedElsewhereError();
          throw e;
        }
      });

  return {
    enable: run('enable', () => provider.enable()),
    // Advertise only what this backend serves: the provider would also list burn methods the engine is capable of.
    getInfo: run('getInfo', async () => {
      const { ready, network, protocol, methods } = await provider.getInfo();
      return { ready, network, protocol, methods: methods.filter((m) => (WC_METHODS as readonly string[]).includes(m)) };
    }),
    getAddress: run('getAddress', () => provider.getAddress()),
    blindReceive: run('blindReceive', provider.blindReceive.bind(provider)),
    witnessReceive: run('witnessReceive', provider.witnessReceive.bind(provider)),
    getReceivedMint: run('getReceivedMint', provider.getReceivedMint.bind(provider)),
    listAssets: run('listAssets', () => provider.listAssets()),
    getAssetBalance: run('getAssetBalance', provider.getAssetBalance.bind(provider)),
    listTransfers: run('listTransfers', provider.listTransfers.bind(provider)),
    getTransferStatus: run('getTransferStatus', provider.getTransferStatus.bind(provider)),
    decodeRgbInvoice: run('decodeRgbInvoice', provider.decodeRgbInvoice.bind(provider)),
  };
}
