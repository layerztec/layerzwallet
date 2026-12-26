import { Redirect, useLocalSearchParams } from 'expo-router';
import React, { useContext, useLayoutEffect } from 'react';

import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useNetworkFromLink } from '@shared/hooks/useAvailableNetworks';
import { NETWORK_LIGHTNING } from '@shared/types/networks';
import { useSendFlow } from './_layout';

export type SendParams = {
  address?: string;
  amount?: string;
  token?: string;
  network?: string;
};

const SendIndex: React.FC = () => {
  const params = useLocalSearchParams<SendParams>();
  const { setAddress, setAmount, setToken, setNetwork: setFlowNetwork } = useSendFlow();
  const { network, setNetwork } = useContext(NetworkContext);
  // Any screen can be opened by a link into the app: an RGB network the user
  // cannot reach is not taken from one.
  const linkedNetwork = useNetworkFromLink(params.network);

  // Set params in context if provided
  useLayoutEffect(() => {
    if (params.address) {
      setAddress(params.address);
    }
    if (params.amount) {
      setAmount(params.amount);
    }
    if (params.token) {
      setToken(params.token);
    }
    if (linkedNetwork) {
      setNetwork(linkedNetwork);
      // The flow keeps its own network, taken from the layer the user was on.
      // Entered from the USDT layer it would stay "USDT" without this.
      setFlowNetwork(linkedNetwork);
    }
  }, [params.address, params.amount, params.token, linkedNetwork, setAddress, setAmount, setToken, setNetwork, setFlowNetwork]);

  // Route to lightning address screen for lightning networks
  if (network === NETWORK_LIGHTNING) {
    return <Redirect href="/send/send-address-lightning" />;
  }

  return <Redirect href="/send/send-address" />;
};

export default SendIndex;
