import assert from 'assert';
import { test, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { MAX_PAGE_SIZE, type ExtendedCoin, type ExtendedVirtualCoin } from '@arkade-os/sdk';

import { ArkWallet } from '../../class/wallets/ark-wallet';
import { serializeUtxo, serializeVtxo } from '../../class/wallets/arkade-storage';
import { NETWORK_ARK_MUTINYNET } from '../../types/networks';
import { TEST_MNEMONIC, makeMemoryStorage, makeSdkWalletStub } from './arkade-test-utils';

const { createMock } = vi.hoisted(() => ({ createMock: vi.fn() }));

vi.mock('@arkade-os/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arkade-os/sdk')>();
  return {
    ...actual,
    Wallet: class extends actual.Wallet {
      static create = createMock;
    },
  };
});

const NAMESPACE = `ark-sdk-v2:${bytesToHex(sha256('https://mutinynet.arkade.sh')).slice(0, 16)}:account_0`;
const OFFCHAIN_ADDRESS = 'ark1legacyoffchain';
const BOARDING_ADDRESS = 'ark1legacyboarding';

const tapLeaf = () => {
  const internalKey = new Uint8Array(32).fill(9);
  return [{ version: 192, internalKey, merklePath: [] as Uint8Array[] }, new Uint8Array([0x51])] as ExtendedVirtualCoin['proofTapLeafScript'];
};

const coin = { value: 2100, tapTree: new Uint8Array([1, 2, 3]), forfeitTapLeafScript: tapLeaf(), proofTapLeafScript: tapLeaf(), status: { confirmed: true, block_time: 1756199879 } };

const vtxo = (txid: string) =>
  ({
    ...coin,
    txid,
    vout: 0,
    createdAt: new Date(1756199879000),
    script: '5120' + '00'.repeat(32),
    isUnrolled: false,
    isSwept: false,
    isPreconfirmed: false,
    commitmentTxIds: [],
  }) as ExtendedVirtualCoin;

/** The 0.4.42 codec wrote `intentTapLeafScript` where 0.5 writes `proofTapLeafScript`. */
const withIntentLeaf = (row: unknown): Record<string, unknown> => {
  const stored = row as Record<string, unknown>;
  stored.intentTapLeafScript = stored.proofTapLeafScript;
  delete stored.proofTapLeafScript;
  return stored;
};

/** A 0.4.42 VTXO row: `virtualStatus` and no flat fields. */
const legacyVtxoRow = (txid: string) => {
  const stored = withIntentLeaf(serializeVtxo(vtxo(txid)));
  stored.virtualStatus = { state: 'settled', batchExpiry: 1756286279000, commitmentTxIds: [] };
  for (const field of ['isSwept', 'isPreconfirmed', 'isUnrolled', 'commitmentTxIds', 'expiresAt']) delete stored[field];
  return stored;
};

const legacyContract = (script: string, type: string) => ({ type, params: {}, script, address: BOARDING_ADDRESS, state: 'active', createdAt: 1756199879000 });

/**
 * A 0.4.42 Layerz data dump: old VTXO, UTXO and transaction rows, a boarding contract,
 * a stale sync cursor and the Boltz swap rows step 6 still needs. No real device dump
 * was available, so the rows are built in the exact shape the 0.4.42 codec wrote.
 */
const legacyDump = (): Record<string, string> => {
  return {
    [`${NAMESPACE}:wallet:addresses`]: JSON.stringify([OFFCHAIN_ADDRESS, BOARDING_ADDRESS]),
    [`${NAMESPACE}:wallet:vtxos:${OFFCHAIN_ADDRESS}`]: JSON.stringify([legacyVtxoRow('a'.repeat(64))]),
    [`${NAMESPACE}:wallet:utxos:${BOARDING_ADDRESS}`]: JSON.stringify([withIntentLeaf(serializeUtxo({ ...coin, txid: 'b'.repeat(64), vout: 0 } as ExtendedCoin))]),
    [`${NAMESPACE}:wallet:txs:${OFFCHAIN_ADDRESS}`]: JSON.stringify([
      { key: { boardingTxid: '', commitmentTxid: '', arkTxid: 'd'.repeat(64) }, type: 'RECEIVED', amount: 2100, settled: true, createdAt: 1756199879000 },
    ]),
    [`${NAMESPACE}:wallet:state`]: JSON.stringify({ lastSyncTime: 1756199879000 }),
    [`${NAMESPACE}:contracts`]: JSON.stringify([legacyContract('5120aa', 'boarding'), legacyContract('5120bb', 'default')]),
    [`${NAMESPACE}:swaps:reverse`]: JSON.stringify([{ id: 'rev1', type: 'reverse', status: 'invoice.settled' }]),
    [`${NAMESPACE}:swaps:submarine`]: JSON.stringify([{ id: 'sub1', type: 'submarine', status: 'invoice.pending' }]),
    [`${NAMESPACE}:swaps:chain`]: '[]',
  };
};

test('a 0.4.42 data dump upgrades in place once: coin caches wiped, contracts and swap rows untouched', async () => {
  const cache = legacyDump();
  const keptRows = Object.fromEntries(Object.entries(cache).filter(([key]) => key.includes(':swaps:') || key.endsWith(':contracts')));
  const storage = makeMemoryStorage(cache);

  let capturedConfig: any;
  const clearSyncCursor = vi.fn(async () => {});
  const restore = vi.fn(async () => {});
  const sdkWallet = makeSdkWalletStub({ clearSyncCursor, restore });
  createMock.mockReset();
  createMock.mockImplementation(async (config: any) => {
    capturedConfig = config;
    // Wallet.create (migrateLegacyUtxos) must find the coin caches already empty, and the contracts intact.
    const legacyUtxos = await config.storage.walletRepository.getUtxosPage(BOARDING_ADDRESS, { limit: MAX_PAGE_SIZE });
    assert.strictEqual(legacyUtxos.items.length, 0, 'the 0.4 UTXO rows must be gone before the SDK boots');
    const contracts = await config.storage.contractRepository.getContractsPage(undefined, { limit: MAX_PAGE_SIZE });
    assert.strictEqual(contracts.items.length, 2);
    return sdkWallet;
  });

  const boot = async () => {
    const w = new ArkWallet();
    w.setSecret(TEST_MNEMONIC);
    w.setArkadeNetwork(NETWORK_ARK_MUTINYNET);
    await w.init(storage);
  };
  await boot();

  // 0.5 config: renamed provider, no delegate
  assert.ok(capturedConfig.operatorProvider);
  assert.ok(!capturedConfig.arkProvider);
  assert.ok(!capturedConfig.delegateProvider);

  // every coin cache of every tracked address is empty; the indexer and the chain refill them
  for (const address of [OFFCHAIN_ADDRESS, BOARDING_ADDRESS]) {
    for (const bucket of ['vtxos', 'utxos', 'txs']) {
      assert.strictEqual(cache[`${NAMESPACE}:wallet:${bucket}:${address}`], '[]', `${bucket} of ${address}`);
    }
  }

  // flags are written only after the pieces succeeded
  assert.strictEqual(JSON.parse(cache[`${NAMESPACE}:upgrade:sdk05V1`]), true);
  assert.strictEqual(JSON.parse(cache[`${NAMESPACE}:bootstrap:restoredV1`]), true);

  // contracts (the Boltz HTLCs awaiting refund) and step 6's swap rows stay, byte for byte
  for (const [key, value] of Object.entries(keptRows)) assert.strictEqual(cache[key], value, `${key} must stay untouched`);

  // a second boot runs neither the upgrade nor the restore again, and keeps a fresh SDK row
  const fresh = JSON.stringify([serializeVtxo(vtxo('c'.repeat(64)))]);
  cache[`${NAMESPACE}:wallet:vtxos:${OFFCHAIN_ADDRESS}`] = fresh;
  await boot();
  assert.strictEqual(clearSyncCursor.mock.calls.length, 1);
  assert.strictEqual(restore.mock.calls.length, 1);
  assert.strictEqual(cache[`${NAMESPACE}:wallet:vtxos:${OFFCHAIN_ADDRESS}`], fresh);
});
