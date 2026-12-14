import assert from 'assert';
import { btcOn, InsufficientFunds, MaxFeeExceeded, UnsupportedRoute, type Outcome } from '@arkade-os/swap';
import bolt11 from 'bolt11';
import { afterEach, beforeEach, test, vi } from 'vitest';

import {
  ARKADE_LIGHTNING_SEND_LIMITS,
  PAYMENT_IN_PROGRESS_MESSAGE,
  LIGHTNING_SEND_UNAVAILABLE_MESSAGE,
  SEND_SETTLE_WAIT_MS,
  checkInvoice,
  maxFeeSats,
  payRefusal,
  sendFailureMessage,
} from '../../class/wallets/ark-lightning';
import { ArkWallet, setArkadeLightningEnabled } from '../../class/wallets/ark-wallet';
import { SparkWallet } from '../../class/wallets/spark-wallet';
import { StacksWallet } from '../../class/wallets/stacks-wallet';
import { NETWORK_ARK, NETWORK_ARK_MUTINYNET } from '../../types/networks';
import { IStorage } from '../../types/IStorage';

// The SDK wallet and the swap client are both faked: these tests pin how ArkWallet drives the
// client (refusals, fee ceiling, outcome mapping, lifecycle), not the solver protocol.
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

vi.mock('@arkade-os/swap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arkade-os/swap')>();
  return { ...actual, createSwapClient: createSwapClientMock };
});

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NODE_KEY = 'e126f68f7eafcc8b74f54d269fe206be715000f94dac067d1c04a8ca3b2db734';
const SIGNET = { bech32: 'tbs', pubKeyHash: 0x6f, scriptHash: 0xc4, validWitnessVersions: [0, 1] };
const HASH = 'ab'.repeat(32);

/** A real, signed BOLT11. */
const makeInvoice = ({ sats = 1000, network = 'bitcoin', timestamp = Math.floor(Date.now() / 1000), expiry = 3600, paymentHash = HASH, amountless = false } = {}): string => {
  const encoded = bolt11.encode({
    ...(network === 'mutinynet' ? { network: SIGNET } : {}),
    ...(amountless ? {} : { satoshis: sats }),
    timestamp,
    tags: [
      { tagName: 'payment_hash', data: paymentHash },
      { tagName: 'payment_secret', data: '11'.repeat(32) },
      { tagName: 'description', data: 'test' },
      { tagName: 'expire_time', data: expiry },
    ],
  });
  return bolt11.sign(encoded, NODE_KEY).paymentRequest!;
};

type Listener = (update: { swap: { id: string }; outcome: Outcome }) => void;

/**
 * A swap client double. `script` is what `onUpdate` replays for the paid swap, one update per
 * macrotask; `syncReplay` delivers the first update synchronously, as the real client may.
 */
const makeClient = ({ script = ['accepted', 'funded', 'paid'] as Outcome[], syncReplay = false } = {}) => {
  const listeners = new Set<Listener>();
  const order: string[] = [];
  const client = {
    ready: Promise.resolve(),
    swaps: vi.fn(async () => [] as unknown[]),
    markets: vi.fn(async () => [] as unknown[]),
    pay: vi.fn(async (_invoice: string, _options: unknown) => ({ kind: 'swap', swap: { id: 'swap-1', outcome: 'accepted' } })),
    onUpdate: vi.fn((fn: Listener) => {
      listeners.add(fn);
      const [first, ...rest] = script;
      if (syncReplay && first) fn({ swap: { id: 'swap-1' }, outcome: first });
      const queue = syncReplay ? rest : script;
      queue.forEach((outcome, index) => setTimeout(() => listeners.has(fn) && fn({ swap: { id: 'swap-1' }, outcome }), index + 1));
      return () => listeners.delete(fn);
    }),
    [Symbol.asyncDispose]: vi.fn(async () => {
      order.push('client');
    }),
    listeners,
    order,
  };
  return client;
};

const makeStorage = (): IStorage => {
  const cache: Record<string, string> = {};
  return {
    async setItem(key: string, value: string) {
      cache[key] = value;
    },
    async getItem(key: string) {
      return cache[key];
    },
  };
};

const makeWalletStub = (order: string[] = []) => ({
  dispose: vi.fn(async () => {
    order.push('wallet');
  }),
  restore: vi.fn().mockResolvedValue(undefined),
  clearSyncCursor: vi.fn().mockResolvedValue(undefined),
  getBalance: vi.fn().mockResolvedValue({ available: 40, recoverable: 2, assets: [] }),
  assetManager: { getAssetDetails: vi.fn() },
});

const makeWallet = async (client: ReturnType<typeof makeClient> = makeClient(), network: typeof NETWORK_ARK | typeof NETWORK_ARK_MUTINYNET = NETWORK_ARK) => {
  walletCreateMock.mockResolvedValue(makeWalletStub(client.order));
  createSwapClientMock.mockReturnValue(client);
  const w = new ArkWallet();
  w.setSecret(TEST_MNEMONIC);
  w.setArkadeNetwork(network);
  await w.init(makeStorage());
  return w;
};

beforeEach(() => {
  walletCreateMock.mockReset();
  createSwapClientMock.mockReset();
  setArkadeLightningEnabled(true);
});

afterEach(() => {
  vi.useRealTimers();
  setArkadeLightningEnabled(true);
});

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

test('paid after the intermediate updates resolves true, and the listener is released', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  assert.strictEqual(await w.payLightningInvoice(makeInvoice()), true);
  assert.strictEqual(client.listeners.size, 0);
});

test('a funded lockup alone is not a payment: it never resolves true before paid', async () => {
  vi.useFakeTimers();
  const client = makeClient({ script: ['accepted', 'funding', 'funded'] });
  const w = await makeWallet(client);
  const settled = vi.fn();
  const pending = w.payLightningInvoice(makeInvoice()).then(settled, (error: Error) => error);
  await vi.advanceTimersByTimeAsync(SEND_SETTLE_WAIT_MS - 1);
  assert.strictEqual(settled.mock.calls.length, 0);
  await vi.advanceTimersByTimeAsync(1);
  const error = await pending;
  assert.ok(error instanceof Error);
  assert.strictEqual(error.message, PAYMENT_IN_PROGRESS_MESSAGE);
  assert.strictEqual(client.listeners.size, 0);
});

test('a terminal outcome replayed synchronously by onUpdate still resolves and unsubscribes', async () => {
  const client = makeClient({ script: ['paid'], syncReplay: true });
  const w = await makeWallet(client);
  assert.strictEqual(await w.payLightningInvoice(makeInvoice()), true);
  assert.strictEqual(client.listeners.size, 0);
});

for (const outcome of ['refunding', 'refunded', 'cancelled', 'lapsed', 'failed', 'needs_recovery'] as Outcome[]) {
  test(`a ${outcome} outcome throws its message`, async () => {
    const client = makeClient({ script: ['accepted', 'funded', outcome] });
    const w = await makeWallet(client);
    await assert.rejects(w.payLightningInvoice(makeInvoice()), (error: Error) => error.message === sendFailureMessage(outcome, 'swap-1'));
    assert.strictEqual(client.listeners.size, 0);
  });
}

test('updates for other swaps are ignored', async () => {
  vi.useFakeTimers();
  const client = makeClient({ script: [] });
  client.onUpdate.mockImplementation((fn: Listener) => {
    client.listeners.add(fn);
    setTimeout(() => fn({ swap: { id: 'another-swap' }, outcome: 'paid' }), 1);
    setTimeout(() => fn({ swap: { id: 'swap-1' }, outcome: 'paid' }), 2);
    return () => client.listeners.delete(fn);
  });
  const w = await makeWallet(client);
  const pending = w.payLightningInvoice(makeInvoice());
  await vi.advanceTimersByTimeAsync(2);
  assert.strictEqual(await pending, true);
});

// ---------------------------------------------------------------------------
// Fee ceiling and refusals from the client
// ---------------------------------------------------------------------------

test('the fee ceiling is ceil(sats * pct / 100), at least 1 sat, in Arkade BTC on the wallet network', async () => {
  assert.strictEqual(maxFeeSats(1000, 1), 10n);
  assert.strictEqual(maxFeeSats(1001, 1), 11n);
  assert.strictEqual(maxFeeSats(2000, 0.5), 10n);
  assert.strictEqual(maxFeeSats(50, 1), 1n);
  assert.strictEqual(maxFeeSats(1000, 0), 1n);

  const client = makeClient();
  const w = await makeWallet(client);
  const invoice = makeInvoice({ sats: 1001 });
  await w.payLightningInvoice(invoice, 1);
  assert.strictEqual(client.pay.mock.calls[0][0], invoice.toLowerCase());
  assert.deepStrictEqual(client.pay.mock.calls[0][1], { maxFee: { amount: 11n, asset: btcOn('arkade', 'bitcoin') } });

  const mutinyClient = makeClient();
  const mw = await makeWallet(mutinyClient, NETWORK_ARK_MUTINYNET);
  await mw.payLightningInvoice(makeInvoice({ network: 'mutinynet', sats: 1000 }), 2);
  assert.deepStrictEqual(mutinyClient.pay.mock.calls[0][1], { maxFee: { amount: 20n, asset: btcOn('arkade', 'mutinynet') } });
});

test('MaxFeeExceeded and InsufficientFunds from pay are explained; other errors pass through', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const asset = btcOn('arkade', 'bitcoin');

  client.pay.mockRejectedValueOnce(new MaxFeeExceeded('q1', asset, 50n, 10n));
  await assert.rejects(w.payLightningInvoice(makeInvoice()), /above your maximum of 10 sat/);

  client.pay.mockRejectedValueOnce(new InsufficientFunds(asset, 1010n, 5n));
  await assert.rejects(w.payLightningInvoice(makeInvoice()), /Not enough balance/);

  const other = new Error('relay down');
  client.pay.mockRejectedValueOnce(other);
  await assert.rejects(w.payLightningInvoice(makeInvoice()), (error) => error === other);
});

test('UnsupportedRoute becomes a bounds message when the amount is out of the limits', () => {
  const limits = { minSat: 335, maxSat: 400_000 };
  const unsupported = new UnsupportedRoute('no market');
  assert.match((payRefusal(unsupported, { sats: 100, maxFee: 1n, limits }) as Error).message, /Minimum you can send is 335 sat/);
  assert.match((payRefusal(unsupported, { sats: 500_000, maxFee: 1n, limits }) as Error).message, /Maximum you can send is 400000 sat/);
  assert.strictEqual(payRefusal(unsupported, { sats: 1000, maxFee: 1n, limits }), unsupported);
});

// ---------------------------------------------------------------------------
// Refusals before anything reaches the solver
// ---------------------------------------------------------------------------

const refusals: [string, () => string, RegExp][] = [
  ['an undecodable invoice', () => 'lnbc1notaninvoice', /not a valid Lightning invoice/],
  ['a non-invoice', () => 'ark1qqfoo', /not a valid Lightning invoice/],
  ['a mutinynet invoice on mainnet', () => makeInvoice({ network: 'mutinynet' }), /another network\. Expected a Bitcoin mainnet invoice/],
  ['a zero-amount invoice', () => makeInvoice({ amountless: true }), /without an amount/],
  ['an expired invoice', () => makeInvoice({ timestamp: Math.floor(Date.now() / 1000) - 7200, expiry: 3600 }), /expired/],
  ['an amount below the minimum', () => makeInvoice({ sats: ARKADE_LIGHTNING_SEND_LIMITS.minSat - 1 }), /Minimum you can send is 335 sat/],
  ['an amount above the maximum', () => makeInvoice({ sats: ARKADE_LIGHTNING_SEND_LIMITS.maxSat + 1 }), /Maximum you can send is 400000 sat/],
];

for (const [name, invoice, message] of refusals) {
  test(`refuses ${name} before quoting`, async () => {
    const client = makeClient();
    const w = await makeWallet(client);
    await assert.rejects(w.payLightningInvoice(invoice()), message);
    assert.strictEqual(client.pay.mock.calls.length, 0);
  });
}

test('a mainnet invoice is refused on mutinynet', async () => {
  const client = makeClient();
  const w = await makeWallet(client, NETWORK_ARK_MUTINYNET);
  await assert.rejects(w.payLightningInvoice(makeInvoice()), /Expected a Mutinynet invoice/);
  assert.strictEqual(client.pay.mock.calls.length, 0);
});

test('an invoice without a payment hash is refused', () => {
  const invoice = makeInvoice();
  const decoded = bolt11.decode(invoice);
  const spy = vi.spyOn(bolt11, 'decode').mockReturnValue({ ...decoded, tagsObject: { ...decoded.tagsObject, payment_hash: undefined } });
  try {
    assert.throws(() => checkInvoice(invoice, 'bitcoin'), /no payment hash/);
  } finally {
    spy.mockRestore();
  }
});

test('an invoice with a live swap is refused; one whose swap ended may be paid again', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const invoice = makeInvoice();
  const swapFor = (outcome: Outcome, instrument: Record<string, unknown>) => ({ id: 'old-swap', outcome, route: { take: { instrument } } });

  client.swaps.mockResolvedValueOnce([swapFor('funded', { kind: 'invoice', paymentHash: HASH, bolt11: 'x' })]);
  await assert.rejects(w.payLightningInvoice(invoice), /already has a payment in progress \(old-swap\)/);
  client.swaps.mockResolvedValueOnce([swapFor('accepted', { kind: 'invoice', paymentHash: 'cd'.repeat(32), bolt11: invoice.toUpperCase() })]);
  await assert.rejects(w.payLightningInvoice(invoice), /already has a payment in progress/);
  assert.strictEqual(client.pay.mock.calls.length, 0);

  client.swaps.mockResolvedValueOnce([swapFor('refunded', { kind: 'invoice', paymentHash: HASH, bolt11: invoice })]);
  assert.strictEqual(await w.payLightningInvoice(invoice), true);
});

test('an invoice a swap already paid is refused, so re-scanning its QR code funds no second lockup', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const invoice = makeInvoice();
  const swapFor = (id: string, outcome: Outcome, instrument: Record<string, unknown>) => ({ id, outcome, route: { take: { instrument } } });

  // first scan: paid
  assert.strictEqual(await w.payLightningInvoice(invoice), true);
  assert.strictEqual(client.pay.mock.calls.length, 1);

  // the same QR code again: the client now lists that swap as paid
  client.swaps.mockResolvedValue([swapFor('swap-1', 'paid', { kind: 'invoice', paymentHash: HASH, bolt11: invoice })]);
  await assert.rejects(w.payLightningInvoice(invoice), (error: Error) => error.message === 'This invoice is already paid');

  // matched by BOLT11 alone too, and a paid swap outranks a live one listed first
  client.swaps.mockResolvedValue([
    swapFor('live-swap', 'funded', { kind: 'invoice', paymentHash: HASH, bolt11: invoice }),
    swapFor('paid-swap', 'paid', { kind: 'invoice', paymentHash: 'cd'.repeat(32), bolt11: invoice.toUpperCase() }),
  ]);
  await assert.rejects(w.payLightningInvoice(invoice), /^Error: This invoice is already paid$/);
  assert.strictEqual(client.pay.mock.calls.length, 1);

  // a paid swap for another invoice doesn't block this one
  client.swaps.mockResolvedValue([swapFor('other', 'paid', { kind: 'invoice', paymentHash: 'ef'.repeat(32), bolt11: 'lnbc1other' })]);
  assert.strictEqual(await w.payLightningInvoice(invoice), true);
  assert.strictEqual(client.pay.mock.calls.length, 2);
});

test('lightning: prefixes and upper case are accepted', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  const invoice = makeInvoice();
  assert.strictEqual(await w.payLightningInvoice(`lightning:${invoice.toUpperCase()}`), true);
  assert.strictEqual(client.pay.mock.calls[0][0], invoice.toLowerCase());
});

test('without a swap client, pay says Lightning is unavailable', async () => {
  walletCreateMock.mockResolvedValue(makeWalletStub());
  createSwapClientMock.mockImplementation(() => {
    throw new Error('bad config');
  });
  const w = new ArkWallet();
  w.setSecret(TEST_MNEMONIC);
  await w.init(makeStorage());
  await assert.rejects(w.payLightningInvoice(makeInvoice()), (error: Error) => error.message === LIGHTNING_SEND_UNAVAILABLE_MESSAGE);
});

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

test('a ready that never settles blocks neither init() nor the balance', async () => {
  const client = { ...makeClient(), ready: new Promise<void>(() => {}) };
  const w = await makeWallet(client as ReturnType<typeof makeClient>);
  assert.strictEqual(await w.getOffchainBalance(), 42);
  assert.strictEqual(w.allowLightning(), true);
});

test('a rejecting ready is reported, not thrown', async () => {
  const handleError = vi.fn();
  const previous = globalThis.handleError;
  globalThis.handleError = handleError;
  try {
    const failure = new Error('repository unreadable');
    const rejected = Promise.reject(failure);
    const client = { ...makeClient(), ready: rejected };
    const w = await makeWallet(client as ReturnType<typeof makeClient>);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(handleError.mock.calls.some(([error]) => error === failure));
    assert.strictEqual(await w.getOffchainBalance(), 42);
    // the client caches `ready`, so it can never pay: Lightning send goes off and the client is disposed
    assert.strictEqual(w.allowLightning(), false);
    assert.strictEqual(client[Symbol.asyncDispose].mock.calls.length, 1);
    await assert.rejects(w.payLightningInvoice(makeInvoice()), (error: Error) => error.message === LIGHTNING_SEND_UNAVAILABLE_MESSAGE);
  } finally {
    globalThis.handleError = previous;
  }
});

test('createSwapClient throwing leaves Lightning off without failing init()', async () => {
  walletCreateMock.mockResolvedValue(makeWalletStub());
  createSwapClientMock.mockImplementation(() => {
    throw new Error('bad config');
  });
  const w = new ArkWallet();
  w.setSecret(TEST_MNEMONIC);
  await w.init(makeStorage());
  assert.strictEqual(w.allowLightning(), false);
  assert.strictEqual(await w.getOffchainBalance(), 42);
});

test('the client is created with the network discovery config and the Layerz repository', async () => {
  await makeWallet(makeClient(), NETWORK_ARK);
  const mainnet = createSwapClientMock.mock.calls[0][0];
  assert.strictEqual(mainnet.repository.version, 6);
  assert.strictEqual(mainnet.discovery.localCards.length, 1);
  assert.strictEqual(mainnet.discovery.localCards[0].network, 'bitcoin');

  await makeWallet(makeClient(), NETWORK_ARK_MUTINYNET);
  const mutinynet = createSwapClientMock.mock.calls[1][0];
  assert.strictEqual(mutinynet.discovery.registryUrl, 'https://arkade-os.github.io/solver-registry/mutinynet.json');
  assert.strictEqual(mutinynet.discovery.localCards, undefined);
});

test('dispose() disposes the swap client before the wallet, and allowLightning follows', async () => {
  const client = makeClient();
  const w = await makeWallet(client);
  assert.strictEqual(w.allowLightning(), true);
  await w.dispose();
  assert.deepStrictEqual(client.order, ['client', 'wallet']);
  assert.strictEqual(w.allowLightning(), false);
  await w.dispose(); // idempotent
  assert.deepStrictEqual(client.order, ['client', 'wallet']);
});

test('a failing client dispose still disposes the wallet', async () => {
  const client = makeClient();
  client[Symbol.asyncDispose].mockRejectedValueOnce(new Error('drain failed'));
  const w = await makeWallet(client);
  await w.dispose();
  assert.deepStrictEqual(client.order, ['wallet']);
});

test('with Lightning switched off (extension background), no client is started', async () => {
  setArkadeLightningEnabled(false);
  const w = await makeWallet(makeClient());
  assert.strictEqual(createSwapClientMock.mock.calls.length, 0);
  assert.strictEqual(w.allowLightning(), false);
});

test('Spark and Stacks dispose() stay no-ops and never start a swap client', async () => {
  await new SparkWallet().dispose();
  await new StacksWallet().dispose();
  assert.strictEqual(createSwapClientMock.mock.calls.length, 0);
  assert.strictEqual(new StacksWallet().allowLightning(), false);
});

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

test('send limits: the card on mainnet, the resolved bolt11 market on mutinynet, the card as fallback', async () => {
  const mainnet = await makeWallet(makeClient(), NETWORK_ARK);
  assert.deepStrictEqual((await mainnet.fetchLightningLimits()).send, { minSat: 335, maxSat: 400_000, maxZeroConfSat: 0 });

  const client = makeClient();
  client.markets.mockResolvedValue([
    {
      legs: [
        { asset: 'arkade:mutinynet/slip44:1', decimals: 8, limits: { min: 1n, max: 9n } },
        { asset: 'bolt11:mutinynet/slip44:1', decimals: 8, limits: { min: 330n, max: 5_000_000n } },
      ],
    },
    {
      legs: [
        { asset: 'arkade:mutinynet/slip44:1', decimals: 8, limits: null },
        { asset: 'arkade:mutinynet/asset:f1', decimals: 2, limits: { min: 1n, max: 2n } },
      ],
    },
  ]);
  const mutinynet = await makeWallet(client, NETWORK_ARK_MUTINYNET);
  assert.deepStrictEqual((await mutinynet.fetchLightningLimits()).send, { minSat: 330, maxSat: 5_000_000, maxZeroConfSat: 0 });

  client.markets.mockRejectedValue(new Error('registry down'));
  assert.deepStrictEqual((await mutinynet.fetchLightningLimits()).send, { minSat: 335, maxSat: 400_000, maxZeroConfSat: 0 });

  // this wallet stub has no Arkade address, so the LNURL receiver can't be read: the receive
  // limits fall back to the defaults (ark-wallet-lightning-receive.test.ts covers the server path)
  assert.deepStrictEqual((await mutinynet.fetchLightningLimits()).receive, { minSat: 333, maxSat: 100000000, maxZeroConfSat: 0 });
});
