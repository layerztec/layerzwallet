import { describe, expect, it, vi } from 'vitest';

import { RgbWallet } from '../../class/wallets/rgb-wallet';
import { tokenDiscoveryFetcher } from '../../hooks/useTokenDiscovery';
import type { IBackgroundCaller } from '../../types/IBackgroundCaller';
import type { IStorage } from '../../types/IStorage';
import { NETWORK_RGB_TESTNET } from '../../types/networks';
import type { CachedTokenInfo } from '../../types/token-info';

const TOKEN: CachedTokenInfo = { id: 'rgb:asset', chainId: 0, name: 'Demo', symbol: 'DEMO', decimals: 2, balance: '100' };

function setup(wallet: { tokens: CachedTokenInfo[]; lastTokensFetch: number }, stored: CachedTokenInfo[] | null) {
  const data: Record<string, string> = {};
  const storage = {
    getItem: vi.fn(async (k: string) => data[k] ?? ''),
    setItem: vi.fn(async (k: string, v: string) => {
      data[k] = v;
    }),
  } as unknown as IStorage;
  const w = Object.create(RgbWallet.prototype) as RgbWallet;
  Object.assign(w, { _tokens: wallet.tokens, _lastTokensFetch: wallet.lastTokensFetch, _lastBalanceFetch: Date.now() });
  const backgroundCaller = { lazyInitWalletReady: () => true, lazyInitWallet: async () => w } as unknown as IBackgroundCaller;
  const arg = { cacheKey: 'k', network: NETWORK_RGB_TESTNET, accountNumber: 0, backgroundCaller, storage } as const;
  const key = 'STORAGE_KEY_CACHED_TOKEN_LIST_V2' + NETWORK_RGB_TESTNET + 0;
  if (stored) data[key] = JSON.stringify(stored);
  return { arg, data, key };
}

describe('rgb token discovery', () => {
  it('shows the stored list while the wallet has not listed its assets yet', async () => {
    const { arg } = setup({ tokens: [], lastTokensFetch: 0 }, [TOKEN]);
    expect(await tokenDiscoveryFetcher(arg)).toEqual([TOKEN]);
  });

  it('a wallet that listed its assets and has none shows none: a stored list from before a restore is dropped', async () => {
    const { arg, data, key } = setup({ tokens: [], lastTokensFetch: Date.now() }, [TOKEN]);
    expect(await tokenDiscoveryFetcher(arg)).toEqual([]);
    // Nor does it come back at the next start, before the wallet has listed its assets again.
    expect(JSON.parse(data[key])).toEqual([]);
  });

  it('stores what the wallet listed', async () => {
    const { arg, data, key } = setup({ tokens: [TOKEN], lastTokensFetch: Date.now() }, null);
    expect(await tokenDiscoveryFetcher(arg)).toEqual([TOKEN]);
    expect(JSON.parse(data[key])).toEqual([TOKEN]);
  });
});
