import {
  ArkTransaction,
  assertPageRequest,
  pageContracts,
  pageOutpoints,
  pageResult,
  pageTransactionHistory,
  utxoEntries,
  type Contract,
  type ContractFilter,
  type ContractRepository,
  type ExtendedCoin,
  type ExtendedVirtualCoin,
  type Outpoint,
  type PageRequest,
  type PageResult,
  type TransactionHistoryPageCursor,
  type TransactionHistoryPageFilter,
  type WalletRepository,
  type WalletState,
} from '@arkade-os/sdk';
import type { AssetSwap, AssetSwapRepository, MarketsCacheEntry, RfqSwapPageCursor, RfqSwapPageFilter, SwapRecord } from '@arkade-os/swap';
import { claimedFunding } from '@arkade-os/swap/advanced';
import type { RfqSwapRecord } from '@arkade-os/swap/protocol';

import { MutationQueue, ArkadeStorageReadError, NamespacedStorage } from './arkade-storage';

const mergeByKey = <T>(existing: T[], incoming: T[], toKey: (value: T) => string): T[] => {
  const next = new Map<string, T>();

  existing.forEach((value) => next.set(toKey(value), value));
  incoming.forEach((value) => next.set(toKey(value), value));

  return [...next.values()];
};

// --- LayerzWalletRepository ---

/**
 * WalletRepository v2 over Layerz's IStorage, with the `saveUtxos(Map)` overload and the same
 * namespace/keys as 0.4. Paged reads go through the SDK's own page functions, as its
 * InMemoryWalletRepository's do.
 * The optional script-based VTXO methods are omitted: the SDK falls back to address buckets.
 */
export class LayerzWalletRepository implements WalletRepository {
  readonly version = 2 as const;

  private mutations = new MutationQueue();

  constructor(private readonly storage: NamespacedStorage) {}

  async clear(): Promise<void> {
    const addresses = await this.storage.readTrackedAddresses();
    await Promise.all(addresses.flatMap((address) => [this.storage.writeVtxos(address, []), this.storage.writeUtxos(address, []), this.storage.writeTransactions(address, [])]));
    await this.storage.writeJson('wallet:state', null);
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
    return pageTransactionHistory(await this.storage.readTransactions(filter.address), filter, page);
  }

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
    return this.mutations.mutate(operation);
  }
}

// --- LayerzContractRepository ---

type StoredContract = Contract & { expiresAt?: number };

export class LayerzContractRepository implements ContractRepository {
  readonly version = 4 as const;

  private mutations = new MutationQueue();

  constructor(private readonly storage: NamespacedStorage) {}

  async clear(): Promise<void> {
    await this.mutate(async () => this.writeContracts([]));
  }

  async getContractsPage(filter: ContractFilter | undefined, page: PageRequest): Promise<PageResult<Contract>> {
    return pageContracts(await this.readContracts(), filter, page);
  }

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
    return this.mutations.mutate(operation);
  }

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

// --- LayerzAssetSwapRepository ---

export const SWAP_STORAGE_KEYS = {
  records: 'swap-client:v1:records',
  rfq: 'swap-client:v1:rfq',
  assetSwaps: 'swap-client:v1:assetSwaps',
  scannedTxids: 'swap-client:v1:scannedTxids',
  markets: 'swap-client:v1:markets',
} as const;

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const pageById = <Item>(items: Item[], page: PageRequest, idOf: (item: Item) => string): PageResult<Item> => {
  assertPageRequest(page);
  const rows = items
    .filter((item) => page.after === undefined || idOf(item) > page.after)
    .sort((a, b) => compareStrings(idOf(a), idOf(b)))
    .slice(0, page.limit + 1);
  return pageResult(rows, page.limit, idOf);
};

const marketsKey = (network: string, registry: string): string => `${network}|${registry}`;

export class LayerzAssetSwapRepository implements AssetSwapRepository {
  readonly version = 6 as const;
  private mutations = new MutationQueue();

  constructor(private readonly storage: NamespacedStorage) {}

  async saveSwap(swap: AssetSwap): Promise<void> {
    await this.mutate(async () => {
      await this.writeRows(
        SWAP_STORAGE_KEYS.assetSwaps,
        upsert(await this.readAssetSwaps(), swap, (row) => row.id)
      );
    });
  }

  async getAssetSwapsPage(page: PageRequest): Promise<PageResult<AssetSwap>> {
    return pageById(await this.readAssetSwaps(), page, (swap) => swap.id);
  }

  async saveRfqSwap(record: RfqSwapRecord): Promise<void> {
    await this.mutate(async () => {
      await this.writeRows(
        SWAP_STORAGE_KEYS.rfq,
        upsert(await this.readRfq(), record, (row) => row.rfqId)
      );
    });
  }

  async getRfqSwap(rfqId: string): Promise<RfqSwapRecord | undefined> {
    return (await this.readRfq()).find((record) => record.rfqId === rfqId);
  }

  async getRfqSwapsPage(filter: RfqSwapPageFilter, page: PageRequest<RfqSwapPageCursor>): Promise<PageResult<RfqSwapRecord, RfqSwapPageCursor>> {
    assertPageRequest(page);
    if (filter.since !== undefined && (!Number.isSafeInteger(filter.since) || filter.since < 0)) {
      throw new RangeError('RFQ history since must be non-negative Unix seconds');
    }
    const after = page.after;
    const rows = (await this.readRfq())
      .filter(
        (record) =>
          (filter.state === undefined || record.state === filter.state) &&
          (filter.since === undefined || record.updatedAt >= filter.since) &&
          (after === undefined || record.updatedAt > after.updatedAt || (record.updatedAt === after.updatedAt && record.rfqId > after.rfqId))
      )
      .sort((a, b) => a.updatedAt - b.updatedAt || compareStrings(a.rfqId, b.rfqId))
      .slice(0, page.limit + 1);
    return pageResult(rows, page.limit, (record) => ({ updatedAt: record.updatedAt, rfqId: record.rfqId }));
  }

  async removeRfqSwap(rfqId: string): Promise<void> {
    await this.mutate(async () => {
      await this.writeRows(
        SWAP_STORAGE_KEYS.rfq,
        (await this.readRfq()).filter((record) => record.rfqId !== rfqId)
      );
    });
  }

  async saveSwapRecord(record: SwapRecord): Promise<void> {
    await this.mutate(async () => {
      await this.writeRows(
        SWAP_STORAGE_KEYS.records,
        upsert(await this.readRecords(), record, (row) => row.id)
      );
    });
  }

  async createSwapRecordIfAbsent(record: SwapRecord): Promise<boolean> {
    return this.mutate(async () => {
      const records = await this.readRecords();
      if (records.some((existing) => existing.id === record.id)) return false;
      await this.writeRows(SWAP_STORAGE_KEYS.records, [...records, record]);
      return true;
    });
  }

  async claimSwapFunding(id: string): Promise<boolean> {
    return this.mutate(async () => {
      const records = await this.readRecords();
      const index = records.findIndex((record) => record.id === id);
      const claimed = index === -1 ? undefined : claimedFunding(records[index]);
      if (!claimed) return false;
      const next = [...records];
      next[index] = claimed;
      await this.writeRows(SWAP_STORAGE_KEYS.records, next);
      return true;
    });
  }

  async getSwapRecord(id: string): Promise<SwapRecord | undefined> {
    return (await this.readRecords()).find((record) => record.id === id);
  }

  async getSwapRecordsPage(page: PageRequest): Promise<PageResult<SwapRecord>> {
    return pageById(await this.readRecords(), page, (record) => record.id);
  }

  async removeSwapRecord(id: string): Promise<void> {
    await this.mutate(async () => {
      await this.writeRows(
        SWAP_STORAGE_KEYS.records,
        (await this.readRecords()).filter((record) => record.id !== id)
      );
    });
  }

  async getScannedTxids(): Promise<Set<string>> {
    return new Set(await this.readScanned());
  }

  async markTxidsScanned(txids: Iterable<string>): Promise<void> {
    const incoming = [...txids];
    await this.mutate(async () => {
      const scanned = new Set(await this.readScanned());
      const before = scanned.size;
      for (const txid of incoming) scanned.add(txid);
      if (scanned.size !== before) await this.writeRows(SWAP_STORAGE_KEYS.scannedTxids, [...scanned]);
    });
  }

  async getCachedMarkets(network: string, registry: string): Promise<MarketsCacheEntry | undefined> {
    return (await this.readMarkets())[marketsKey(network, registry)];
  }

  async saveCachedMarkets(network: string, registry: string, entry: MarketsCacheEntry): Promise<void> {
    await this.mutate(async () => {
      const markets = await this.readMarkets();
      markets[marketsKey(network, registry)] = entry;
      await this.storage.writeJson(SWAP_STORAGE_KEYS.markets, markets);
    });
  }

  async clear(): Promise<void> {
    await this.mutate(async () => {
      await Promise.all([
        this.writeRows(SWAP_STORAGE_KEYS.records, []),
        this.writeRows(SWAP_STORAGE_KEYS.rfq, []),
        this.writeRows(SWAP_STORAGE_KEYS.assetSwaps, []),
        this.writeRows(SWAP_STORAGE_KEYS.scannedTxids, []),
        this.storage.writeJson(SWAP_STORAGE_KEYS.markets, {}),
      ]);
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {}

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.mutate(operation);
  }

  private writeRows(key: string, rows: unknown[]): Promise<void> {
    return this.storage.writeJson(key, rows);
  }

  private async readList(key: string): Promise<unknown[]> {
    const parsed = await this.storage.readJsonStrict(key);
    if (parsed === undefined || parsed === null) return [];
    if (!Array.isArray(parsed)) throw new ArkadeStorageReadError(key, new TypeError('expected an array'));
    return parsed;
  }

  private async readRows<T>(key: string, isValid: (row: Row) => boolean): Promise<T[]> {
    const rows: T[] = [];
    for (const row of await this.readList(key)) {
      if (isRow(row) && isValid(row)) rows.push(row as T);
      else console.warn('ARKADE swap storage: skipping a malformed row in', key);
    }
    return rows;
  }

  private readRecords(): Promise<SwapRecord[]> {
    return this.readRows<SwapRecord>(SWAP_STORAGE_KEYS.records, (row) => typeof row.id === 'string');
  }

  private readAssetSwaps(): Promise<AssetSwap[]> {
    return this.readRows<AssetSwap>(SWAP_STORAGE_KEYS.assetSwaps, (row) => typeof row.id === 'string');
  }

  private readRfq(): Promise<RfqSwapRecord[]> {
    return this.readRows<RfqSwapRecord>(SWAP_STORAGE_KEYS.rfq, (row) => typeof row.rfqId === 'string' && typeof row.updatedAt === 'number');
  }

  private async readScanned(): Promise<string[]> {
    return (await this.readList(SWAP_STORAGE_KEYS.scannedTxids)).filter((txid): txid is string => typeof txid === 'string');
  }

  private async readMarkets(): Promise<Record<string, MarketsCacheEntry>> {
    const parsed = await this.storage.readJsonStrict(SWAP_STORAGE_KEYS.markets);
    if (parsed === undefined || parsed === null) return {};
    if (!isRow(parsed)) throw new ArkadeStorageReadError(SWAP_STORAGE_KEYS.markets, new TypeError('expected an object'));
    const markets: Record<string, MarketsCacheEntry> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (isRow(entry) && Array.isArray(entry.markets) && typeof entry.fetchedAt === 'number') markets[key] = entry as unknown as MarketsCacheEntry;
    }
    return markets;
  }
}

function upsert<T>(rows: T[], row: T, keyOf: (row: T) => string): T[] {
  const key = keyOf(row);
  const index = rows.findIndex((existing) => keyOf(existing) === key);
  if (index === -1) return [...rows, row];
  const next = [...rows];
  next[index] = row;
  return next;
}

// --- LnurlInvoiceStore ---

export const ISSUED_INVOICE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const LNURL_INVOICES_KEY = 'lnurl:v1:invoices';

export type IssuedInvoice = {
  paymentHash: string;
  bolt11: string;
  verify: string;
  amountSat: number;
  createdAt: number;
  expiresAt: number;
  paid?: boolean;
  preimage?: string;
};

const isIssuedInvoice = (value: unknown): value is IssuedInvoice => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.paymentHash === 'string' &&
    typeof row.bolt11 === 'string' &&
    typeof row.verify === 'string' &&
    typeof row.amountSat === 'number' &&
    typeof row.createdAt === 'number' &&
    typeof row.expiresAt === 'number'
  );
};

export class LnurlInvoiceStore {
  private mutations = new MutationQueue();

  constructor(
    private readonly storage: NamespacedStorage,
    private readonly now: () => number = () => Date.now()
  ) {}

  async get(paymentHash: string): Promise<IssuedInvoice | undefined> {
    const hash = paymentHash.toLowerCase();
    return (await this.read()).find((row) => row.paymentHash === hash);
  }

  async findByBolt11(bolt11: string): Promise<IssuedInvoice | undefined> {
    const invoice = normalizeBolt11(bolt11);
    return (await this.read()).find((row) => row.bolt11 === invoice);
  }

  async assertReadable(): Promise<void> {
    await this.read();
  }

  async save(invoice: IssuedInvoice): Promise<void> {
    await this.mutate(async () => {
      const rows = await this.read();
      const index = rows.findIndex((row) => row.paymentHash === invoice.paymentHash);
      await this.write(index === -1 ? [...rows, invoice] : rows.map((row, i) => (i === index ? invoice : row)));
    });
  }

  async markPaid(paymentHash: string, preimage?: string): Promise<void> {
    await this.mutate(async () => {
      const rows = await this.read();
      await this.write(rows.map((row) => (row.paymentHash === paymentHash ? { ...row, paid: true, ...(preimage ? { preimage } : {}) } : row)));
    });
  }

  private async read(): Promise<IssuedInvoice[]> {
    const parsed = await this.storage.readJsonStrict(LNURL_INVOICES_KEY);
    if (parsed === undefined || parsed === null) return [];
    if (!Array.isArray(parsed)) throw new ArkadeStorageReadError(LNURL_INVOICES_KEY, new Error('not an array'));
    return parsed.filter((row): row is IssuedInvoice => {
      if (isIssuedInvoice(row)) return true;
      console.log('ARKADE lnurl: skipping a malformed issued invoice', row);
      return false;
    });
  }

  private async write(rows: IssuedInvoice[]): Promise<void> {
    const now = this.now();
    await this.storage.writeJson(
      LNURL_INVOICES_KEY,
      rows.filter((row) => row.expiresAt + ISSUED_INVOICE_RETENTION_MS > now)
    );
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.mutate(operation);
  }
}

export const normalizeBolt11 = (bolt11: string): string =>
  bolt11
    .trim()
    .replace(/^lightning:/i, '')
    .toLowerCase();
