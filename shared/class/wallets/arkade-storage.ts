import type { ArkTransaction, ExtendedCoin, ExtendedVirtualCoin } from '@arkade-os/sdk';
import { hex } from '@scure/base';
import { TaprootControlBlock } from '@scure/btc-signer';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

import { IStorage } from '@shared/types/IStorage';

/**
 * Serializes async operations so a previous run's failure does not poison later runs.
 * Callers still observe the rejection of their own operation.
 */
export class MutationQueue {
  private q: Promise<unknown> = Promise.resolve();

  mutate<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.q.then(operation);
    this.q = run.catch(() => undefined);
    return run;
  }
}

type TapLeafTuple = ExtendedVirtualCoin['proofTapLeafScript'];
type StoredTapLeaf = { cb: string; s: string };

type StoredAsset = { assetId: string; amount: string | number | bigint };

/**
 * JSON-safe VTXO row persisted in app storage (matches the @arkade-os/sdk 0.5 repository shape).
 *
 * 0.5 replaced the `intentTapLeafScript` proof leaf with `proofTapLeafScript` and the
 * `virtualStatus` blob with flat fields. `expiresAt` is a Date in memory, a timestamp here.
 */
export type StoredVtxo = Omit<
  ExtendedVirtualCoin,
  'createdAt' | 'expiresAt' | 'tapTree' | 'forfeitTapLeafScript' | 'proofTapLeafScript' | 'intentTapLeafScript' | 'extraWitness' | 'assets' | 'operatorKeyTweaks'
> & {
  createdAt: string | number;
  expiresAt?: string | number;
  tapTree: string;
  forfeitTapLeafScript: StoredTapLeaf;
  proofTapLeafScript: StoredTapLeaf;
  extraWitness?: string[];
  assets?: StoredAsset[];
};

export type StoredUtxo = Omit<ExtendedCoin, 'tapTree' | 'forfeitTapLeafScript' | 'proofTapLeafScript' | 'intentTapLeafScript' | 'extraWitness' | 'operatorKeyTweaks'> & {
  tapTree: string;
  forfeitTapLeafScript: StoredTapLeaf;
  proofTapLeafScript: StoredTapLeaf;
  extraWitness?: string[];
};

export const serializeTapLeaf = ([cb, s]: TapLeafTuple): StoredTapLeaf => ({
  cb: hex.encode(TaprootControlBlock.encode(cb)),
  s: hex.encode(s),
});

export const deserializeTapLeaf = (t: StoredTapLeaf): TapLeafTuple => {
  const cb = TaprootControlBlock.decode(hex.decode(t.cb));
  const s = hex.decode(t.s);
  return [cb, s];
};

const serializeAsset = (a: { assetId: string; amount: bigint }) => ({
  assetId: a.assetId,
  amount: a.amount.toString(),
});

const deserializeAsset = (a: StoredAsset) => {
  const valid =
    (typeof a.amount === 'bigint' && a.amount >= 0n) || (typeof a.amount === 'number' && Number.isSafeInteger(a.amount) && a.amount >= 0) || (typeof a.amount === 'string' && /^\d+$/.test(a.amount));
  if (!valid) throw new Error(`Malformed asset amount for ${a.assetId}`);

  return {
    assetId: a.assetId,
    amount: typeof a.amount === 'bigint' ? a.amount : BigInt(a.amount),
  };
};

const proofLeafOf = (coin: ExtendedCoin): TapLeafTuple => {
  const proof = coin.intentTapLeafScript ?? coin.proofTapLeafScript;
  if (!proof) throw new Error(`Coin ${coin.txid}:${coin.vout} has no proof leaf; refusing to store it`);
  return proof;
};

export const serializeVtxo = (v: ExtendedVirtualCoin): StoredVtxo => {
  const { createdAt, expiresAt, tapTree, forfeitTapLeafScript, proofTapLeafScript: _proof, intentTapLeafScript: _intent, extraWitness, assets, operatorKeyTweaks: _tweaks, ...rest } = v;
  const proof = proofLeafOf(v);
  return {
    ...rest,
    createdAt: createdAt.getTime(),
    ...(expiresAt ? { expiresAt: expiresAt.getTime() } : {}),
    tapTree: hex.encode(tapTree),
    forfeitTapLeafScript: serializeTapLeaf(forfeitTapLeafScript),
    proofTapLeafScript: serializeTapLeaf(proof),
    extraWitness: extraWitness?.map((w) => hex.encode(w)),
    assets: assets?.map(serializeAsset),
  };
};

export const serializeUtxo = (u: ExtendedCoin): StoredUtxo => {
  const { tapTree, forfeitTapLeafScript, proofTapLeafScript: _proof, intentTapLeafScript: _intent, extraWitness, operatorKeyTweaks: _tweaks, ...rest } = u;
  const proof = proofLeafOf(u);
  return {
    ...rest,
    tapTree: hex.encode(tapTree),
    forfeitTapLeafScript: serializeTapLeaf(forfeitTapLeafScript),
    proofTapLeafScript: serializeTapLeaf(proof),
    extraWitness: extraWitness?.map((w) => hex.encode(w)),
  };
};

export const serializeTransaction = (t: ArkTransaction) => ({
  ...t,
  assets: t.assets?.map(serializeAsset),
});

export const deserializeVtxo = (o: StoredVtxo): ExtendedVirtualCoin => {
  const { createdAt, expiresAt, tapTree, forfeitTapLeafScript, proofTapLeafScript, extraWitness, assets, ...rest } = o;
  return {
    ...rest,
    createdAt: new Date(createdAt),
    ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt) } : {}),
    tapTree: hex.decode(tapTree),
    forfeitTapLeafScript: deserializeTapLeaf(forfeitTapLeafScript),
    proofTapLeafScript: deserializeTapLeaf(proofTapLeafScript),
    extraWitness: extraWitness?.map((w) => hex.decode(w)),
    assets: assets?.map(deserializeAsset),
  } as ExtendedVirtualCoin;
};

export const deserializeUtxo = (o: StoredUtxo): ExtendedCoin => {
  const { tapTree, forfeitTapLeafScript, proofTapLeafScript, extraWitness, ...rest } = o;
  return {
    ...rest,
    tapTree: hex.decode(tapTree),
    forfeitTapLeafScript: deserializeTapLeaf(forfeitTapLeafScript),
    proofTapLeafScript: deserializeTapLeaf(proofTapLeafScript),
    extraWitness: extraWitness?.map((w) => hex.decode(w)),
  } as ExtendedCoin;
};

export const deserializeTransaction = (o: ArkTransaction & { assets?: StoredAsset[] }) => ({
  ...o,
  assets: o.assets?.map(deserializeAsset),
});

export const parseStoredVtxoList = (raw: string): ExtendedVirtualCoin[] => {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];

  const vtxos: ExtendedVirtualCoin[] = [];
  for (const entry of parsed) {
    try {
      vtxos.push(deserializeVtxo(entry as StoredVtxo));
    } catch (error) {
      console.warn('ARKADE storage: skipping corrupt vtxo row', (entry as { txid?: string })?.txid, error);
    }
  }
  return vtxos;
};

export const parseStoredUtxoList = (raw: string): ExtendedCoin[] => {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];

  const utxos: ExtendedCoin[] = [];
  for (const entry of parsed) {
    try {
      utxos.push(deserializeUtxo(entry as StoredUtxo));
    } catch (error) {
      console.warn('ARKADE storage: skipping corrupt utxo row', (entry as { txid?: string })?.txid, error);
    }
  }
  return utxos;
};

export const stringifyVtxoList = (vtxos: ExtendedVirtualCoin[]): string => JSON.stringify(vtxos.map(serializeVtxo));

export const stringifyUtxoList = (utxos: ExtendedCoin[]): string => JSON.stringify(utxos.map(serializeUtxo));

export const parseStoredTransactionList = (raw: string): ArkTransaction[] => {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];

  const txs: ArkTransaction[] = [];
  for (const entry of parsed) {
    const row = entry as ArkTransaction & { assets?: StoredAsset[] };
    try {
      if (!row?.key || typeof row.key !== 'object' || Array.isArray(row.key)) {
        console.warn('ARKADE storage: skipping malformed transaction row');
        continue;
      }
      txs.push(deserializeTransaction(row));
    } catch (error) {
      console.warn('ARKADE storage: skipping corrupt transaction row', row?.key?.arkTxid, error);
    }
  }
  return txs;
};

export const stringifyTransactionList = (txs: ArkTransaction[]): string => JSON.stringify(txs.map(serializeTransaction));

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
