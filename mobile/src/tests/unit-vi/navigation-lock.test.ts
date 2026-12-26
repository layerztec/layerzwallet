import { describe, expect, it } from 'vitest';

import { isInMainApp } from '../../utils/navigationUtils';

// The app asks for biometrics again only on the screens of this list. A
// screen that is not on it stays usable after the app was locked.
describe('screens that lock again with the app', () => {
  it.each(['WalletConnectApproveModal', 'WalletConnectSessions', 'receive-rgb-token', 'utxo-manager', 'issue-asset'])('%s is one of them', (screen) => {
    expect(isInMainApp([screen])).toBe(true);
  });

  // The send flow of every network: a payment waiting on its confirm screen
  // could be confirmed by whoever picked the phone up after the lock.
  it.each([[['send']], [['send', 'send-address']], [['send', 'send-confirm']], [['send', 'withdraw-lightning']]])('the send flow is: %j', (segments) => {
    expect(isInMainApp(segments)).toBe(true);
  });

  // The home moved under the tabs and fell off the list: balances, assets and
  // history stayed readable after the lock, until another screen was opened.
  it.each([[['(tabs)', 'home']], [['(tabs)', 'explorer']], [['(tabs)', 'swaps']], [['(tabs)']]])('the tabs are: %j', (segments) => {
    expect(isInMainApp(segments)).toBe(true);
  });

  it('the screens before the wallet is unlocked are not', () => {
    expect(isInMainApp(['onboarding', 'import-wallet'])).toBe(false);
    expect(isInMainApp(['BiometricLogin'])).toBe(false);
  });
});
