import { assertPageRequest, pageResult, type PageRequest, type PageResult } from '@arkade-os/sdk';
import type { AssetSwap, AssetSwapRepository, MarketsCacheEntry, RfqSwapPageCursor, RfqSwapPageFilter, SwapRecord } from '@arkade-os/swap';
import { claimedFunding } from '@arkade-os/swap/advanced';
import type { RfqSwapRecord } from '@arkade-os/swap/protocol';

import { ArkadeStorageReadError, NamespacedStorage } from './arkade-namespaced-storage';

/**
 * Keys under the wallet's `ark-sdk-v2:<network>:account_N` namespace. Deliberately not under
 * `swaps:`: the Boltz rows (`swaps:reverse|submarine|chain`) must stay readable and untouched
 * until stranded sends are refunded (decision 3).
 */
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

/** As the SDK's in-memory repository pages its maps: by id, `after` exclusive. */
const pageById = <Item>(items: Item[], page: PageRequest, idOf: (item: Item) => string): PageResult<Item> => {
  assertPageRequest(page);
  const rows = items
    .filter((item) => page.after === undefined || idOf(item) > page.after)
    .sort((a, b) => compareStrings(idOf(a), idOf(b)))
    .slice(0, page.limit + 1);
  return pageResult(rows, page.limit, idOf);
};

const marketsKey = (network: string, registry: string): string => `${network}|${registry}`;

/**
 * `AssetSwapRepository` v6 over Layerz's IStorage, in the wallet's own namespace (decision 2).
 *
 * - One key per collection, markets included, so a write touches only what it changes.
 * - Every read-modify-write runs through one queue, which is what makes
 *   `createSwapRecordIfAbsent` and `claimSwapFunding` atomic within this JS context. Only one
 *   context may run a swap client over the same storage (see `setArkadeLightningEnabled`).
 * - A collection that exists but cannot be read **throws** and is never overwritten: these rows
 *   hold the refund and claim data of funded lockups. `client.ready` rejects on it, by design.
 *   A single malformed row is skipped and logged, as the coin codec does.
 *
 * Records are JSON-safe by the interface's contract (amounts are decimal strings).
 */
export class LayerzAssetSwapRepository implements AssetSwapRepository {
  readonly version = 6 as const;
  private mutationQueue: Promise<unknown> = Promise.resolve();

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

  /** Empties this repository's own keys only; the Boltz `swaps:*` rows are not ours to clear. */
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

  /** Storage belongs to the app; the swap client never closes an injected repository anyway. */
  async [Symbol.asyncDispose](): Promise<void> {}

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(operation);
    this.mutationQueue = run.catch(() => undefined);
    return run;
  }

  private writeRows(key: string, rows: unknown[]): Promise<void> {
    return this.storage.writeJson(key, rows);
  }

  /** The collection's rows; throws when the stored value is not a JSON array. */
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

  /** Rebuildable, so a malformed entry is dropped; an unparseable blob still throws. */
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
