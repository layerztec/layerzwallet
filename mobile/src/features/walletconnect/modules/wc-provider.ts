/**
 * Bridges a WalletConnect session context to a WebRGB backend built on our
 * RGB wallet. Surface: the read set, the two receive-invoice methods and the
 * mint check (what the UTEXO Mint console drives a mint with) — nothing else
 * is exposed, so the adapter advertises exactly these in getInfo().methods.
 *
 * The SDK's WebRgbProvider wraps the RAW SDK wallet (our IRgbWallet proxy —
 * a UTEXOWallet with VSS methods overridden; everything else passes
 * through). Mutations through that handle bypass RgbWallet's backup ledger,
 * so the run wrapper fires a backup after each invoice (lesson X4/X10 in
 * tasks/rgb-test-plan.md: a receive that exists only locally is lost on the
 * next restore).
 */
import { BurnOperations, WebRgbProvider, type WebRgbApproval, type WebRgbWallet } from '@utexo/rgb-sdk/webrgb';
import type { WalletConnectBackend, WalletConnectWalletContext } from '@utexo/webrgb-walletconnect';

import { BackgroundExecutor } from '@/src/modules/background-executor';
import { RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { proxyRgbFacade } from '@shared/modules/rgb-facade-proxy';
import { RGB_TESTNET_ENGINE_NETWORK } from '@shared/modules/rgb-testnet-endpoints';
import { NETWORK_RGB_TESTNET } from '@shared/types/networks';

/** The SDK chain name for our RGB testnet (public signet). */
export const WC_NETWORK = RGB_TESTNET_ENGINE_NETWORK;

/** dApp accounts are pinned to account 0 — same policy as the rest of RGB. */
const WC_ACCOUNT_NUMBER = 0;

/**
 * Method surface (WebRGB names). Order matters only for display.
 * `witnessReceive`: the Mint console creates the receiving invoice with it
 * and offers only manual paste without. `getReceivedMint` (a read): lets the
 * console check the mint against the wallet before the user pays the EVM lock.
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

/** Same set as wire RPC names, for session validation. */
export const WC_RPC_METHODS = WC_METHODS.map((m) => `rgb_${m}`);

async function getRgbWallet(): Promise<RgbWallet> {
  const wallet = await BackgroundExecutor.lazyInitWallet(NETWORK_RGB_TESTNET, WC_ACCOUNT_NUMBER);
  if (!(wallet instanceof RgbWallet)) throw new Error('RGB wallet is unavailable');
  return wallet;
}

/** `rgb:utexo:<account id>` — the account identity the transport binds sessions to. */
export async function resolveAccount(): Promise<string> {
  const wallet = await getRgbWallet();
  // Provided by the mobile adapter's proxy (hash of the RGB account xpub);
  // the shared IRgbWallet type doesn't declare it.
  const sdk = wallet.getSdk() as unknown as { getAccountId?: () => string };
  if (typeof sdk.getAccountId !== 'function') throw new Error('RGB wallet does not expose an account id');
  return `rgb:${WC_NETWORK}:${sdk.getAccountId()}`;
}

// The provider insists on a burn journal even though no burn method is
// served (see WC_METHODS). Nothing is ever written to this store.
const NO_BURN_STORE = { readAll: async () => [], write: async () => {} };

type Host = {
  enqueue<T>(action: () => Promise<T>): Promise<T>;
  confirm(title: string, origin: string, details: string, expiresAt: number, signal?: AbortSignal): Promise<boolean>;
};

export async function buildBackend(context: WalletConnectWalletContext, host: Host): Promise<WalletConnectBackend> {
  const rgbWallet = await getRgbWallet();
  const rawSdk = rgbWallet.getSdk();
  // The provider turns any engine failure into a bare INTERNAL_ERROR for the
  // dApp; report the real one here or it is lost (e.g. the RGB proxy being
  // down surfaces as `NoValidTransportEndpoint`).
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
  const sdk = proxyRgbFacade(rawSdk, {
    blindReceive: reported('blindReceive', (params: Parameters<typeof rawSdk.blindReceive>[0]) => rawSdk.blindReceive(params)),
    witnessReceive: reported('witnessReceive', (params: Parameters<typeof rawSdk.witnessReceive>[0]) => rawSdk.witnessReceive(params)),
  }) as unknown as WebRgbWallet;
  const provider = new WebRgbProvider(sdk, {
    burn: { operations: new BurnOperations(sdk, NO_BURN_STORE) },
    origin: context.origin,
    // The transport session was already approved (or restored) before
    // getProvider is called, so enable() must not prompt a second time.
    sessionApproved: true,
    assertAuthorized: () => context.assertAuthorized(),
    confirm: (request: WebRgbApproval) => {
      // Prompt text must match what is actually being approved; an
      // unexpected method gets a hard reject, not a mislabeled dialog.
      if (request.method === 'blindReceive' || request.method === 'witnessReceive') {
        const details = [
          `Invoice type: ${request.method === 'witnessReceive' ? 'witness (to a new address of this wallet)' : 'blinded (to a prepared UTXO)'}`,
          `Asset: ${request.params.assetId ?? 'Any asset (including a new one)'}`,
          `Amount: ${request.params.amount ?? 'Any amount'} base units`,
          `Network: ${WC_NETWORK}`,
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
        const mutates = RECEIVE_METHODS.includes(method);
        // Ledger-first: persist the pending-mutation marker BEFORE the raw
        // SDK call, so a crash between invoice creation and the backup
        // still leaves the "backup pending" warning (same discipline as
        // RgbWallet's own mutation paths; losing the blinding data of an
        // un-backed-up invoice is permanent funds loss — see X4/X10).
        if (mutates) await rgbWallet.notePendingMutation();
        const result = await action(...args);
        if (mutates) await rgbWallet.retryBackup().catch(() => {});
        return result;
      });

  return {
    enable: run('enable', () => provider.enable()),
    // Advertise only what this backend serves: the provider would also list
    // witnessReceive / burn methods the engine is capable of.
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
