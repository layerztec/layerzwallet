import assert from 'assert';
import type { AssetSwap, SwapRecord } from '@arkade-os/swap';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { test } from 'vitest';

import { ArkadeStorageReadError, NamespacedStorage } from '../../class/wallets/arkade-namespaced-storage';
import { LayerzAssetSwapRepository, SWAP_STORAGE_KEYS } from '../../class/wallets/arkade-swap-repository';
import { IStorage } from '../../types/IStorage';

const OPERATOR_URL = 'https://arkade.computer';
const NAMESPACE = `ark-sdk-v2:${bytesToHex(sha256(OPERATOR_URL)).slice(0, 16)}:account_0`;

const makeRepo = (cache: Record<string, string> = {}) => {
  const storage: IStorage = {
    async setItem(key: string, value: string) {
      cache[key] = value;
    },
    async getItem(key: string) {
      return cache[key];
    },
  };
  return { cache, repo: new LayerzAssetSwapRepository(new NamespacedStorage(storage, OPERATOR_URL, 0)), keyOf: (suffix: string) => `${NAMESPACE}:${suffix}` };
};

const record = (id: string): SwapRecord => ({ id, fundingSend: 'unsent', state: 'accepted', createdAt: 1, updatedAt: 1 }) as unknown as SwapRecord;
const assetSwap = (id: string): AssetSwap => ({ id, status: 'open', createdAt: 1 }) as unknown as AssetSwap;

test('an unreadable collection throws and is never overwritten', async () => {
  const { repo, cache, keyOf } = makeRepo();
  await repo.saveSwapRecord(record('funded'));
  const corrupt = cache[keyOf(SWAP_STORAGE_KEYS.records)].slice(0, -3); // truncated write
  cache[keyOf(SWAP_STORAGE_KEYS.records)] = corrupt;

  await assert.rejects(repo.getSwapRecord('funded'), ArkadeStorageReadError);
  await assert.rejects(repo.saveSwapRecord(record('new')), ArkadeStorageReadError);
  await assert.rejects(repo.createSwapRecordIfAbsent(record('new')), ArkadeStorageReadError);
  await assert.rejects(repo.claimSwapFunding('funded'), ArkadeStorageReadError);
  await assert.rejects(repo.removeSwapRecord('funded'), ArkadeStorageReadError);
  assert.strictEqual(cache[keyOf(SWAP_STORAGE_KEYS.records)], corrupt);
});

test('clear() leaves the Boltz swaps:* rows byte-identical', async () => {
  const { repo, cache, keyOf } = makeRepo();
  // the rows step 6 needs, in the same namespace
  const boltzRows = {
    [keyOf('swaps:reverse')]: JSON.stringify([{ id: 'rev1', type: 'reverse', status: 'invoice.settled' }]),
    [keyOf('swaps:submarine')]: JSON.stringify([{ id: 'sub1', type: 'submarine', status: 'invoice.pending' }]),
    [keyOf('swaps:chain')]: '[]',
  };
  Object.assign(cache, boltzRows);

  await repo.saveSwapRecord(record('q'));
  await repo.saveSwap(assetSwap('a'));
  await repo.clear();

  assert.strictEqual((await repo.getSwapRecordsPage({ limit: 10 })).items.length, 0);
  for (const [key, value] of Object.entries(boltzRows)) assert.strictEqual(cache[key], value, key);
});

test('concurrent callers create a record once and claim its funding once', async () => {
  const { repo } = makeRepo();
  const created = await Promise.all([1, 2, 3].map(() => repo.createSwapRecordIfAbsent(record('q1'))));
  assert.deepStrictEqual(created, [true, false, false]);
  const claimed = await Promise.all([1, 2, 3].map(() => repo.claimSwapFunding('q1')));
  assert.deepStrictEqual(claimed, [true, false, false]);
});
