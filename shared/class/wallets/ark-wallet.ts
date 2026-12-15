import {
  ArkAddress,
  ArkTransaction,
  ExtendedCoin,
  ExtendedVirtualCoin,
  Ramps,
  SingleKey,
  TxType,
  Wallet,
  assertPageRequest,
  contractHandlers,
  pageResult,
  type Contract,
  type ContractFilter,
  type ContractRepository,
  type ContractScope,
  type Outpoint,
  type PageRequest,
  type PageResult,
  type TransactionHistoryPageCursor,
  type TransactionHistoryPageFilter,
  type WalletBalance,
  type WalletRepository,
} from '@arkade-os/sdk';
import { ExpoIndexerProvider, ExpoOperatorProvider } from '@arkade-os/sdk/adapters/expo';
import ecc from '@bitcoinerlab/secp256k1';
import { createSwapClient, REGISTRY_URL, type DiscoveryConfig, type Quote, type SwapClient } from '@arkade-os/swap';
import { NamespacedStorage } from './arkade-namespaced-storage';
import { LayerzAssetSwapRepository } from './arkade-swap-repository';
import {
  DEFAULT_RECEIVE_LIMITS,
  LIGHTNING_RECEIVE_TIMEOUT_MESSAGE,
  LIGHTNING_RECEIVE_UNAVAILABLE_MESSAGE,
  LNURL_INVOICE_TIMEOUT_MS,
  LNURL_READ_TIMEOUT_MS,
  LnurlInvoiceStore,
  LnurlReceiverCache,
  lightningReceiveLimits,
  lookUpSettlement,
  normalizeBolt11,
  requestLnurlInvoice,
  withDeadline,
  withTimeout,
} from './arkade-lnurl-receive';
import {
  ARKADE_LIGHTNING_LOCAL_CARDS,
  ARKADE_LIGHTNING_SEND_LIMITS,
  LIGHTNING_SEND_UNAVAILABLE_MESSAGE,
  LightningQuoteExpiredError,
  LightningRefusal,
  QUOTE_PAY_MARGIN_S,
  assertSendCommitted,
  bolt11SendLimits,
  checkInvoice,
  blockingSwapForInvoice,
  isQuoteExpiryError,
  feeAboveMaximumMessage,
  maxFeeSats,
  payRefusal,
  type ArkadeLightningNetwork,
  type CheckedInvoice,
  type LightningSendQuote,
} from './arkade-lightning';
import assert from 'assert';
import BIP32Factory from 'bip32';
import * as bip39 from 'bip39';

import { IStorage } from '@shared/types/IStorage';
import { CommonSwap } from '@shared/types/common-swap';
import * as BlueElectrum from '../../blue_modules/BlueElectrum';
import { sleep } from '../../modules/sleep';
import { CommonTokenTransfer, CommonTransaction } from '../../types/common-transaction';
import { NETWORK_ARK, NETWORK_ARK_MUTINYNET } from '../../types/networks';
import { CachedTokenInfo } from '../../types/token-info';
import { AbstractHDElectrumWallet } from './abstract-hd-electrum-wallet';
import { createLightningInvoiceResponse, InterfaceLightningWallet, LightningPaymentLimitsResponse } from './interface-lightning-wallet';
import { InterfaceAccountBasedWallet } from './interface-account-based-wallet';
import { InterfaceCanHaveTokens } from './interface-can-have-tokens';

const bip32 = BIP32Factory(ecc);

type ArkadeNetwork = typeof NETWORK_ARK | typeof NETWORK_ARK_MUTINYNET;

type ArkadeNetworkConfig = {
  /** The Arkade operator. Its URL keys the storage namespace (sha256): changing it orphans persisted state. */
  operatorUrl: string;
  /**
   * Lightning: send through `@arkade-os/swap` (which solvers to discover), receive through an
   * Arkade LNURL server (`lnurlServer`), on one bitcoin network.
   */
  lightning: { network: ArkadeLightningNetwork; discovery: DiscoveryConfig; lnurlServer: string };
};

const ARKADE_NETWORK_CONFIG: Record<ArkadeNetwork, ArkadeNetworkConfig> = {
  // Temporary pin of the beta-solver. Removing it requires @arkade-os/solver-discovery.
  [NETWORK_ARK]: {
    operatorUrl: 'https://arkade.computer',
    lightning: { network: 'bitcoin', discovery: { localCards: ARKADE_LIGHTNING_LOCAL_CARDS }, lnurlServer: 'https://lnurl.arkade.sh' },
  },
  // An LNURL server runs one Arkade operator, and binding an address it doesn't serve isn't
  // refused, so mutinynet has its own deployment.
  [NETWORK_ARK_MUTINYNET]: {
    operatorUrl: 'https://mutinynet.arkade.sh',
    lightning: { network: 'mutinynet', discovery: { registryUrl: REGISTRY_URL.mutinynet }, lnurlServer: 'https://lnurl.mutinynet.arkade.sh' },
  },
};

/** How long a send-limits read waits on the solver registry before falling back to the card. */
const MARKETS_READ_TIMEOUT_MS = 10_000;

let arkadeLightningEnabled = true;

/**
 * Whether this JS context runs Lightning: `init()` starts a swap client, and receive talks to the
 * LNURL server. Only one context may run a swap client over the same storage: the repository's
 * queue makes funding claims atomic within a context, not across contexts. The extension's
 * background script turns it off, so the popup, where Lightning is used, owns it.
 */
export function setArkadeLightningEnabled(enabled: boolean) {
  arkadeLightningEnabled = enabled;
}

/** Set once restore() has succeeded in this namespace; gates the boot-time full restore. */
const BOOTSTRAP_FLAG = 'bootstrap:restoredV1';

/**
 * 0.4 caches carry `virtualStatus` rows that read back as "not swept" under 0.5. Wipe the
 * virtual-output cache once and clear the sync cursor so the SDK re-fetches canonical facts. The legacy
 * onchain rows are deliberately kept: `migrateLegacyUtxos` copies them into virtual-output rows on boot.
 */
const SDK05_UPGRADE_FLAG = 'upgrade:sdk05V1';

/** `WalletState` and `ContractWatchState` are internal to the SDK, so we mirror them here. */
type WalletState = {
  settings?: Record<string, any>;
  lastSyncTime?: number;
};

type ContractWatchState = 'watched' | 'awaiting-funds' | 'retained';

// The SDK does not export its own `watchStateOf` / `scopeOf`, but it does export the
// `contractHandlers` registry they read. Deriving the defaults from that registry (instead of
// mirroring its contents here) keeps our filters in lockstep with the SDK across version bumps:
// a handler that gains a `defaultScope` is picked up without a code change on our side.
const watchStateOf = (contract: Pick<Contract, 'watch'>): ContractWatchState => contract.watch ?? 'watched';
const scopeOf = (contract: Pick<Contract, 'type' | 'scope'>): ContractScope => contract.scope ?? contractHandlers.get(contract.type)?.defaultScope ?? 'offchain';

const contractFilterMatchesNothing = (filter?: ContractFilter): boolean =>
  [filter?.script, filter?.state, filter?.type, filter?.watch, filter?.scope].some((value) => Array.isArray(value) && value.length === 0);

const matches = <T>(value: T, criterion?: T | T[]): boolean => {
  if (criterion === undefined) return true;
  return Array.isArray(criterion) ? criterion.includes(value) : value === criterion;
};

const compareOutpoints = (a: Outpoint, b: Outpoint): number => (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : a.vout - b.vout);

const compareTxKeys = (a: TransactionHistoryPageCursor['key'], b: TransactionHistoryPageCursor['key']): number => {
  for (const field of ['boardingTxid', 'commitmentTxid', 'arkTxid'] as const) {
    if (a[field] < b[field]) return -1;
    if (a[field] > b[field]) return 1;
  }
  return 0;
};

const compareHistoryCursors = (a: TransactionHistoryPageCursor, b: TransactionHistoryPageCursor): number => a.createdAt - b.createdAt || compareTxKeys(a.key, b.key);

const assertHistoryPageFilter = (filter: TransactionHistoryPageFilter): void => {
  if (filter.since !== undefined && (!Number.isSafeInteger(filter.since) || filter.since < 0)) {
    throw new RangeError('history since must be non-negative Unix milliseconds');
  }
};

/** Copied from the SDK's in-memory repository: sort by outpoint, `after` exclusive, bounded result. */
const pageOutpoints = <Item extends Outpoint>(rows: Item[], page: PageRequest<Outpoint>): PageResult<Item, Outpoint> => {
  assertPageRequest(page);
  const selected = rows
    .filter((row) => page.after === undefined || compareOutpoints(row, page.after) > 0)
    .sort(compareOutpoints)
    .slice(0, page.limit + 1);
  return pageResult(selected, page.limit, ({ txid, vout }) => ({ txid, vout }));
};

/** Both saveUtxos call shapes, as `[address, utxos]` entries. */
const utxoEntries = (addressOrBatch: string | ReadonlyMap<string, ExtendedCoin[]>, utxos: ExtendedCoin[] = []): [string, ExtendedCoin[]][] =>
  typeof addressOrBatch === 'string' ? [[addressOrBatch, utxos]] : [...addressOrBatch];

/**
 * Merge persisted and freshly fetched SDK records without creating duplicates.
 *
 * the SDK writes data over time as wallet state changes. We need one place that
 * says "keep the latest value for each logical record" so our simple storage
 * does not accumulate duplicate VTXOs, UTXOs or transactions forever.
 */
const mergeByKey = <T>(existing: T[], incoming: T[], toKey: (value: T) => string): T[] => {
  const next = new Map<string, T>();

  existing.forEach((value) => next.set(toKey(value), value));
  incoming.forEach((value) => next.set(toKey(value), value));

  return [...next.values()];
};

/**
 * WalletRepository v2 over Layerz's IStorage. Mirrors the SDK's InMemoryWalletRepository,
 * with paged reads, the `saveUtxos(Map)` overload and the same namespace/keys as 0.4.
 * The optional script-based VTXO methods are omitted: the SDK falls back to address buckets.
 */
class LayerzWalletRepository implements WalletRepository {
  readonly version = 2 as const;

  /**
   * The tracked-address list is a read-modify-write over one JSON blob; serialize its writes so
   * concurrent saves (the SDK syncs virtual outputs, onchain outputs and transactions at once) cannot drop each other's address,
   * which would leave a bucket that `clear()` and the 0.5 upgrade wipe then miss.
   */
  private addressListQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: NamespacedStorage) {}

  /** Clear all cached SDK wallet state for this Arkade wallet only. */
  async clear(): Promise<void> {
    const addresses = await this.storage.readTrackedAddresses();
    await Promise.all(addresses.flatMap((address) => [this.storage.writeVtxos(address, []), this.storage.writeUtxos(address, []), this.storage.writeTransactions(address, [])]));
    await this.storage.writeJson('wallet:state', null);
    // Routed through the queue so a save that started concurrently cannot re-track an address
    // into a wallet whose buckets clear() has already emptied.
    await this.mutate(async () => this.storage.writeJson('wallet:addresses', []));
  }

  async getVtxosPage(address: string, page: PageRequest<Outpoint>): Promise<PageResult<ExtendedVirtualCoin, Outpoint>> {
    return pageOutpoints(await this.storage.readVtxos(address), page);
  }

  async saveVtxos(address: string, vtxos: ExtendedVirtualCoin[]): Promise<void> {
    const existing = await this.storage.readVtxos(address);
    await this.trackAddress(address);
    await this.storage.writeVtxos(
      address,
      mergeByKey(existing, vtxos, (item) => `${item.txid}:${item.vout}`)
    );
  }

  async deleteVtxos(address: string): Promise<void> {
    await this.storage.writeVtxos(address, []);
  }

  async getUtxosPage(address: string, page: PageRequest<Outpoint>): Promise<PageResult<ExtendedCoin, Outpoint>> {
    return pageOutpoints(await this.storage.readUtxos(address), page);
  }

  async saveUtxos(address: string, utxos: ExtendedCoin[]): Promise<void>;
  async saveUtxos(utxosByAddress: ReadonlyMap<string, ExtendedCoin[]>): Promise<void>;
  async saveUtxos(addressOrBatch: string | ReadonlyMap<string, ExtendedCoin[]>, utxos: ExtendedCoin[] = []): Promise<void> {
    for (const [address, list] of utxoEntries(addressOrBatch, utxos)) {
      const existing = await this.storage.readUtxos(address);
      await this.trackAddress(address);
      await this.storage.writeUtxos(
        address,
        mergeByKey(existing, list, (item) => `${item.txid}:${item.vout}`)
      );
    }
  }

  async deleteUtxos(address: string): Promise<void> {
    await this.storage.writeUtxos(address, []);
  }

  async getTransactionHistoryPage(filter: TransactionHistoryPageFilter, page: PageRequest<TransactionHistoryPageCursor>): Promise<PageResult<ArkTransaction, TransactionHistoryPageCursor>> {
    assertPageRequest(page);
    assertHistoryPageFilter(filter);
    const rows = (await this.storage.readTransactions(filter.address))
      .filter((tx) => (filter.since === undefined || tx.createdAt >= filter.since) && (page.after === undefined || compareHistoryCursors({ createdAt: tx.createdAt, key: tx.key }, page.after) > 0))
      .sort((a, b) => compareHistoryCursors({ createdAt: a.createdAt, key: a.key }, { createdAt: b.createdAt, key: b.key }))
      .slice(0, page.limit + 1);
    return pageResult(rows, page.limit, (tx) => ({ createdAt: tx.createdAt, key: tx.key }));
  }

  /**
   * Merge new transaction snapshots into persisted history for one address.
   * The same transaction may be seen many times as its status evolves.
   */
  async saveTransactions(address: string, txs: ArkTransaction[]): Promise<void> {
    const existing = await this.storage.readTransactions(address);
    await this.trackAddress(address);
    await this.storage.writeTransactions(
      address,
      mergeByKey(existing, txs, (tx) => `${tx.key.boardingTxid}:${tx.key.commitmentTxid}:${tx.key.arkTxid}`)
    );
  }

  async deleteTransactions(address: string): Promise<void> {
    await this.storage.writeTransactions(address, []);
  }

  async getWalletState(): Promise<WalletState | null> {
    return this.storage.readJson<WalletState | null>('wallet:state', null);
  }

  async saveWalletState(state: WalletState): Promise<void> {
    await this.storage.writeJson('wallet:state', state);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    // no-op
  }

  private async trackAddress(address: string): Promise<void> {
    await this.mutate(async () => {
      const addresses = await this.storage.readTrackedAddresses();
      if (addresses.includes(address)) return;
      await this.storage.writeJson('wallet:addresses', [...addresses, address]);
    });
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.addressListQueue.then(operation);
    this.addressListQueue = run.catch(() => undefined);
    return run;
  }
}

type StoredContract = Contract & { expiresAt?: number };

/**
 * ContractRepository v4 over Layerz's IStorage. Mirrors the SDK's InMemoryContractRepository:
 * paged script-order reads, `watch`/`scope` filters (with their defaults), empty-array filters
 * matching nothing, and serialized read-modify-write mutations.
 */
class LayerzContractRepository implements ContractRepository {
  readonly version = 4 as const;

  /** Mutations are read-modify-write over one JSON blob; serialize them so a concurrent save cannot drop another's row. */
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: NamespacedStorage) {}

  async clear(): Promise<void> {
    await this.mutate(async () => this.writeContracts([]));
  }

  async getContractsPage(filter: ContractFilter | undefined, page: PageRequest): Promise<PageResult<Contract>> {
    assertPageRequest(page);
    if (contractFilterMatchesNothing(filter)) return { items: [] };

    const contracts = await this.readContracts();
    const rows = contracts
      .filter((contract) => page.after === undefined || contract.script > page.after)
      .filter(
        (contract) =>
          !filter ||
          (matches(contract.script, filter.script) &&
            matches(contract.state, filter.state) &&
            matches(contract.type, filter.type) &&
            matches(watchStateOf(contract), filter.watch) &&
            matches(scopeOf(contract), filter.scope))
      )
      .sort((a, b) => (a.script < b.script ? -1 : a.script > b.script ? 1 : 0))
      .slice(0, page.limit + 1);
    return pageResult(rows, page.limit, (contract) => contract.script);
  }

  /** Upsert a contract using its script as the stable identifier. */
  async saveContract(contract: Contract): Promise<void> {
    await this.mutate(async () => {
      const contracts = await this.readContracts();
      const nextContracts = contracts.filter((existingContract) => existingContract.script !== contract.script);
      nextContracts.push(contract as StoredContract);
      await this.writeContracts(nextContracts);
    });
  }

  async deleteContract(script: string): Promise<void> {
    await this.mutate(async () => {
      const contracts = await this.readContracts();
      await this.writeContracts(contracts.filter((contract) => contract.script !== script));
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    // no-op
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(operation);
    this.mutationQueue = run.catch(() => undefined);
    return run;
  }

  /** Read all persisted contracts and keep only structurally valid entries. */
  private async readContracts(): Promise<StoredContract[]> {
    const parsed = await this.storage.readJson<StoredContract[]>('contracts', []);
    return parsed.filter(
      (contract): contract is StoredContract =>
        !!contract &&
        typeof contract === 'object' &&
        typeof contract.script === 'string' &&
        typeof contract.address === 'string' &&
        typeof contract.type === 'string' &&
        typeof contract.createdAt === 'number'
    );
  }

  private async writeContracts(contracts: StoredContract[]): Promise<void> {
    await this.storage.writeJson('contracts', contracts);
  }
}

/** A quote waiting for its tap, with what paying it needs to explain a refusal. */
type HeldSendQuote = { client: SwapClient; quote: Quote; checked: CheckedInvoice; maxFee: bigint; limits: { minSat: number; maxSat: number } };
const MAX_HELD_SEND_QUOTES = 5;

export class ArkWallet extends AbstractHDElectrumWallet implements InterfaceLightningWallet, InterfaceAccountBasedWallet, InterfaceCanHaveTokens {
  private _wallet: Wallet | undefined = undefined;
  private _swapClient: SwapClient | undefined = undefined;
  /** Send quotes this client issued and not yet paid, by id: `accept()` takes only the object its own client made. */
  private _sendQuotes = new Map<string, HeldSendQuote>();
  /** Receive state for the current account; the receiver itself is claimed on first use. */
  private _lnurl: { receivers: LnurlReceiverCache; invoices: LnurlInvoiceStore } | undefined = undefined;
  /** The last receive limits the server gave in this session, the fallback when it can't be read. */
  private _lastReceiveLimits: { minSat: number; maxSat: number } | undefined = undefined;
  private _arkadeNetwork: ArkadeNetwork = NETWORK_ARK_MUTINYNET;
  protected _accountNumber: number = 0;
  private _arkTokenBalances: CachedTokenInfo[] = [];
  _lastTokensFetch: number = 0;

  private get _arkadeOperatorUrl(): string {
    return ARKADE_NETWORK_CONFIG[this._arkadeNetwork].operatorUrl;
  }

  setAccountNumber(value: number) {
    this._accountNumber = value;
  }

  /** Arkade operator endpoints come from ARKADE_NETWORK_CONFIG; no URL sniffing anywhere else. */
  setArkadeNetwork(network: ArkadeNetwork) {
    assert(!this._wallet, 'Wallet already initialized');
    this._arkadeNetwork = network;
  }

  _getIdentity() {
    assert(this.secret, 'No secret provided');
    const mnemonic = this.secret;
    const passphrase = this.passphrase;
    const seed = bip39.mnemonicToSeedSync(mnemonic, passphrase);

    const index = 0;
    const internal = 0;
    const accountNumber = this._accountNumber;
    const root = bip32.fromSeed(seed);
    const path = `m/86'/0'/${accountNumber}'/${internal}/${index}`;
    const child = root.derivePath(path);
    assert(child.privateKey, 'Internal error: no private key for child');

    return SingleKey.fromPrivateKey(child.privateKey);
  }

  async init(layerzStorage: IStorage) {
    // A re-init (account switch) must stop the previous SDK instance's settle poll and watchers.
    await this.dispose();

    const identity = this._getIdentity();
    const storage = new NamespacedStorage(layerzStorage, this._arkadeOperatorUrl, this._accountNumber);
    const walletRepository = new LayerzWalletRepository(storage);
    const contractRepository = new LayerzContractRepository(storage);

    // Wipe the legacy VTXO cache BEFORE the SDK boots: migrateLegacyUtxos needs the old
    // UTXO rows, and copies them into VTXO rows during Wallet.create.
    const needsUpgrade = await this._prepareSdk05Upgrade(storage);

    const wallet = await Wallet.create({
      identity,
      storage: {
        walletRepository,
        contractRepository,
      },
      operatorProvider: new ExpoOperatorProvider(this._arkadeOperatorUrl),
      indexerProvider: new ExpoIndexerProvider(this._arkadeOperatorUrl),
    });
    this._wallet = wallet;
    // No request here: the receiver is claimed on the first receive call, so a context that never
    // receives (the extension background) never reaches the LNURL server.
    this._lnurl = {
      receivers: new LnurlReceiverCache(ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning.lnurlServer),
      invoices: new LnurlInvoiceStore(storage),
    };

    if (needsUpgrade) {
      try {
        // Force a full re-bootstrap now that the 0.4 coin cache is gone; the flag is only
        // written after the cursor has actually been cleared.
        await wallet.clearSyncCursor();
        await storage.writeJson(SDK05_UPGRADE_FLAG, true);
      } catch (error) {
        globalThis.handleError?.(error, 'ark-wallet.ts');
        console.log('ARKADE 0.5 upgrade error:', error);
      }
    }

    await this._bootstrapWalletState(storage);
    this._startLightning(wallet, storage);
  }

  /**
   * Start the swap client for Lightning sends. Never blocks or fails `init()`: `ready` (the
   * restore read, which may wait on Nostr relays) is not awaited. Its rejection is reported and
   * turns sending off: the client caches it, so every later `swaps()` read would throw it again.
   */
  private _startLightning(wallet: Wallet, storage: NamespacedStorage): void {
    if (!arkadeLightningEnabled) return;
    try {
      const client = createSwapClient({
        wallet,
        repository: new LayerzAssetSwapRepository(storage),
        discovery: ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning.discovery,
      });
      this._swapClient = client;
      client.ready.catch(async (error: unknown) => {
        globalThis.handleError?.(error, 'ark-wallet.ts');
        console.log('ARKADE lightning restore error:', error);
        // a dispose() or re-init may have replaced it already
        if (this._swapClient !== client) return;
        this._swapClient = undefined;
        await this._disposeSwapClient(client);
      });
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
      console.log('ARKADE lightning init error:', error);
    }
  }

  /**
   * One-time 0.4 → 0.5 coin-cache upgrade. Legacy `virtualStatus` rows read back as
   * "not swept", so drop them and let the SDK re-fetch canonical facts from the indexer.
   * Only VTXO buckets are cleared; the UTXO rows are left for `migrateLegacyUtxos`.
   */
  private async _prepareSdk05Upgrade(storage: NamespacedStorage): Promise<boolean> {
    try {
      if (await storage.readJson<boolean>(SDK05_UPGRADE_FLAG, false)) return false;
      const addresses = await storage.readTrackedAddresses();
      if (addresses.length > 0) await storage.clearVtxoCacheForAddresses(addresses);
      return true;
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
      console.log('ARKADE 0.5 cache wipe error:', error);
      return false;
    }
  }

  /**
   * restore() is a full indexer re-bootstrap, so it runs once per namespace: BOOTSTRAP_FLAG
   * is written only after it succeeds, and a failed restore is retried on the next boot.
   */
  private async _bootstrapWalletState(storage: NamespacedStorage): Promise<void> {
    try {
      if (!(await storage.readJson<boolean>(BOOTSTRAP_FLAG, false)) && (await this._restoreWallet())) {
        await storage.writeJson(BOOTSTRAP_FLAG, true);
      }
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
      console.log('ARKADE bootstrap error:', error);
    }
  }

  private async _restoreWallet(): Promise<boolean> {
    assert(this._wallet, 'Ark wallet not initialized');
    try {
      await this._wallet.restore();
      return true;
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
      console.log('ARKADE restore error:', error);
      return false;
    }
  }

  /**
   * Stop the swap client, then the SDK's background settle poll and watchers; safe to call
   * before init() or repeatedly. The client goes first: its drive spends through the wallet.
   * SparkWallet/StacksWallet inherit this but never set `_wallet` or `_swapClient`, so it is a
   * no-op for them (they override init()).
   */
  async dispose() {
    const client = this._swapClient;
    const wallet = this._wallet;
    this._swapClient = undefined;
    this._sendQuotes.clear();
    this._wallet = undefined;
    this._lnurl = undefined;
    this._lastReceiveLimits = undefined;
    if (client) await this._disposeSwapClient(client);
    if (wallet) {
      try {
        await wallet.dispose();
      } catch (error) {
        globalThis.handleError?.(error, 'ark-wallet.ts');
        console.log('ARKADE dispose error:', error);
      }
    }
  }

  /** Never throws. */
  private async _disposeSwapClient(client: SwapClient): Promise<void> {
    try {
      await client[Symbol.asyncDispose]();
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
      console.log('ARKADE lightning dispose error:', error);
    }
  }

  async getOffchainBalance() {
    assert(this._wallet, 'Ark wallet not initialized');

    const balance = await this._wallet.getBalance();
    await this._populateArkTokenCacheFromWalletBalance(balance);
    this._lastBalanceFetch = Date.now();
    // decision 6: spendable offchain + recoverable. Boarding is excluded so a settling
    // refill is never double counted while the UTXO and the new VTXO both exist.
    return balance.available + balance.recoverable;
  }

  /** Full re-sync from the indexer now. */
  async resyncFromIndexer() {
    assert(this._wallet, 'Ark wallet not initialized');
    await this._wallet.restore();
    return this.getOffchainBalance();
  }

  private async _populateArkTokenCacheFromWalletBalance(balance: WalletBalance): Promise<void> {
    assert(this._wallet, 'Ark wallet not initialized');
    const assets = balance.assets ?? [];
    const cached: CachedTokenInfo[] = [];

    for (const { assetId, amount } of assets) {
      if (amount <= 0) continue;

      let name = `${assetId.slice(0, 16)}…`;
      let symbol = '';
      let decimals = 0;
      let logoURI: string | undefined;

      try {
        const details = await this._wallet.assetManager.getAssetDetails(assetId);
        const m = details?.metadata;
        if (m) {
          if (typeof m.name === 'string' && m.name.length > 0) name = m.name;
          if (typeof m.ticker === 'string' && m.ticker.length > 0) symbol = m.ticker;
          if (typeof m.decimals === 'number') decimals = m.decimals;
          if (typeof m.icon === 'string' && m.icon.length > 0) logoURI = m.icon;
        }
      } catch (error) {
        globalThis.handleError?.(error, 'ark-wallet.ts');
      }

      if (!symbol) symbol = 'ASSET';

      cached.push({
        id: assetId,
        chainId: 0,
        name,
        decimals,
        symbol,
        logoURI,
        balance: String(amount),
      });
    }

    this._arkTokenBalances = cached;
    this._lastTokensFetch = Date.now();
  }

  async fetchTokenBalances(): Promise<void> {
    if (this._lastBalanceFetch > 0 && Date.now() - this._lastBalanceFetch > 5_000) {
      // tokens are fetched in `getOffchainBalance`, but since it was called a long time ago lets call it again
      // so we wont have stale data
      await this.getOffchainBalance();
    }
  }

  getTokenBalances(): CachedTokenInfo[] {
    if (!this._wallet) throw new Error('Ark wallet not initialized');
    return this._arkTokenBalances;
  }

  async transferToken(tokenId: string, amount: bigint, address: string, _memo?: string): Promise<string> {
    assert(this._wallet, 'Ark wallet not initialized');
    if (amount < 0n) throw new Error('Invalid amount');

    return await this._wallet.send({
      address,
      assets: [{ assetId: tokenId, amount }],
    });
  }

  async pay(address: string, amount: number): Promise<string> {
    if (!this._wallet) throw new Error('Ark wallet not initialized');

    console.log(`paying ${amount} sat...`);
    return await this._wallet.send({
      address,
      amount,
    });
  }

  async getOffchainReceiveAddress(): Promise<string> {
    if (!this._wallet) throw new Error('Ark wallet not initialized');

    const address = await this._wallet.getAddress();
    return address;
  }

  async getCommonTransactions(): Promise<CommonTransaction[]> {
    if (!this._wallet) throw new Error('Ark wallet not initialized');

    const transactions = await this._wallet.getTransactionHistory();

    const commonTransactions: CommonTransaction[] = [];

    for (const transaction of transactions) {
      if (!transaction.key.arkTxid) continue; // here we only show ark transactions

      const rawCreatedAt = transaction.createdAt ?? 0; // 0 when tx is still pending
      const isPending = rawCreatedAt === 0;
      const createdAt = isPending ? new Date().getTime() : rawCreatedAt;
      const timestamp = Math.floor(createdAt / 1000);

      const tokenTransfers: CommonTokenTransfer[] = [];

      for (const a of transaction.assets || []) {
        const aDetails = await this._wallet.assetManager.getAssetDetails(a.assetId);
        tokenTransfers.push({
          tokenId: a.assetId,
          amount: Number(a.amount),
          decimals: aDetails.metadata?.decimals || 0,
          name: aDetails.metadata?.name,
          symbol: aDetails.metadata?.ticker,
          logoURI: aDetails.metadata?.icon,
        });
      }

      commonTransactions.push({
        network: this._arkadeNetwork,
        txid: transaction.key.arkTxid,
        timestamp,
        direction: transaction.type === TxType.TxSent ? 'send' : 'receive',
        amount: transaction.amount,
        tokenTransfers,
        status: isPending ? 'pending' : 'confirmed',
        confirmations: isPending ? 0 : 1,
      });
    }

    return commonTransactions;
  }

  /**
   * A BOLT11 for `amountSats` from the LNURL server (see `requestLnurlInvoice`). It is stored
   * before it is returned, so the paid check and the self-payment refusal survive a restart.
   * `memo` is dropped: the server mints the invoice, and its description is the server's metadata.
   *
   * The store is read first, so an unreadable one fails before the server mints anything. The
   * server gets {@link LNURL_INVOICE_TIMEOUT_MS} for the claim, `payRequest()` and the invoice.
   */
  async createLightningInvoice(amountSats: number, _memo: string): Promise<createLightningInvoiceResponse> {
    if (!Number.isSafeInteger(amountSats) || amountSats <= 0) throw new Error('Amount must be a whole number of sats above 0');
    const { invoices } = this._requireLnurl();
    await invoices.assertReadable();
    const { network } = ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning;
    // The deadline only stops this call waiting. The claim is shared with other callers, so it runs
    // on, and `requestInvoice` takes no abort signal. An invoice minted after the deadline is never
    // returned or stored: it expires unused.
    const minted = (async () => requestLnurlInvoice(await (await this._lnurlReceiver()).payRequest(), amountSats, network))();
    const { invoice, serviceFeeSat, issued } = await withDeadline(minted, LNURL_INVOICE_TIMEOUT_MS, LIGHTNING_RECEIVE_TIMEOUT_MESSAGE);
    await invoices.save(issued);
    return { invoice, serviceFeeSat };
  }

  /** Never throws. */
  async fetchLightningLimits(): Promise<LightningPaymentLimitsResponse> {
    const [receive, send] = await Promise.all([this._receiveLimits(), this._sendLimits()]);
    return {
      receive: { ...receive, maxZeroConfSat: 0 },
      send: { ...send, maxZeroConfSat: 0 },
    };
  }

  private _requireLnurl() {
    if (!this._wallet || !this._lnurl) throw new Error('Ark wallet not initialized');
    return this._lnurl;
  }

  /** This account's LNURL receiver, claimed on first use. Off where Lightning is off. */
  private _lnurlReceiver() {
    if (!arkadeLightningEnabled) throw new Error(LIGHTNING_RECEIVE_UNAVAILABLE_MESSAGE);
    const { receivers } = this._requireLnurl();
    assert(this._wallet, 'Ark wallet not initialized');
    return receivers.get(this._wallet);
  }

  /**
   * The `lightning` rail's bounds from the LNURL server, bounded in time. On failure: the last
   * ones read in this session, else the defaults.
   */
  private async _receiveLimits(): Promise<{ minSat: number; maxSat: number }> {
    const fallback = { ...(this._lastReceiveLimits ?? DEFAULT_RECEIVE_LIMITS) };
    if (!arkadeLightningEnabled || !this._wallet || !this._lnurl) return fallback;
    try {
      const read = (async () => lightningReceiveLimits(await (await this._lnurlReceiver()).payRequest()))();
      const limits = await withTimeout(read, LNURL_READ_TIMEOUT_MS);
      if (!limits) return fallback;
      this._lastReceiveLimits = limits;
      return { ...limits };
    } catch (error) {
      console.log('ARKADE lightning receive limits error:', error);
      return fallback;
    }
  }

  /**
   * Mainnet: the pinned card's `bolt11` market. Mutinynet: the `bolt11` markets the swap client
   * resolves from the registry, falling back to the card when that read fails or finds none.
   */
  private async _sendLimits(): Promise<{ minSat: number; maxSat: number }> {
    const client = this._swapClient;
    if (this._arkadeNetwork === NETWORK_ARK || !client) return { ...ARKADE_LIGHTNING_SEND_LIMITS };
    try {
      const markets = await Promise.race([client.markets(), sleep(MARKETS_READ_TIMEOUT_MS).then(() => [])]);
      return bolt11SendLimits(markets) ?? { ...ARKADE_LIGHTNING_SEND_LIMITS };
    } catch (error) {
      console.log('ARKADE lightning markets read error:', error);
      return { ...ARKADE_LIGHTNING_SEND_LIMITS };
    }
  }

  /** Whether an invoice this wallet issued is paid. One it didn't issue: `false`. */
  async isInvoicePaid(invoice: string): Promise<boolean> {
    const issued = await this._requireLnurl().invoices.findByBolt11(normalizeBolt11(invoice));
    return issued ? this.isInvoicePaidByHash(issued.paymentHash) : false;
  }

  /**
   * A stored paid mark answers with no request. Otherwise one look at the server's verify URL, even
   * for an expired invoice: its row is kept for `ISSUED_INVOICE_RETENTION_MS`, so a payment nobody
   * polled for is still seen. A settled answer is stored. Unknown, unsettled, `Expired`, `Not found`
   * or unreachable: `false` (the screens poll).
   */
  async isInvoicePaidByHash(preimageHash: string): Promise<boolean> {
    const { invoices } = this._requireLnurl();
    const issued = await invoices.get(preimageHash);
    if (!issued) return false;
    if (issued.paid) return true;
    if (!arkadeLightningEnabled) return false;

    const settled = await lookUpSettlement(issued);
    if (!settled) return false;
    try {
      await invoices.markPaid(issued.paymentHash, settled.preimage);
    } catch (error) {
      // it is paid either way; the next check asks the server again
      globalThis.handleError?.(error, 'ark-wallet.ts');
      console.log('ARKADE lnurl: failed to store a paid mark:', error);
    }
    return true;
  }

  /**
   * Quote a BOLT11 send: refuse what needs no solver, ask Arkade's solver for binding terms and
   * refuse a fee above `maxFeePercentage` of the amount. Nothing is persisted, funded or watched,
   * so an abandoned quote costs nothing. The `Quote` is held here for `payLightningQuote`.
   * Refusals are `LightningRefusal`s; other errors (solver timeout, Nostr unreachable) can be retried.
   */
  async quoteLightningInvoice(invoice: string, maxFeePercentage: number = 1): Promise<LightningSendQuote> {
    const client = this._swapClient;
    if (!client) throw new LightningRefusal(LIGHTNING_SEND_UNAVAILABLE_MESSAGE);
    const { network } = ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning;

    const checked = checkInvoice(invoice, network);
    if (await this._lnurl?.invoices.get(checked.paymentHash)) throw new LightningRefusal('This invoice was created by this wallet');
    // the send limits only: reading the receive ones would claim an LNURL receiver
    const limits = await this._sendLimits();
    if (checked.sats < limits.minSat) throw new LightningRefusal(`Minimum you can send is ${limits.minSat} sat`);
    if (checked.sats > limits.maxSat) throw new LightningRefusal(`Maximum you can send is ${limits.maxSat} sat`);
    await this._refuseIfBlocked(client, checked);

    const maxFee = maxFeeSats(checked.sats, maxFeePercentage);
    let quote: Quote;
    try {
      quote = await client.quote({ to: checked.invoice });
    } catch (error) {
      throw payRefusal(error, { sats: checked.sats, maxFee, limits });
    }
    // `pay()` checks the ceiling itself; with quote + accept we do
    if (quote.fee.amount > maxFee) throw new LightningRefusal(feeAboveMaximumMessage(maxFee));

    this._holdSendQuote(client, quote, { checked, maxFee, limits });
    return { quoteId: quote.id, amountSat: Number(quote.take.amount), feeSat: Number(quote.fee.amount), totalSat: Number(quote.give.amount), expiresAt: quote.expiresAt };
  }

  /**
   * Pay a quote from `quoteLightningInvoice`. `true` once `accept()` returns a swap that is
   * committed: the Arkade operator took our transaction and the payment is on its way, as in Arkade's own wallet.
   * Nothing is waited for after it: the solver's claim, or a refund, comes later through the swap
   * client, which outlives the send screen. An unknown quote, or one with under
   * `QUOTE_PAY_MARGIN_S` left, throws `LightningQuoteExpiredError` and calls nothing: `accept()`
   * uses the quote's expiry as the send's deadline.
   */
  async payLightningQuote(quoteId: string): Promise<boolean> {
    const client = this._swapClient;
    if (!client) throw new LightningRefusal(LIGHTNING_SEND_UNAVAILABLE_MESSAGE);
    const held = this._sendQuotes.get(quoteId);
    // one try per quote, whatever it returns
    this._sendQuotes.delete(quoteId);
    if (!held || held.client !== client || held.quote.expiresAt - Math.floor(Date.now() / 1000) < QUOTE_PAY_MARGIN_S) throw new LightningQuoteExpiredError();

    // another screen may have paid this invoice since the quote
    await this._refuseIfBlocked(client, held.checked);
    let swap: Awaited<ReturnType<SwapClient['accept']>>;
    try {
      swap = await client.accept(held.quote);
    } catch (error) {
      // the screens quote again and show the new fee
      if (isQuoteExpiryError(error)) throw new LightningQuoteExpiredError();
      throw payRefusal(error, { sats: held.checked.sats, maxFee: held.maxFee, limits: held.limits });
    }
    assertSendCommitted(swap);
    return true;
  }

  /** The quote-then-pay of the two methods above, for callers with no screen between them. */
  async payLightningInvoice(invoice: string, maxFeePercentage: number = 1): Promise<boolean> {
    const quote = await this.quoteLightningInvoice(invoice, maxFeePercentage);
    return this.payLightningQuote(quote.quoteId);
  }

  /** `swaps()` lists every swap this client wrote: one that paid this invoice, or is paying it, rules out paying again. */
  private async _refuseIfBlocked(client: SwapClient, checked: CheckedInvoice): Promise<void> {
    const previous = await blockingSwapForInvoice(client, checked);
    if (previous?.paid) throw new LightningRefusal('This invoice is already paid');
    if (previous) throw new LightningRefusal(`This invoice already has a payment in progress (${previous.swapId}). Wait for its outcome instead of paying again.`);
  }

  /** Keeps the last few unexpired quotes; an older or expired one is dropped. */
  private _holdSendQuote(client: SwapClient, quote: Quote, rest: Omit<HeldSendQuote, 'client' | 'quote'>): void {
    const now = Math.floor(Date.now() / 1000);
    for (const [id, held] of this._sendQuotes) if (held.quote.expiresAt <= now) this._sendQuotes.delete(id);
    this._sendQuotes.set(quote.id, { client, quote, ...rest });
    while (this._sendQuotes.size > MAX_HELD_SEND_QUOTES) this._sendQuotes.delete(this._sendQuotes.keys().next().value!);
  }

  allowLightning() {
    return !!this._swapClient;
  }

  async getOnchainDepositAddress(): Promise<string> {
    if (!this._wallet) throw new Error('Ark wallet not initialized');

    return await this._wallet.getBoardingAddress();
  }

  async getCommonSwaps(): Promise<CommonSwap[]> {
    if (!this._wallet) throw new Error('Ark wallet not initialized');
    if (!BlueElectrum.mainConnected) await BlueElectrum.connectMain();

    const swaps: CommonSwap[] = [];
    const network = this._arkadeNetwork;
    const transactions = await this._wallet.getTransactionHistory();

    // unclaimed swaps
    const unclaimedTxs = transactions.filter((tx) => tx.key.boardingTxid && !tx.settled);
    const txs1 = await BlueElectrum.multiGetTransactionByTxid([...unclaimedTxs.map((tx) => tx.key.boardingTxid)], true);
    const unclaimedSwaps: CommonSwap[] = unclaimedTxs.map((tx) => {
      const txDetails = txs1[tx.key.boardingTxid];
      const timestamp = tx.createdAt || new Date().getTime();
      const confirmations = txDetails.confirmations ?? 0;
      const claimable = confirmations >= 1; // claimable once the deposit confirms
      return {
        network,
        id: tx.key.boardingTxid,
        status: claimable ? 'claimable' : 'pending',
        amount: tx.amount,
        timestamp,
        direction: 'receive',
        // we only want to show confirmations for 'pending' swaps
        confirmations: !claimable ? confirmations : undefined,
        targetConfirmations: !claimable ? 1 : undefined,
      };
    });
    swaps.push(...unclaimedSwaps);

    // claimed swaps
    const claimedTxs = transactions.filter((tx) => tx.key.boardingTxid && tx.settled);
    const claimedSwaps: CommonSwap[] = claimedTxs.map((tx) => {
      const timestamp = tx.createdAt || new Date().getTime();
      return {
        network,
        id: tx.key.boardingTxid,
        status: 'confirmed',
        timestamp,
        amount: tx.amount,
        direction: 'receive',
      };
    });
    swaps.push(...claimedSwaps);

    return swaps;
  }

  async getSettledBoardingAmount(boardingTxid: string): Promise<{ txid: string; creditAmountSats: number } | null> {
    if (!this._wallet) return null;
    const txs = await this._wallet.getTransactionHistory();
    const tx = txs.find((t) => t.key.boardingTxid === boardingTxid && t.settled);
    if (!tx) return null;
    return { txid: tx.key.arkTxid || tx.key.commitmentTxid, creditAmountSats: tx.amount };
  }

  async claimDepositArk(txid: string): Promise<{ txid: string; creditAmountSats?: number }> {
    if (!this._wallet) throw new Error('Ark wallet not initialized');

    const boardingUtxos = (await this._wallet.getBoardingUtxos()).filter((utxo) => utxo.txid === txid);
    if (boardingUtxos.length === 0) {
      // The SDK's VtxoManager auto-settles boarding UTXOs in the background. If it won the
      // race with this manual claim, report the settled deposit instead of asking
      // Ramps.onboard() to settle an empty input set (which would fail on fees >= value).
      // When the deposit is merely not yet visible to the indexer, neither branch fires and
      // the caller sees a retryable message rather than an SDK internals error.
      const settled = await this.getSettledBoardingAmount(txid);
      if (settled) return settled;
      throw new Error('Boarding deposit is not claimable right now: it may already have been settled automatically, or the indexer has not caught up yet. Try again shortly.');
    }

    const { fees } = await this._wallet.arkProvider.getInfo();
    const resultTxid = await new Ramps(this._wallet).onboard(fees, boardingUtxos);

    // Look up the post-fee credited amount from the resulting VTXO
    // Retry with delay — indexer may not have processed the new VTXO immediately
    let creditAmountSats: number | undefined;
    try {
      for (let i = 0; i < 5; i++) {
        await sleep(2000);
        const txs = await this._wallet.getTransactionHistory();
        const resultTx = txs.find((tx) => tx.key.arkTxid === resultTxid || tx.key.commitmentTxid === resultTxid);
        if (resultTx) {
          creditAmountSats = resultTx.amount;
          break;
        }
      }
    } catch (e) {
      // Non-critical — dedup will still work via receiveTransferId
      /* ignore */
    }

    return { txid: resultTxid, creditAmountSats };
  }

  /**
   * Static method to validate ARK addresses
   * Uses ArkAddress.decode from @arkade-os/sdk to validate the address format
   * @param address The address to validate
   * @returns true if the address is valid, false otherwise
   */
  static isAddressValid(address: string): boolean {
    try {
      ArkAddress.decode(address);
      return true;
    } catch (error) {
      return false;
    }
  }

  isAddressValid(address: string): boolean {
    return ArkWallet.isAddressValid(address);
  }
}
