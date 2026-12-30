import BigNumber from 'bignumber.js';
import { ethers } from 'ethers';

import { DEFAULT_NETWORK } from '../config';
import { capitalizeFirstLetter, hexStr } from '../modules/string-utils';
import { getAvailableNetworks, NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_BITCOIN, NETWORK_RGB, NETWORK_RGB_TESTNET, NETWORK_SPARK, NETWORK_STACKS, Networks } from '../types/networks';
import { AllNetworkInfos } from './all-network-infos';

/** The name a network is shown under: its id with a capital letter, except RGB, whose name is an acronym. */
export function getNetworkLabel(network: Networks): string {
  return network === NETWORK_RGB || network === NETWORK_RGB_TESTNET ? AllNetworkInfos[network].displayName : capitalizeFirstLetter(network);
}

/**
 * Returns hex ChainId for the network
 */
export function getChainIdByNetwork(network: Networks): string {
  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error('Network not implemented');
  }

  // hexStr returns undefined only if input is undefined
  return hexStr(AllNetworkInfos[network].chainId)!;
}

export function getNetworkByChainId(chainId: string): Networks | undefined {
  // Only consider EVM networks: wallet_switchEthereumChain is EVM-only, and non-EVM
  // networks share placeholder chainIds (e.g. 0) that would cause false matches.
  for (const net of getAvailableNetworks()) {
    if (!AllNetworkInfos[net]?.isEVM) continue;
    if (getChainIdByNetwork(net) === chainId) {
      return net;
    }
  }

  return undefined;
}

export function getTickerByNetwork(network: Networks): string {
  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error('Network not implemented');
  }

  return AllNetworkInfos[network].ticker;
}

export function getDecimalsByNetwork(network: Networks): number {
  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error('Network not implemented');
  }

  return AllNetworkInfos[network].decimals;
}

export function getExplorerUrlByNetwork(network: Networks): string {
  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error('Network not implemented');
  }

  return AllNetworkInfos[network].explorerUrl;
}

export function getRpcProvider(network: Networks): ethers.JsonRpcProvider {
  if (network === NETWORK_BITCOIN) {
    throw new Error('You`re on the wrong network, switch to an EVM-compatible sidechain');
  }

  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error('Network not implemented');
  }

  return new ethers.JsonRpcProvider(AllNetworkInfos[network].rpcUrl, new BigNumber(getChainIdByNetwork(network)).toNumber());
}

export function getIsTestnet(network: Networks): boolean {
  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error(`Network not implemented: ${network}`);
  }

  return Boolean(AllNetworkInfos[network].isTestnet);
}

/**
 * The network to select after a setting was changed, when the selected one cannot stay: with test networks hidden while
 * one of them is selected, its page would stay up over a wallet that nothing may open any more. Undefined: it stays.
 */
export function networkAfterSetting(key: string, value: unknown, selected: Networks): Networks | undefined {
  return key === 'showTestnets' && value === 'OFF' && getIsTestnet(selected) ? DEFAULT_NETWORK : undefined;
}

export function getKnowMoreUrl(network: Networks): string | undefined {
  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error(`Network not implemented: ${network}`);
  }

  return AllNetworkInfos[network].knowMoreUrl;
}

export function getIsEVM(network: Networks): boolean {
  if (!AllNetworkInfos[network]) {
    // safeguard
    throw new Error(`Network not implemented: ${network}`);
  }

  return Boolean(AllNetworkInfos[network].isEVM);
}

export function getIsAccountBased(network: Networks): boolean {
  return network === NETWORK_ARK || network === NETWORK_ARK_MUTINYNET || network === NETWORK_SPARK || network === NETWORK_STACKS || network === NETWORK_RGB || network === NETWORK_RGB_TESTNET;
}
