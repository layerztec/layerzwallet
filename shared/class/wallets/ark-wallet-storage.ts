import type { ArkTransaction, ExtendedCoin, ExtendedVirtualCoin } from '@arkade-os/sdk';
import { hex } from '@scure/base';
import { TaprootControlBlock } from '@scure/btc-signer';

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
  // only these three shapes are amounts; anything else (null, false, '', floats) must not coerce to 0n
  const valid =
    (typeof a.amount === 'bigint' && a.amount >= 0n) || (typeof a.amount === 'number' && Number.isSafeInteger(a.amount) && a.amount >= 0) || (typeof a.amount === 'string' && /^\d+$/.test(a.amount));
  if (!valid) throw new Error(`Malformed asset amount for ${a.assetId}`);

  return {
    assetId: a.assetId,
    amount: typeof a.amount === 'bigint' ? a.amount : BigInt(a.amount),
  };
};

/**
 * The leaf a proof signs for this coin. Read as the SDK reads it: a coin that sets the deprecated
 * 0.4 key `intentTapLeafScript` signs with it. Every coin sdk 0.5.21 builds has a proof leaf, and
 * its own codec throws on one that doesn't; do the same rather than store a guess.
 */
const proofLeafOf = (coin: ExtendedCoin): TapLeafTuple => {
  const proof = coin.intentTapLeafScript ?? coin.proofTapLeafScript;
  if (!proof) throw new Error(`Coin ${coin.txid}:${coin.vout} has no proof leaf; refusing to store it`);
  return proof;
};

// operatorKeyTweaks is not persisted, as in the SDK's own codec: it is a runtime annotation the SDK
// re-derives from the coin's contract before signing (withOperatorKeyTweaks), and only for coins that lack it.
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

/**
 * Only the current row shape is read. The 0.4 rows are wiped once on upgrade (`_prepareSdk05Upgrade`);
 * one that survives a failed wipe has no `proofTapLeafScript`, fails here and is skipped like a corrupt
 * row, and the next sync downloads the coin again.
 */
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
      // downstream code addresses transactions by tx.key, so a row without one is unusable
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
