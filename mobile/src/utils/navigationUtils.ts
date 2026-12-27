/**
 * Utility functions for navigation and route detection
 */

import { EStep } from '@shared/hooks/InitializationContext';

/**
 * List of all main app screens that require authentication
 */
const MAIN_APP_SCREENS = [
  'Home',
  // The tabs: the home of every network lives there, with the balances, the assets and the history.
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
  // The send flow, every network's: a payment left on its confirm screen must not be confirmable by whoever picks the phone up after the lock.
  'send',
  // RGB. A connection request left on screen must not be answerable after the lock either.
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

/**
 * The screen the app shows for an initialization step
 */
export function getRouteForStep(step: EStep) {
  switch (step) {
    case EStep.INTRO:
      return '/onboarding/intro';
    case EStep.WALLET_UNREADABLE:
      return '/onboarding/wallet-unreadable';
    case EStep.PASSWORD:
      return '/onboarding/create-password';
    case EStep.UNLOCK_PASSWORD:
      // seed encrypted, we need to ask for a password to decrypt the seed
      return '/UnlockPassword';
    case EStep.TOS:
      return '/onboarding/tos';
    default:
      // If the app is ready, redirect to tabs - the protected routes will handle auth
      return '/(tabs)/home';
  }
}

export { MAIN_APP_SCREENS };

/**
 * True when the step belongs to a wallet whose seed was read.
 * INTRO does not count: onboarding writes a new seed.
 */
export function isSeedReadableStep(step: EStep): boolean {
  return step !== EStep.WALLET_UNREADABLE && step !== EStep.INTRO;
}
