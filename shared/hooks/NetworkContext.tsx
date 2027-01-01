import React, { createContext, ReactNode, useCallback, useEffect, useState } from 'react';
import { DEFAULT_NETWORK } from '../config';
import { getChainIdByNetwork } from '../models/network-getters';
import { IBackgroundCaller } from '../types/IBackgroundCaller';
import { IMessenger } from '../modules/messenger';
import { getAvailableNetworks, Networks } from '../types/networks';
import { IStorage } from '../types/IStorage';

interface INetworkContext {
  network: Networks;
  setNetwork: React.Dispatch<React.SetStateAction<Networks>>;
  /**
   * Takes over the network selected outside of this page: a site asks for one with `wallet_switchEthereumChain`.
   * `isWanted` has the last word, once the selected network is read.
   */
  reloadNetwork: (isWanted?: (selected: Networks) => boolean) => Promise<void>;
}

export const NetworkContext = createContext<INetworkContext>({
  network: DEFAULT_NETWORK,
  setNetwork: () => {
    throw new Error('This should never happen');
  },
  reloadNetwork: () => {
    throw new Error('This should never happen');
  },
});

export const STORAGE_SELECTED_NETWORK = 'STORAGE_SELECTED_NETWORK';

interface NetworkContextProviderProps {
  children: ReactNode;
  storage: IStorage;
  backgroundCaller: IBackgroundCaller;
  messenger: IMessenger;
}

export const NetworkContextProvider: React.FC<NetworkContextProviderProps> = (props) => {
  const [isLoaded, setIsLoaded] = useState(false);
  const [network, setNetwork] = useState<Networks>(DEFAULT_NETWORK);

  const reloadNetwork = useCallback(
    async (isWanted: (selected: Networks) => boolean = () => true) => {
      const response = (await props.storage.getItem(STORAGE_SELECTED_NETWORK)) as Networks;

      // checking types manually, in runtime:
      if (getAvailableNetworks().includes(response) && isWanted(response)) setNetwork(response);
    },
    [props.storage]
  );

  // initial load:
  useEffect(() => {
    (async () => {
      await props.backgroundCaller.log('loading selected network...');
      await reloadNetwork();
      setIsLoaded(true);
    })();
  }, [reloadNetwork, props.backgroundCaller]);

  const setNetworkOverload = (value: ((prevState: Networks) => Networks) | Networks) => {
    if (value instanceof Function) {
      setNetwork(value(network)); // unsure
    } else {
      props.backgroundCaller.log('changing selected network to: ' + value);
      props.storage.setItem(STORAGE_SELECTED_NETWORK, value);
      setNetwork(value);

      // triggering event for any connected Dapp:
      props.messenger.sendEventCallbackFromPopupToContentScript({
        for: 'webpage',
        type: 'eventCallback',
        event: 'chainChanged',
        arg: getChainIdByNetwork(value),
      });
    }
  };

  if (!isLoaded) {
    return null;
  }

  return <NetworkContext.Provider value={{ network, setNetwork: setNetworkOverload, reloadNetwork }}>{props.children}</NetworkContext.Provider>;
};
