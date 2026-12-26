import { DEFAULT_NETWORK } from '@shared/config';
import { Networks } from '@shared/types/networks';

interface WalletMemory {
  /** The SWR cache: answers keyed by network and account, not by wallet. */
  cache: { keys(): IterableIterator<string>; delete(key: string): void };
  setAccountNumber: (accountNumber: number) => void;
  setNetwork: (network: Networks) => void;
}

/**
 * What the app holds in memory about the wallet on this device besides its
 * storage. After the storage was cleared these go too, or the next wallet
 * starts with the last one's: its cached balances and history, its account
 * number, and its selected network (an RGB test network, say, in a wallet that
 * has test networks hidden).
 */
export function forgetWalletInMemory({ cache, setAccountNumber, setNetwork }: WalletMemory): void {
  for (const key of [...cache.keys()]) cache.delete(key);
  setAccountNumber(0);
  setNetwork(DEFAULT_NETWORK);
}
