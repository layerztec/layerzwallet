import assert from 'assert';
import { beforeEach, test } from 'vitest';
import { ArkWallet } from '../../class/wallets/ark-wallet';
import { IStorage } from '../../types/IStorage';
import { NETWORK_ARK } from '../../types/networks';

// In-memory storage — do not persist under /tmp; stale VTXO caches survive CI/local
// reruns and block incremental sync after an Arkade operator signer rotation.
const storageCache: Record<string, string> = {};
const storageMock: IStorage = {
  async setItem(key: string, value: string) {
    storageCache[key] = value;
  },

  async getItem(key: string) {
    return storageCache[key] ?? '';
  },
};

beforeEach(() => {
  for (const key of Object.keys(storageCache)) {
    delete storageCache[key];
  }
});

test.skip('ark mutinynet can check balance', async (context) => {
  if (!process.env.TEST_MNEMONIC) {
    console.warn('TEST_MNEMONIC not set, skipping');
    context.skip();
    return;
  }

  const w = new ArkWallet();
  w.setSecret(process.env.TEST_MNEMONIC);
  await w.init(storageMock);

  const offchainBalance = await w.getOffchainBalance();

  assert.ok(offchainBalance >= 666);
});

test('ark mainnet can check balance', async (context) => {
  if (!process.env.TEST_MNEMONIC) {
    console.warn('TEST_MNEMONIC not set, skipping');
    context.skip();
    return;
  }

  const w = new ArkWallet();
  w.setSecret(process.env.TEST_MNEMONIC);
  w.setArkadeNetwork(NETWORK_ARK);
  await w.init(storageMock);

  const offchainBalance = await w.getOffchainBalance();

  assert.ok(offchainBalance >= 6, `only have ${offchainBalance}`);
});

test('ark mainnet switch accounts', async (context) => {
  if (!process.env.TEST_MNEMONIC) {
    console.warn('TEST_MNEMONIC not set, skipping');
    context.skip();
    return;
  }

  const w = new ArkWallet();
  w.setSecret(process.env.TEST_MNEMONIC);
  w.setArkadeNetwork(NETWORK_ARK);
  await w.init(storageMock);

  //

  const receive0 = await w.getOffchainReceiveAddress();
  assert.ok(receive0);

  w.setAccountNumber(1);
  await w.init(storageMock);
  assert.ok(await w.getOffchainReceiveAddress());
  assert.ok(receive0 !== (await w.getOffchainReceiveAddress()));

  w.setAccountNumber(0);
  await w.init(storageMock);

  assert.ok(receive0 === (await w.getOffchainReceiveAddress()));
});

// Claims (or adopts) this key's nameless receiver on lnurl.arkade.sh, a side effect on a real
// server, so it is skipped by default: run it by hand with TEST_MNEMONIC (no funds needed).
test.skip('ark mainnet can create a lightning invoice through the LNURL server', async (context) => {
  if (!process.env.TEST_MNEMONIC) {
    console.warn('TEST_MNEMONIC not set, skipping');
    context.skip();
    return;
  }

  const w = new ArkWallet();
  w.setSecret(process.env.TEST_MNEMONIC);
  w.setArkadeNetwork(NETWORK_ARK);
  await w.init(storageMock);

  const { receive } = await w.fetchLightningLimits();
  assert.ok(receive.minSat > 0 && receive.minSat <= receive.maxSat);

  const amount = Math.max(500, receive.minSat);
  const { invoice, serviceFeeSat } = await w.createLightningInvoice(amount, 'ignored');
  assert.ok(invoice.toLowerCase().startsWith('lnbc'), invoice);
  assert.ok(serviceFeeSat >= 0 && serviceFeeSat < amount, `fee ${serviceFeeSat}`);
  assert.strictEqual(await w.isInvoicePaid(invoice), false);

  // a restart keeps the invoice: still unpaid, and paying it is refused as our own
  const restarted = new ArkWallet();
  restarted.setSecret(process.env.TEST_MNEMONIC);
  restarted.setArkadeNetwork(NETWORK_ARK);
  await restarted.init(storageMock);
  assert.strictEqual(await restarted.isInvoicePaid(invoice), false);
  await assert.rejects(restarted.payLightningInvoice(invoice), /created by this wallet/);
  await w.dispose();
  await restarted.dispose();
});

// Spends real sats: run by hand with TEST_MNEMONIC (a funded mainnet Arkade wallet) and
// TEST_LN_INVOICE (a fresh BOLT11 of at least 335 sats, the beta-solver card's minimum).
test.skip('ark mainnet can pay lightning invoice', async (context) => {
  if (!process.env.TEST_MNEMONIC || !process.env.TEST_LN_INVOICE) {
    console.warn('TEST_MNEMONIC or TEST_LN_INVOICE not set, skipping');
    context.skip();
    return;
  }

  const w = new ArkWallet();
  w.setSecret(process.env.TEST_MNEMONIC);
  w.setArkadeNetwork(NETWORK_ARK);
  await w.init(storageMock);
  try {
    console.log({ offchainBalance: await w.getOffchainBalance(), limits: (await w.fetchLightningLimits()).send });
    assert.strictEqual(await w.payLightningInvoice(process.env.TEST_LN_INVOICE), true);
  } finally {
    await w.dispose();
  }
});
