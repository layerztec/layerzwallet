import assert from 'assert';
import { QuoteExpired, type Outcome, type Quote } from '@arkade-os/swap';
import bolt11 from 'bolt11';
import { test, vi } from 'vitest';

import { LIGHTNING_SEND_UNAVAILABLE_MESSAGE, LightningQuoteExpiredError, LightningRefusal } from '../../class/wallets/arkade-lightning';
import { ArkWallet } from '../../class/wallets/ark-wallet';
import { lightningQuoteWallet } from '../../class/wallets/interface-lightning-wallet';
import { IStorage } from '../../types/IStorage';
import { NETWORK_ARK, NETWORK_SPARK } from '../../types/networks';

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

const nowS = () => Math.floor(Date.now() / 1000);

/** A quote as the swap client issues it: 1000 sat to the invoice, 2 sat fee. */
const makeQuote = (overrides: Partial<Quote> = {}) =>
  ({ id: 'quote-1', give: { amount: 1002n }, take: { amount: 1000n }, fee: { amount: 2n }, expiresAt: nowS() + 900, ...overrides }) as unknown as Quote;

const makeClient = (ready: Promise<void> = Promise.resolve()) => {
  const quote = makeQuote();
  return {
    ready,
    quoted: quote,
    swaps: vi.fn(async () => [] as unknown[]),
    quote: vi.fn(async (_input: unknown) => quote),
    accept: vi.fn(async (_quote: Quote) => ({ id: 'swap-1', outcome: 'funding' as Outcome })),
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

test('an invoice already paid, or with a payment in progress, is refused before it is quoted', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const swapWith = (outcome: Outcome) => [{ id: 'old-swap', outcome, route: { take: { instrument: { kind: 'invoice', paymentHash: HASH, bolt11: INVOICE } } } }];

  client.swaps.mockResolvedValueOnce(swapWith('paid'));
  await assert.rejects(w.quoteLightningInvoice(INVOICE), /already paid/);
  client.swaps.mockResolvedValueOnce(swapWith('funded'));
  await assert.rejects(w.quoteLightningInvoice(INVOICE), (error: Error) => error instanceof LightningRefusal && /already has a payment in progress \(old-swap\)/.test(error.message));
  assert.strictEqual(client.quote.mock.calls.length, 0);
});

test('a quote over the fee ceiling is refused, and one within it is returned as plain data', async () => {
  const client = makeClient();
  const w = await makeWallet(client);

  // 1000 sat at 0.1 % allows 1 sat
  await assert.rejects(w.quoteLightningInvoice(INVOICE, 0.1), (error: Error) => error instanceof LightningRefusal && /above your maximum of 1 sat/.test(error.message));
  assert.deepStrictEqual(await w.quoteLightningInvoice(INVOICE, 5), { quoteId: 'quote-1', amountSat: 1000, feeSat: 2, totalSat: 1002, expiresAt: client.quoted.expiresAt });
});

test('paying a quote hands the exact held Quote to accept and succeeds once the swap is funding, waiting for nothing', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const { quoteId } = await w.quoteLightningInvoice(INVOICE, 5);

  assert.strictEqual(await w.payLightningQuote(quoteId), true);
  assert.strictEqual(client.accept.mock.calls[0][0], client.quoted);
  // one try per quote
  await assert.rejects(w.payLightningQuote(quoteId), LightningQuoteExpiredError);
  assert.strictEqual(client.accept.mock.calls.length, 1);
});

test('an unknown quote, or one inside the 60 s margin, is refused without calling accept', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  await assert.rejects(w.payLightningQuote('nope'), LightningQuoteExpiredError);

  client.quote.mockResolvedValueOnce(makeQuote({ expiresAt: nowS() + 59 }));
  const { quoteId } = await w.quoteLightningInvoice(INVOICE, 5);
  await assert.rejects(w.payLightningQuote(quoteId), LightningQuoteExpiredError);
  assert.strictEqual(client.accept.mock.calls.length, 0);
});

test('a swap for the invoice that appeared after the quote blocks accept', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const { quoteId } = await w.quoteLightningInvoice(INVOICE, 5);

  client.swaps.mockResolvedValueOnce([{ id: 'other-screen', outcome: 'paid', route: { take: { instrument: { kind: 'invoice', paymentHash: HASH, bolt11: INVOICE } } } }]);
  await assert.rejects(w.payLightningQuote(quoteId), /already paid/);
  assert.strictEqual(client.accept.mock.calls.length, 0);
});

test('an expiry error from accept asks for a new quote instead of showing an error', async () => {
  const client = makeClient();
  const w = await makeWallet(client);

  // the solver's clock disagrees with ours
  client.accept.mockRejectedValueOnce(new QuoteExpired('quote-1', nowS() - 1, nowS()));
  await assert.rejects(w.payLightningQuote((await w.quoteLightningInvoice(INVOICE, 5)).quoteId), LightningQuoteExpiredError);
  // wallet.send ran past the quote's expiry; the SDK's class is matched by name
  client.accept.mockRejectedValueOnce(Object.assign(new Error('deadline'), { name: 'SendDeadlineExceededError' }));
  await assert.rejects(w.payLightningQuote((await w.quoteLightningInvoice(INVOICE, 5)).quoteId), LightningQuoteExpiredError);
  // any other error still passes through
  client.accept.mockRejectedValueOnce(new Error('operator down'));
  await assert.rejects(w.payLightningQuote((await w.quoteLightningInvoice(INVOICE, 5)).quoteId), /operator down/);
});

test('a swap that failed or has no funding yet is not reported as sent', async () => {
  const client = makeClient();
  const w = await makeWallet(client);

  client.accept.mockResolvedValueOnce({ id: 'swap-1', outcome: 'accepted' });
  await assert.rejects(w.payLightningInvoice(INVOICE, 5), /in progress/);
  client.accept.mockResolvedValueOnce({ id: 'swap-1', outcome: 'refunded' });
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

test('only the Arkade networks quote: Spark inherits the methods from ArkWallet but keeps its estimate', async () => {
  const w = await makeWallet();
  assert.strictEqual(lightningQuoteWallet(NETWORK_ARK, w), w);
  assert.strictEqual(lightningQuoteWallet(NETWORK_SPARK, w), undefined);
});
