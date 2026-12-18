import assert from 'assert';
import type { Outcome } from '@arkade-os/swap';
import { test, vi } from 'vitest';

import { LIGHTNING_SEND_UNAVAILABLE_MESSAGE } from '../../class/wallets/arkade-lightning';
import { ArkWallet } from '../../class/wallets/ark-wallet';
import { NETWORK_ARK } from '../../types/networks';
import { TEST_MNEMONIC, TEST_PAYMENT_HASH, makeInvoice, makeMemoryStorage, makeSdkWalletStub } from './arkade-test-utils';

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

const HASH = TEST_PAYMENT_HASH;
const INVOICE = makeInvoice(1000);

const makeClient = (ready: Promise<void> = Promise.resolve()) => ({
  ready,
  swaps: vi.fn(async () => [] as unknown[]),
  pay: vi.fn(async (_invoice: string, _options?: unknown) => ({ kind: 'swap', swap: { id: 'swap-1', outcome: 'funding' as Outcome } })),
  [Symbol.asyncDispose]: vi.fn(async () => {}),
});

const makeWallet = async (client = makeClient()) => {
  walletCreateMock.mockResolvedValue(makeSdkWalletStub());
  createSwapClientMock.mockReturnValue(client);
  const w = new ArkWallet();
  w.setSecret(TEST_MNEMONIC);
  w.setArkadeNetwork(NETWORK_ARK);
  await w.init(makeMemoryStorage());
  return w;
};

test('an invoice already paid, or with a payment in progress, is refused before it is paid', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const swapWith = (outcome: Outcome) => [{ id: 'old-swap', outcome, route: { take: { instrument: { kind: 'invoice', paymentHash: HASH, bolt11: INVOICE } } } }];

  client.swaps.mockResolvedValueOnce(swapWith('paid'));
  await assert.rejects(w.payLightningInvoice(INVOICE), /already paid/);
  client.swaps.mockResolvedValueOnce(swapWith('funded'));
  await assert.rejects(w.payLightningInvoice(INVOICE), /already has a payment in progress \(old-swap\)/);
  assert.strictEqual(client.pay.mock.calls.length, 0);
});

test('a send succeeds once pay() returns a swap in funding, waiting for nothing', async () => {
  const client = makeClient();
  const w = await makeWallet(client);

  assert.strictEqual(await w.payLightningInvoice(INVOICE, 5), true);
  assert.strictEqual(client.pay.mock.calls.length, 1);
  assert.strictEqual(client.pay.mock.calls[0][0], INVOICE.toLowerCase());
  // swap-client calls after the send: none beyond the one blocking-swap check before it
  assert.strictEqual(client.swaps.mock.calls.length, 1);
});

test('a swap that failed or has no funding yet is not reported as sent', async () => {
  const client = makeClient();
  const w = await makeWallet(client);

  client.pay.mockResolvedValueOnce({ kind: 'swap', swap: { id: 'swap-1', outcome: 'accepted' } });
  await assert.rejects(w.payLightningInvoice(INVOICE, 5), /in progress/);
  client.pay.mockResolvedValueOnce({ kind: 'swap', swap: { id: 'swap-1', outcome: 'refunded' } });
  await assert.rejects(w.payLightningInvoice(INVOICE, 5), /refunded/);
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
