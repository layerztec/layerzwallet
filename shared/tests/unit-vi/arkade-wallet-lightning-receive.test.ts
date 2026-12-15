import assert from 'assert';
import bolt11 from 'bolt11';
import { beforeEach, test, vi } from 'vitest';

import { LNURL_INVOICES_KEY } from '../../class/wallets/arkade-lnurl-receive';
import { ArkadeStorageReadError } from '../../class/wallets/arkade-namespaced-storage';
import { ArkWallet } from '../../class/wallets/ark-wallet';
import { IStorage } from '../../types/IStorage';
import { NETWORK_ARK } from '../../types/networks';

// The SDK wallet, the swap client and both LNURL clients are faked: these tests pin how ArkWallet
// drives the receiver and the server, not the LNURL protocol itself.
const { walletCreateMock, arkadeLnurlMock, createLnurlClientMock } = vi.hoisted(() => ({ walletCreateMock: vi.fn(), arkadeLnurlMock: vi.fn(), createLnurlClientMock: vi.fn() }));

vi.mock('@arkade-os/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arkade-os/sdk')>();
  return {
    ...actual,
    Wallet: class extends actual.Wallet {
      static create = walletCreateMock;
    },
  };
});
vi.mock('@arkade-os/swap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@arkade-os/swap')>()),
  createSwapClient: () => ({ ready: Promise.resolve(), [Symbol.asyncDispose]: async () => {} }),
}));
vi.mock('@arkade-os/lnurl-client/arkade', async (importOriginal) => ({ ...(await importOriginal<typeof import('@arkade-os/lnurl-client/arkade')>()), arkadeLnurl: arkadeLnurlMock }));
vi.mock('@arkade-os/lnurl-client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@arkade-os/lnurl-client')>()), createLnurlClient: createLnurlClientMock }));

/** A real, signed BOLT11. */
const makeInvoice = (sats: number) => {
  const encoded = bolt11.encode({
    satoshis: sats,
    tags: [
      { tagName: 'payment_hash', data: 'ab'.repeat(32) },
      { tagName: 'payment_secret', data: '11'.repeat(32) },
      { tagName: 'description', data: 'test' },
    ],
  });
  return bolt11.sign(encoded, 'e126f68f7eafcc8b74f54d269fe206be715000f94dac067d1c04a8ca3b2db734').paymentRequest!;
};

const receiver = { payRequest: async () => ({ minSendable: 330_000, maxSendable: 400_000_000 }) };
const lnurlClient = {
  requestInvoice: vi.fn(async (_payRequest: unknown, { amountSat }: { amountSat: number }) => ({ kind: 'bolt11', pr: makeInvoice(amountSat), verify: 'https://lnurl.arkade.sh/verify' })),
  pollVerify: vi.fn(async () => ({ settled: true, preimage: 'ee'.repeat(32) })),
};

const makeStorage = (cache: Record<string, string> = {}): IStorage => ({
  async setItem(key: string, value: string) {
    cache[key] = value;
  },
  async getItem(key: string) {
    return cache[key];
  },
});

const makeWallet = async (storage = makeStorage()) => {
  walletCreateMock.mockResolvedValue({ identity: {}, getAddress: async () => 'ark1address', restore: async () => {}, clearSyncCursor: async () => {}, dispose: async () => {} });
  const w = new ArkWallet();
  w.setSecret('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
  w.setArkadeNetwork(NETWORK_ARK);
  await w.init(storage);
  return w;
};

beforeEach(() => {
  vi.clearAllMocks();
  arkadeLnurlMock.mockReturnValue({ owned: async () => receiver });
  createLnurlClientMock.mockReturnValue(lnurlClient);
});

test('the invoice is for the typed amount', async () => {
  const w = await makeWallet();
  const { invoice } = await w.createLightningInvoice(1000, 'memo');
  assert.strictEqual(bolt11.decode(invoice).satoshis, 1000);
  assert.strictEqual(lnurlClient.requestInvoice.mock.calls[0][1].amountSat, 1000);
});

test('an unreadable invoice store fails before the server is touched', async () => {
  const setItem = vi.fn(async () => {});
  const w = await makeWallet({ setItem, getItem: async (key: string) => (key.endsWith(LNURL_INVOICES_KEY) ? '{not json' : '') });

  await assert.rejects(w.createLightningInvoice(1000, 'memo'), ArkadeStorageReadError);
  assert.strictEqual(arkadeLnurlMock.mock.calls.length, 0, 'no claim');
  assert.strictEqual(lnurlClient.requestInvoice.mock.calls.length, 0, 'nothing minted');
  assert.ok(!setItem.mock.calls.some((args: unknown[]) => String(args[0]).endsWith(LNURL_INVOICES_KEY)), 'never overwritten');
});

test('a paid mark persists and then answers with no request', async () => {
  const storage = makeStorage();
  const w = await makeWallet(storage);
  const { invoice } = await w.createLightningInvoice(1000, 'memo');
  assert.strictEqual(await w.isInvoicePaid(invoice), true);

  const restarted = await makeWallet(storage);
  assert.strictEqual(await restarted.isInvoicePaid(invoice), true);
  assert.strictEqual(lnurlClient.pollVerify.mock.calls.length, 1);
});

test('concurrent callers share one receiver claim', async () => {
  const claim = vi.fn(async () => receiver);
  arkadeLnurlMock.mockReturnValue({ owned: async () => undefined, claim });
  const w = await makeWallet();
  await Promise.all([w.createLightningInvoice(1000, 'a'), w.createLightningInvoice(2000, 'b')]);
  assert.strictEqual(claim.mock.calls.length, 1);
});
