/**
 * Utility functions for navigation and route detection
 */

/**
 * List of all main app screens that require authentication
 */
const MAIN_APP_SCREENS = [
  'Home',
  // The tabs: the home of every network lives there since it moved from
  // `/Home`, with the balances, the assets and the history.
  '(tabs)',
  'Settings',
  'Receive',
  'SendAccountBased',
  'SendBtc',
  'SendEvm',
  'Transactions',
  'BackdoorNetworkSwitcher',
  'Changelog',
  'SeedBackup',
  'Tools',
  'Onramp',
  'AskPassword',
  'DAppBrowser',
  'Action',
  'PocketSwitch',
  'TransactionDetails',
  'transfer',
  'TransferDetails',
  // The send flow, every network's: a payment left on its confirm screen
  // must not be confirmable by whoever picks the phone up after the lock.
  'send',
  // RGB. A connection request left on screen must not be answerable by
  // whoever picks the phone up after the app was locked.
  'WalletConnectApproveModal',
  'WalletConnectSessions',
  'receive-rgb-token',
  'utxo-manager',
  'issue-asset',
] as const;

/**
 * Determines if the user is currently in a main app screen (indicates they've authenticated before)
 * @param segments - Array of route segments from useSegments()
 * @returns boolean - true if user is in a main app screen
 */
export function isInMainApp(segments: string[]): boolean {
  return segments.some((segment) => MAIN_APP_SCREENS.includes(segment as any));
}

export { MAIN_APP_SCREENS };
