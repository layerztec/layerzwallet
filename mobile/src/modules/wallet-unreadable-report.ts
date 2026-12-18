import Bugsnag from '@bugsnag/expo';

import { STORAGE_KEY_MNEMONIC } from '@shared/types/IStorage';
import { getSecureStorageReadError } from '../class/secure-storage';

const MAX_READ_ERROR_LENGTH = 500;

/** The text of a read error without long encoded runs: a parse error can quote the stored item. */
function describeReadError(error: unknown): string {
  return String(error)
    .replace(/[A-Za-z0-9+/=\\]{40,}/g, '[removed]')
    .slice(0, MAX_READ_ERROR_LENGTH);
}

/**
 * Tells Bugsnag that this device holds wallet data but could not read its seed, or that a retry read it.
 * Sends the read error only, never wallet data.
 */
export function reportWalletUnreadable(stage: 'shown' | 'recovered') {
  try {
    const isShown = stage === 'shown';
    const readError = getSecureStorageReadError(STORAGE_KEY_MNEMONIC);
    const error = new Error(isShown ? 'Wallet data found but the seed cannot be read' : 'Seed readable again after a retry');
    error.name = isShown ? 'WalletUnreadable' : 'WalletReadableAgain';
    Bugsnag.notify(error, (event) => {
      event.severity = isShown ? 'warning' : 'info';
      if (isShown) {
        event.addMetadata('walletUnreadable', { seedRead: readError ? 'failed' : 'empty', readError: readError ? describeReadError(readError) : undefined });
      }
    });
  } catch (e) {
    console.error('Error reporting an unreadable wallet:', e);
  }
}
