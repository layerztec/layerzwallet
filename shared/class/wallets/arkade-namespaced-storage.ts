import { ArkTransaction, ExtendedCoin, ExtendedVirtualCoin } from '@arkade-os/sdk';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

import { IStorage } from '@shared/types/IStorage';
import { parseStoredTransactionList, parseStoredUtxoList, parseStoredVtxoList, stringifyTransactionList, stringifyUtxoList, stringifyVtxoList } from './ark-wallet-storage';

/** The namespace prefix every persisted Arkade row lives under. Changing it orphans stored state. */
const ARKADE_STORAGE_PREFIX = 'ark-sdk-v2';

/** A stored value that exists but cannot be read. Never overwrite what raised it. */
export class ArkadeStorageReadError extends Error {
  constructor(
    readonly key: string,
    readonly reason: unknown
  ) {
    super(`ARKADE storage: ${key} is unreadable (${reason instanceof Error ? reason.message : String(reason)})`);
    this.name = 'ArkadeStorageReadError';
  }
}

/**
 * Small helper that scopes app storage to one Arkade wallet instance.
 *
 * The same app can hold multiple Arkade accounts and even different Arkade operators.
 * This wrapper prevents their persisted SDK state from overwriting each other.
 */
export class NamespacedStorage {
  private readonly namespace: string;

  constructor(
    private readonly storage: IStorage,
    operatorUrl: string,
    accountNumber: number
  ) {
    const networkId = bytesToHex(sha256(operatorUrl)).slice(0, 16);
    this.namespace = `${ARKADE_STORAGE_PREFIX}:${networkId}:account_${accountNumber}`;
  }

  private key(suffix: string) {
    return `${this.namespace}:${suffix}`;
  }

  async readJson<T>(suffix: string, fallback: T): Promise<T> {
    const raw = await this.storage.getItem(this.key(suffix));
    if (!raw) return fallback;

    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null) return fallback;
      return parsed as T;
    } catch (error) {
      console.error('ARKADE storage: failed to read', this.key(suffix), error);
      return fallback;
    }
  }

  /**
   * `undefined` when the key is absent; **throws** when it holds something that is not JSON.
   * For state whose loss is not recoverable (swap records hold refund and claim data): a
   * lenient fallback would let the next write replace them with an empty value.
   */
  async readJsonStrict(suffix: string): Promise<unknown> {
    const raw = await this.storage.getItem(this.key(suffix));
    if (raw === undefined || raw === null || raw === '') return undefined;
    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new ArkadeStorageReadError(this.key(suffix), error);
    }
  }

  async writeJson(suffix: string, value: unknown): Promise<void> {
    await this.storage.setItem(this.key(suffix), JSON.stringify(value));
  }

  async readTrackedAddresses(): Promise<string[]> {
    return this.readJson<string[]>('wallet:addresses', []);
  }

  /** Empty the coin caches (VTXOs, UTXOs, transactions) of these addresses; all of them can be downloaded again. */
  async clearCoinCachesForAddresses(addresses: string[]): Promise<void> {
    const buckets = addresses.flatMap((address) => [`wallet:vtxos:${address}`, `wallet:utxos:${address}`, `wallet:txs:${address}`]);
    await Promise.all(buckets.map((bucket) => this.storage.setItem(this.key(bucket), '[]')));
  }

  async readVtxos(address: string): Promise<ExtendedVirtualCoin[]> {
    const raw = await this.storage.getItem(this.key(`wallet:vtxos:${address}`));
    if (!raw) return [];
    try {
      return parseStoredVtxoList(raw);
    } catch (error) {
      console.error('ARKADE storage: failed to parse vtxos for', address, error);
      return [];
    }
  }

  async writeVtxos(address: string, vtxos: ExtendedVirtualCoin[]): Promise<void> {
    await this.storage.setItem(this.key(`wallet:vtxos:${address}`), stringifyVtxoList(vtxos));
  }

  async readUtxos(address: string): Promise<ExtendedCoin[]> {
    const raw = await this.storage.getItem(this.key(`wallet:utxos:${address}`));
    if (!raw) return [];
    try {
      return parseStoredUtxoList(raw);
    } catch (error) {
      console.error('ARKADE storage: failed to parse utxos for', address, error);
      return [];
    }
  }

  async writeUtxos(address: string, utxos: ExtendedCoin[]): Promise<void> {
    await this.storage.setItem(this.key(`wallet:utxos:${address}`), stringifyUtxoList(utxos));
  }

  async readTransactions(address: string): Promise<ArkTransaction[]> {
    const raw = await this.storage.getItem(this.key(`wallet:txs:${address}`));
    if (!raw) return [];
    try {
      return parseStoredTransactionList(raw);
    } catch (error) {
      console.error('ARKADE storage: failed to parse transactions for', address, error);
      return [];
    }
  }

  async writeTransactions(address: string, txs: ArkTransaction[]): Promise<void> {
    await this.storage.setItem(this.key(`wallet:txs:${address}`), stringifyTransactionList(txs));
  }
}
