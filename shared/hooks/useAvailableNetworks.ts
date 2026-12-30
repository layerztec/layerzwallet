import { useMemo } from 'react';
import { getAvailableNetworks, networkFromLink, Networks } from '../types/networks';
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

/** The network a link into the app names, unless it is the RGB test network and this user has test networks hidden (see `networkFromLink`). */
export const useNetworkFromLink = (named: string | undefined): Networks | undefined => networkFromLink(named, useSetting('showTestnets') === 'ON');
