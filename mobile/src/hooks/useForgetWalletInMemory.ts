import { useContext } from 'react';
import { useSWRConfig } from 'swr';

import { forgetWalletInMemory } from '@/src/utils/forgetWalletInMemory';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';

/** For the screens that clear the wallet's storage: see `forgetWalletInMemory`. */
export function useForgetWalletInMemory(): () => void {
  const { cache } = useSWRConfig();
  const { setAccountNumber } = useContext(AccountNumberContext);
  const { setNetwork } = useContext(NetworkContext);
  return () => forgetWalletInMemory({ cache, setAccountNumber, setNetwork });
}
