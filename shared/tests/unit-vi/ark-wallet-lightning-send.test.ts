import assert from 'assert';
import type { Outcome } from '@arkade-os/swap';
import bolt11 from 'bolt11';
import { test, vi } from 'vitest';

import { LIGHTNING_SEND_UNAVAILABLE_MESSAGE } from '../../class/wallets/ark-lightning';
import { ArkWallet } from '../../class/wallets/ark-wallet';
import { IStorage } from '../../types/IStorage';
import { NETWORK_ARK } from '../../types/networks';

// The SDK wallet and the swap client are faked: these tests pin how ArkWallet drives the client.
const { walletCreateMock, createSwapClientMock } = vi.hoisted(() => ({ walletCreateMock: vi.fn(), createSwapClientMock: vi.fn() }));

vi.mock('@arkade-os/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arkade-os/sdk')>();
  return {
    ...actual,
    Wallet: class extends actual.Wallet {
      static create = walletCreateMock;
    },
  };
});
vi.mock('@arkade-os/swap', async (importOriginal) => ({ ...(await importOriginal<typeof import('@arkade-os/swap')>()), createSwapClient: createSwapClientMock }));

const HASH = 'ab'.repeat(32);
const encoded = bolt11.encode({
  satoshis: 1000,
  tags: [
    { tagName: 'payment_hash', data: HASH },
    { tagName: 'payment_secret', data: '11'.repeat(32) },
    { tagName: 'description', data: 'test' },
  ],
});
const INVOICE = bolt11.sign(encoded, 'e126f68f7eafcc8b74f54d269fe206be715000f94dac067d1c04a8ca3b2db734').paymentRequest!;

type Listener = (update: { swap: { id: string }; outcome: Outcome }) => void;

/** `emit` replays an outcome of the paid swap to whoever subscribed. */
const makeClient = (ready: Promise<void> = Promise.resolve()) => {
  let listener: Listener = () => {};
  return {
    ready,
    swaps: vi.fn(async () => [] as unknown[]),
    pay: vi.fn(async () => ({ kind: 'swap', swap: { id: 'swap-1' } })),
    onUpdate: vi.fn((fn: Listener) => {
      listener = fn;
      return () => {};
    }),
    emit: (outcome: Outcome) => listener({ swap: { id: 'swap-1' }, outcome }),
    [Symbol.asyncDispose]: vi.fn(async () => {}),
  };
};

const makeWallet = async (client = makeClient()) => {
  walletCreateMock.mockResolvedValue({ restore: async () => {}, clearSyncCursor: async () => {}, dispose: async () => {} });
  createSwapClientMock.mockReturnValue(client);
  const w = new ArkWallet();
  w.setSecret('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
  w.setArkadeNetwork(NETWORK_ARK);
  const cache: Record<string, string> = {};
  const storage: IStorage = {
    async setItem(key: string, value: string) {
      cache[key] = value;
    },
    async getItem(key: string) {
      return cache[key];
    },
  };
  await w.init(storage);
  return w;
};

test('an invoice already paid, or with a payment in progress, is refused before paying', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const swapWith = (outcome: Outcome) => [{ id: 'old-swap', outcome, route: { take: { instrument: { kind: 'invoice', paymentHash: HASH, bolt11: INVOICE } } } }];

  client.swaps.mockResolvedValueOnce(swapWith('paid'));
  await assert.rejects(w.payLightningInvoice(INVOICE), /already paid/);
  client.swaps.mockResolvedValueOnce(swapWith('funded'));
  await assert.rejects(w.payLightningInvoice(INVOICE), /already has a payment in progress \(old-swap\)/);
  assert.strictEqual(client.pay.mock.calls.length, 0);
});

test('a send succeeds once its lockup is funded, without waiting for the solver to claim it', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const settled = vi.fn();
  const pending = w.payLightningInvoice(INVOICE).then(settled);
  await vi.waitFor(() => assert.strictEqual(client.onUpdate.mock.calls.length, 1));

  client.emit('accepted');
  client.emit('funding');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.strictEqual(settled.mock.calls.length, 0);

  client.emit('funded');
  await pending;
  assert.deepStrictEqual(settled.mock.calls, [[true]]);
});

test('a rejecting ready is reported and turns Lightning send off', async () => {
  const handleError = vi.fn();
  const previous = globalThis.handleError;
  globalThis.handleError = handleError;
  try {
    const failure = new Error('repository unreadable');
    const client = makeClient(Promise.reject(failure));
    const w = await makeWallet(client);
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.ok(handleError.mock.calls.some(([error]) => error === failure));
    assert.strictEqual(w.allowLightning(), false);
    assert.strictEqual(client[Symbol.asyncDispose].mock.calls.length, 1);
    await assert.rejects(w.payLightningInvoice(INVOICE), (error: Error) => error.message === LIGHTNING_SEND_UNAVAILABLE_MESSAGE);
  } finally {
    globalThis.handleError = previous;
  }
});

test('createSwapClient throwing leaves Lightning off without failing init()', async () => {
  createSwapClientMock.mockImplementationOnce(() => {
    throw new Error('bad config');
  });
  const w = await makeWallet();
  assert.strictEqual(w.allowLightning(), false);
  await assert.rejects(w.payLightningInvoice(INVOICE), (error: Error) => error.message === LIGHTNING_SEND_UNAVAILABLE_MESSAGE);
});
