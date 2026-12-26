import assert from 'assert';
import useSWR from 'swr';

import { ArkWallet } from '../class/wallets/ark-wallet';
import { RgbWallet } from '../class/wallets/rgb-wallet';
import { StacksWallet } from '../class/wallets/stacks-wallet';
import { walletCanHaveTokens } from '../class/wallets/interface-can-have-tokens';
import { getTokenList } from '../models/token-list';
import { IBackgroundCaller } from '../types/IBackgroundCaller';
import { IStorage } from '../types/IStorage';
import { NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_RGB, NETWORK_RGB_TESTNET, NETWORK_SPARK, NETWORK_STACKS, Networks } from '../types/networks';
import { CachedTokenInfo } from '../types/token-info';

const STORAGE_KEY_CACHED_TOKEN_LIST = 'STORAGE_KEY_CACHED_TOKEN_LIST_V2';

interface tokenDiscoveryFetcherArg {
  cacheKey: string;
  network: Networks;
  accountNumber: number;
  backgroundCaller: IBackgroundCaller;
  storage: IStorage;
}

/**
 * returns cached tokens from storage if present, null otherwise
 */
async function restoreCachedTokens(cacheKey: string, storage: IStorage): Promise<CachedTokenInfo[] | null> {
  try {
    const cachedTokensString = await storage.getItem(cacheKey);
    const cachedTokens = JSON.parse(cachedTokensString);
    if (Array.isArray(cachedTokens) && cachedTokens.length > 0) {
      return cachedTokens;
    }
  } catch (_) {}
  return null;
}

export const tokenDiscoveryFetcher = async (arg: tokenDiscoveryFetcherArg): Promise<CachedTokenInfo[]> => {
  const { network, accountNumber, backgroundCaller, storage } = arg;

  const cacheKey = STORAGE_KEY_CACHED_TOKEN_LIST + network + accountNumber;

  if (network === NETWORK_SPARK || network === NETWORK_ARK || network === NETWORK_ARK_MUTINYNET) {
    if (!backgroundCaller.lazyInitWalletReady(network, accountNumber)) {
      // wallet not ready, definitely can use cached tokens (if any)
      const cachedTokens = await restoreCachedTokens(cacheKey, storage);
      if (cachedTokens) return cachedTokens;
    }

    const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
    assert(walletCanHaveTokens(wallet), 'Not a wallet that can have tokens');

    // we do NOT fetch from network, we rely on cached value inside wallet internals
    if (!wallet._lastBalanceFetch) {
      // balance never fetched yet, so we can use cached tokens (if any)
      const cachedTokens = await restoreCachedTokens(cacheKey, storage);
      if (cachedTokens) return cachedTokens;
    }

    const tokenInfos: CachedTokenInfo[] = wallet.getTokenBalances();
    if (tokenInfos.length > 0) {
      await storage.setItem(cacheKey, JSON.stringify(tokenInfos)); // saving to cache
    }
    return tokenInfos;
  } else if (network === NETWORK_RGB || network === NETWORK_RGB_TESTNET) {
    if (!backgroundCaller.lazyInitWalletReady(network, accountNumber)) {
      const cachedTokens = await restoreCachedTokens(cacheKey, storage);
      if (cachedTokens) return cachedTokens;
    }

    const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
    assert(wallet instanceof RgbWallet, 'Not an RGB wallet');

    // The wallet's own list, filled by `getOffchainBalance` (useBalance asks
    // every 30 s and brings the assets along). Until this instance has listed
    // its assets once, show the stored list instead of an empty one. After
    // that the wallet's list is the answer, an empty one too: a wallet
    // restored from its cloud copy can hold fewer assets than the one it
    // replaced, and the stored list must not keep showing those.
    if (!wallet._lastTokensFetch) {
      const cachedTokens = await restoreCachedTokens(cacheKey, storage);
      if (cachedTokens) return cachedTokens;
      return wallet.getTokenBalances();
    }

    const tokenInfos = wallet.getTokenBalances();
    await storage.setItem(cacheKey, JSON.stringify(tokenInfos));
    return tokenInfos;
  } else if (network === NETWORK_STACKS) {
    if (!backgroundCaller.lazyInitWalletReady(network, accountNumber)) {
      // wallet not ready, definitely can use cached tokens (if any)
      const cachedTokens = await restoreCachedTokens(cacheKey, storage);
      if (cachedTokens) return cachedTokens;
    }

    const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
    assert(wallet instanceof StacksWallet, 'Not a Stacks wallet');

    await wallet.fetchTokenBalances();
    const tokenInfos: CachedTokenInfo[] = [];
    for (const token of wallet.getTokenBalances()) {
      tokenInfos.push(token);
    }

    if (tokenInfos.length > 0) {
      await storage.setItem(cacheKey, JSON.stringify(tokenInfos)); // saving to cache
    }

    return tokenInfos;
  } else if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) {
    const tokens = getTokenList(network).map((token) => ({
      ...token,
      balance: undefined,
    }));
    return tokens;
  } else {
    // For all other networks, return the standard token list
    // Adapt TokenInfo[] to CachedTokenInfo[] by adding a default balance

    const tokens = getTokenList(network).map((token) => ({
      ...token,
      balance: undefined,
    }));

    return tokens;
  }
};

export function useTokenDiscovery(network: Networks, accountNumber: number, backgroundCaller: IBackgroundCaller, storage: IStorage, refreshInterval = 5_000) {
  const shouldRefresh =
    network === NETWORK_SPARK || network === NETWORK_STACKS || network === NETWORK_ARK || network === NETWORK_ARK_MUTINYNET || network === NETWORK_RGB || network === NETWORK_RGB_TESTNET;

  const arg: tokenDiscoveryFetcherArg = {
    cacheKey: 'tokenDiscoveryFetcher',
    network,
    accountNumber,
    backgroundCaller,
    storage,
  };

  const { data, error, isLoading, mutate } = useSWR(arg, tokenDiscoveryFetcher, {
    refreshInterval: shouldRefresh ? refreshInterval : undefined,
    refreshWhenHidden: false,
    keepPreviousData: true,
  });

  return {
    tokenList: data ?? [],
    isLoading,
    error: error instanceof Error ? error : error ? new Error('Unknown error') : null,
    mutate,
  };
}
