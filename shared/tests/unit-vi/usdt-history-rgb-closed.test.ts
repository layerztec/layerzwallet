import { describe, expect, it, vi } from 'vitest';

import { RGB_USDT_MAINNET } from '../../models/rgb-usdt';
import { USDT_TOKENS } from '../../models/token-list';
import type { CommonTransaction } from '../../types/common-transaction';
import type { IBackgroundCaller } from '../../types/IBackgroundCaller';
import { NETWORK_RGB, NETWORK_USDT } from '../../types/networks';
import { txFetcher } from '../../hooks/useTransactions';

// (vitest lifts this mock above the imports.)
vi.mock('../../class/evm-wallet', () => ({
  EvmWallet: class {
    fetchTransactions = async () => {};
    getCommonTransactions = () => [];
  },
}));

const liquidUsdt = Object.values(USDT_TOKENS).flat()[0];
const transfer = (txid: string, tokenId: string) => ({ txid, timestamp: 1, tokenTransfers: [{ tokenId }] }) as unknown as CommonTransaction;

const caller = (rgb: () => Promise<unknown>) =>
  ({
    getCommonTransactions: async () => [transfer('liquid-usdt', liquidUsdt)],
    getAddress: async () => '0x0000000000000000000000000000000000000001',
    lazyInitWallet: vi.fn(async (network: string) => {
      expect(network).toBe(NETWORK_RGB);
      return rgb();
    }),
  }) as unknown as IBackgroundCaller;

describe('history of the USDT layer', () => {
  // The RGB wallet stays closed while its backup server does not answer. That
  // has its own notice; it must not take the Liquid and Rootstock history away.
  it('still lists the other layers when the RGB wallet cannot open', async () => {
    const backgroundCaller = caller(async () => {
      throw new Error('The RGB backup server cannot be reached');
    });

    const history = await txFetcher({ cacheKey: 'transactions', network: NETWORK_USDT, accountNumber: 0, backgroundCaller });

    expect(backgroundCaller.lazyInitWallet).toHaveBeenCalledOnce();
    expect(history.map((tx) => tx.txid)).toEqual(['liquid-usdt']);
  });

  it('still lists the other layers when the open RGB wallet cannot read its history', async () => {
    const { RgbWallet } = await import('../../class/wallets/rgb-wallet');
    const wallet = Object.assign(Object.create(RgbWallet.prototype), {
      getCommonTransactions: async () => {
        throw new Error('The indexer does not answer');
      },
    });

    const history = await txFetcher({ cacheKey: 'transactions', network: NETWORK_USDT, accountNumber: 0, backgroundCaller: caller(async () => wallet) });

    expect(history.map((tx) => tx.txid)).toEqual(['liquid-usdt']);
  });

  it('does not wait for an RGB wallet that is slow to open', async () => {
    vi.useFakeTimers();
    try {
      const history = txFetcher({ cacheKey: 'transactions', network: NETWORK_USDT, accountNumber: 0, backgroundCaller: caller(() => new Promise(() => {})) });
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await history).map((tx) => tx.txid)).toEqual(['liquid-usdt']);
    } finally {
      vi.useRealTimers();
    }
  });

  // The 10 seconds are for the opening only: a sync that takes longer must not drop the RGB rows on every refresh.
  it('waits for the history of an open RGB wallet however long it takes', async () => {
    const { RgbWallet } = await import('../../class/wallets/rgb-wallet');
    const wallet = Object.assign(Object.create(RgbWallet.prototype), {
      getCommonTransactions: () => new Promise((resolve) => setTimeout(() => resolve([transfer('rgb-usdt', RGB_USDT_MAINNET.assetId)]), 11_000)),
    });
    vi.useFakeTimers();
    try {
      const history = txFetcher({ cacheKey: 'transactions', network: NETWORK_USDT, accountNumber: 0, backgroundCaller: caller(async () => wallet) });
      await vi.advanceTimersByTimeAsync(11_000);
      expect((await history).map((tx) => tx.txid).sort()).toEqual(['liquid-usdt', 'rgb-usdt']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists the RGB transfers of USDT with the others when the wallet opens', async () => {
    const { RgbWallet } = await import('../../class/wallets/rgb-wallet');
    const wallet = Object.assign(Object.create(RgbWallet.prototype), {
      getCommonTransactions: async () => [transfer('rgb-usdt', RGB_USDT_MAINNET.assetId), transfer('rgb-other-asset', 'rgb:something-else')],
    });

    const history = await txFetcher({ cacheKey: 'transactions', network: NETWORK_USDT, accountNumber: 0, backgroundCaller: caller(async () => wallet) });

    expect(history.map((tx) => tx.txid).sort()).toEqual(['liquid-usdt', 'rgb-usdt']);
  });
});
