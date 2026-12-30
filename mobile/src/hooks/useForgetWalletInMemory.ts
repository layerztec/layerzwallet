import { useContext } from 'react';
import { useSWRConfig } from 'swr';

import { DEFAULT_NETWORK } from '@shared/config';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';

/**
 * For the screens that clear the wallet's storage. What the app holds in memory about the wallet goes too, or the
 * next wallet starts with the last one's: its cached balances and history, its account number, and its selected
 * network (an RGB test network, say, in a wallet that has test networks hidden).
 */
export function useForgetWalletInMemory(): () => void {
  const { cache } = useSWRConfig();
  const { setAccountNumber } = useContext(AccountNumberContext);
  const { setNetwork } = useContext(NetworkContext);
  return () => {
    // The SWR cache is keyed by network and account, not by wallet.
    for (const key of [...cache.keys()]) cache.delete(key);
    setAccountNumber(0);
    setNetwork(DEFAULT_NETWORK);
  };
}
