import bolt11 from 'bolt11';

import { IStorage } from '../../types/IStorage';

export const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

export const TEST_PAYMENT_HASH = 'ab'.repeat(32);

/** In-memory storage over `cache`, which the test can read and seed. */
export const makeMemoryStorage = (cache: Record<string, string> = {}): IStorage => ({
  async setItem(key: string, value: string) {
    cache[key] = value;
  },
  async getItem(key: string) {
    return cache[key];
  },
});

/** A real, signed BOLT11 for `sats`. */
export const makeInvoice = (sats: number): string => {
  const encoded = bolt11.encode({
    satoshis: sats,
    tags: [
      { tagName: 'payment_hash', data: TEST_PAYMENT_HASH },
      { tagName: 'payment_secret', data: '11'.repeat(32) },
      { tagName: 'description', data: 'test' },
    ],
  });
  return bolt11.sign(encoded, 'e126f68f7eafcc8b74f54d269fe206be715000f94dac067d1c04a8ca3b2db734').paymentRequest!;
};

/** What `Wallet.create` is mocked to return: just enough SDK wallet for `ArkWallet.init()`. */
export const makeSdkWalletStub = (overrides: Record<string, unknown> = {}) => ({
  restore: async () => {},
  clearSyncCursor: async () => {},
  dispose: async () => {},
  ...overrides,
});
