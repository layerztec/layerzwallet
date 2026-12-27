import { describe, expect, it, vi } from 'vitest';

import { forgetWalletInMemory } from '../../utils/forgetWalletInMemory';
import { DEFAULT_NETWORK } from '@shared/config';

// "Clear All Data" used to leave a blank screen that forced a restart, and the
// restart emptied the memory. Since the app goes on without one, the clear
// has to do that itself.
describe('what a clear takes out of memory', () => {
  const fixture = () => {
    const entries = new Map<string, unknown>([
      ['balance-bitcoin-0', { data: '5000' }],
      ['transactions-rgb_testnet-0', { data: [{ txid: 'old' }] }],
      ['tokens-rgb_testnet-0', { data: [{ id: 'rgb:old' }] }],
    ]);
    const cache = { keys: () => entries.keys(), delete: (key: string) => void entries.delete(key) };
    return { entries, deps: { cache, setAccountNumber: vi.fn(), setNetwork: vi.fn() } };
  };

  it("drops every cached answer: they are keyed by network and account, so the next wallet would be shown the last one's", () => {
    const { entries, deps } = fixture();
    forgetWalletInMemory(deps);
    expect([...entries.keys()]).toEqual([]);
  });

  it('goes back to the first account', () => {
    const { deps } = fixture();
    forgetWalletInMemory(deps);
    expect(deps.setAccountNumber).toHaveBeenCalledWith(0);
  });

  it('goes back to the default network: the cleared wallet may have had a test network selected', () => {
    const { deps } = fixture();
    forgetWalletInMemory(deps);
    expect(deps.setNetwork).toHaveBeenCalledWith(DEFAULT_NETWORK);
  });
});
