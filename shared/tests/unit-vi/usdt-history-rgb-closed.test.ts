import { describe, expect, it, vi } from 'vitest';

import { USDT_TOKENS } from '../../models/token-list';
import type { CommonTransaction } from '../../types/common-transaction';
import type { IBackgroundCaller } from '../../types/IBackgroundCaller';
import { NETWORK_RGB, NETWORK_USDT } from '../../types/networks';
import { txFetcher } from '../../hooks/useTransactions';

// RGB mainnet switched on: the USDT layer then reads the RGB wallet's history
// too. (vitest lifts these mocks above the imports.)
vi.mock('../../models/rgb-usdt', async (original) => ({ ...(await original<typeof import('../../models/rgb-usdt')>()), getRgbUsdtAsset: () => ({ assetId: 'rgb:usdt-on-bitcoin' }) }));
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

describe('history of the USDT layer with RGB mainnet on', () => {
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

  it('lists the RGB transfers of USDT with the others when the wallet opens', async () => {
    const { RgbWallet } = await import('../../class/wallets/rgb-wallet');
    const wallet = Object.assign(Object.create(RgbWallet.prototype), {
      getCommonTransactions: async () => [transfer('rgb-usdt', 'rgb:usdt-on-bitcoin'), transfer('rgb-other-asset', 'rgb:something-else')],
    });

    const history = await txFetcher({ cacheKey: 'transactions', network: NETWORK_USDT, accountNumber: 0, backgroundCaller: caller(async () => wallet) });

    expect(history.map((tx) => tx.txid).sort()).toEqual(['liquid-usdt', 'rgb-usdt']);
  });
});
