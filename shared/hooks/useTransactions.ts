import assert from 'assert';
import useSWR from 'swr';

import { EvmWallet } from '@shared/class/evm-wallet';
import { SparkWallet } from '@shared/class/wallets/spark-wallet';
import { ArkWallet } from '@shared/class/wallets/ark-wallet';
import { RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { StacksWallet } from '@shared/class/wallets/stacks-wallet';
import { CommonTransaction } from '@shared/types/common-transaction';
import { AllNetworkInfos } from '../models/all-network-infos';
import { IBackgroundCaller } from '../types/IBackgroundCaller';
import {
  NETWORK_ARK,
  NETWORK_ARK_MUTINYNET,
  NETWORK_BITCOIN,
  NETWORK_LIGHTNING,
  NETWORK_LIQUID,
  NETWORK_LIQUID_TESTNET,
  NETWORK_RGB,
  NETWORK_RGB_TESTNET,
  NETWORK_ROOTSTOCK,
  NETWORK_SPARK,
  NETWORK_STACKS,
  NETWORK_USDT,
  Networks,
} from '../types/networks';
import { RGB_USDT_MAINNET } from '@shared/models/rgb-usdt';
import { USDT_TOKENS } from '@shared/models/token-list';

interface txFetcherArg {
  cacheKey: string;
  accountNumber: number;
  network: Networks;
  backgroundCaller: IBackgroundCaller;
}

/**
 * extra key `backgroundCaller` can mutate unpredictably, causing more cache saves, and messing up logic. this middleware removes it from the key
 */
function keyCleanupMiddleware(useSWRNext: any) {
  return (key: any, fetcher: any, config: any) => {
    let newKey = key;
    if (typeof key === 'object' && key.backgroundCaller) {
      newKey = Object.assign({}, key);
      delete newKey.backgroundCaller;
    }

    return useSWRNext(newKey, () => fetcher(key), config);
  };
}

export const txFetcher = async (arg: txFetcherArg): Promise<CommonTransaction[]> => {
  const { accountNumber, network, backgroundCaller } = arg;

  try {
    if ([NETWORK_BITCOIN, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET].includes(network as any)) {
      return await backgroundCaller.getCommonTransactions(network, accountNumber);
    }

    if (AllNetworkInfos[network].etherScanApiUrl) {
      const wallet = new EvmWallet();
      wallet.address = await backgroundCaller.getAddress(network, accountNumber);
      wallet.network = network;
      wallet.etherScanApiUrl = AllNetworkInfos[network].etherScanApiUrl;
      await wallet.fetchTransactions();
      const txs = wallet.getCommonTransactions();
      return txs;
    }

    if (network === NETWORK_SPARK) {
      const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof SparkWallet, 'Not a Spark wallet');
      return await wallet.getCommonTransactions();
    }

    if (network === NETWORK_STACKS) {
      const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof StacksWallet, 'Not a Stacks wallet');
      return await wallet.getCommonTransactions();
    }

    if (network === NETWORK_LIGHTNING) {
      // join Spark and Ark
      const sparkWallet = await backgroundCaller.lazyInitWallet(NETWORK_SPARK, accountNumber);
      assert(sparkWallet instanceof SparkWallet, 'Not a Spark wallet');
      const tsx = await sparkWallet.getCommonTransactions();
      const arkWallet = await backgroundCaller.lazyInitWallet(NETWORK_ARK, accountNumber);
      assert(arkWallet instanceof ArkWallet, 'Not an Ark wallet');
      const arkTx = await arkWallet.getCommonTransactions();
      tsx.push(...arkTx);
      return tsx
        .filter((tx) => tx?.amount !== undefined && tx.amount > 0) // filter out token transfers
        .sort((a, b) => b.timestamp - a.timestamp);
    }

    if (network === NETWORK_ARK_MUTINYNET || network === NETWORK_ARK) {
      const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof ArkWallet, 'Not an Ark wallet');
      return await wallet.getCommonTransactions();
    }

    if (network === NETWORK_RGB || network === NETWORK_RGB_TESTNET) {
      const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof RgbWallet, 'Not an RGB wallet');
      return await wallet.getCommonTransactions();
    }

    if (network === NETWORK_USDT) {
      // The RGB wallet (mainnet only, like the total) opens next to the other two, and they wait for that only so long:
      // opening it needs its backup server. A wallet that cannot open, is slow to, or cannot read its history does not
      // take the history of the other layers away with it: its rows come with a later refresh. Its own notice is on
      // the RGB network's home, not on this layer.
      const rgbFailed = (error: unknown) => void globalThis.handleError?.(error, 'useTransactions.ts:usdt-rgb');
      const rgbWalletOpen = backgroundCaller.lazyInitWallet(NETWORK_RGB, accountNumber).catch(rgbFailed);
      const rgbIsLate = new Promise<undefined>((resolve) => setTimeout(resolve, 10_000));
      // join Liquid and Rootstock, filter by token transactions
      const liquidTxs = await backgroundCaller.getCommonTransactions(NETWORK_LIQUID, accountNumber);
      const rootstockWallet = new EvmWallet();
      rootstockWallet.address = await backgroundCaller.getAddress(NETWORK_ROOTSTOCK, accountNumber);
      rootstockWallet.network = NETWORK_ROOTSTOCK;
      rootstockWallet.etherScanApiUrl = AllNetworkInfos[NETWORK_ROOTSTOCK].etherScanApiUrl;
      await rootstockWallet.fetchTransactions();
      const rootstockTxs = rootstockWallet.getCommonTransactions();
      const rgbWallet = await Promise.race([rgbWalletOpen, rgbIsLate]);
      const rgbTxs = rgbWallet instanceof RgbWallet ? ((await rgbWallet.getCommonTransactions().catch(rgbFailed)) ?? []) : [];
      const tsx = [...liquidTxs, ...rootstockTxs, ...rgbTxs];
      const USDT_IDS = [...Object.values(USDT_TOKENS).flatMap((network) => network), RGB_USDT_MAINNET.assetId].map((id) => id.toLowerCase());
      return tsx
        .filter((tx) => {
          // show token transfers only
          return tx.tokenTransfers?.some((token) => USDT_IDS.includes(token.tokenId.toLowerCase()));
        })
        .sort((a, b) => b.timestamp - a.timestamp);
    }

    return [];
  } catch (error) {
    globalThis.handleError?.(error, 'useTransactions.ts');
    console.error('tx fetch error', error);
    throw error;
  }
};

export function useTransactions(network: Networks, accountNumber: number, backgroundCaller: IBackgroundCaller) {
  let refreshInterval = 60_000; // 1 min

  switch (network) {
    case NETWORK_SPARK:
    case NETWORK_ARK_MUTINYNET:
      refreshInterval = 20_000;
      break;

    case NETWORK_RGB:
    case NETWORK_RGB_TESTNET:
      refreshInterval = 60_000;
      break;

    case NETWORK_LIGHTNING:
    case NETWORK_LIQUID:
    case NETWORK_LIQUID_TESTNET:
      refreshInterval = 20_000;
      break;

    case NETWORK_BITCOIN:
      refreshInterval = 60_000;
  }

  const arg: txFetcherArg = { cacheKey: 'txFetcher', accountNumber, network, backgroundCaller };
  const { data, error, isLoading, mutate } = useSWR(arg, txFetcher, {
    use: [keyCleanupMiddleware],
    refreshInterval,
    refreshWhenHidden: false,
    keepPreviousData: true,
  });

  return {
    transactions: data,
    isLoading,
    error,
    mutate,
  };
}
