import { useMemo } from 'react';
import { getAvailableNetworks, getReachableRgbNetwork, networkFromLink, Networks, RgbNetworks } from '../types/networks';
import { getIsTestnet } from '../models/network-getters';
import { useSetting } from './useSettings';
import { AllNetworkInfos } from '../models/all-network-infos';

/**
 * Hook that returns available networks filtered by testnet settings
 * Filters out testnet networks if showTestnets is set to 'OFF'
 */
export const useAvailableNetworks = (): Networks[] => {
  const showTestnets = useSetting('showTestnets');

  return useMemo(() => {
    const allNetworks = getAvailableNetworks().sort((a, b) => AllNetworkInfos[a].sortIndex - AllNetworkInfos[b].sortIndex);

    if (showTestnets === 'ON') {
      return allNetworks;
    }

    // Filter out testnet networks when showTestnets is 'OFF'
    return allNetworks.filter((network) => !getIsTestnet(network));
  }, [showTestnets]);
};

/** The RGB network this user can reach, if any (see `getReachableRgbNetwork`). */
export const useReachableRgbNetwork = (): RgbNetworks | undefined => getReachableRgbNetwork(useSetting('showTestnets') === 'ON');

/** The network a link into the app names, unless it is an RGB network this user cannot reach (see `networkFromLink`). */
export const useNetworkFromLink = (named: string | undefined): Networks | undefined => networkFromLink(named, useSetting('showTestnets') === 'ON');
