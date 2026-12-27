import { beforeEach, describe, expect, test, vi } from 'vitest';
import { STORAGE_KEY_MNEMONIC } from '@shared/types/IStorage';
import { reportWalletUnreadable } from '../../modules/wallet-unreadable-report';

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  readErrors: new Map<string, unknown>(),
}));

vi.mock('@bugsnag/expo', () => ({ default: { notify: mocks.notify } }));
vi.mock('../../class/secure-storage', () => ({ getSecureStorageReadError: (key: string) => mocks.readErrors.get(key) }));

/** What Bugsnag would send for the only report made so far. */
function sentReport() {
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  const [error, onError] = mocks.notify.mock.calls[0];
  const event = { severity: '', metadata: {} as Record<string, unknown>, addMetadata: (section: string, values: unknown) => (event.metadata[section] = values) };
  onError(event);
  return { name: error.name, message: error.message, severity: event.severity, metadata: event.metadata };
}

describe('reportWalletUnreadable', () => {
  beforeEach(() => {
    mocks.notify.mockReset();
    mocks.readErrors.clear();
  });

  test('reports the read error when the seed read failed', () => {
    mocks.readErrors.set(STORAGE_KEY_MNEMONIC, new Error('Could not decrypt the value'));

    reportWalletUnreadable('shown');

    expect(sentReport()).toEqual({
      name: 'WalletUnreadable',
      message: 'Wallet data found but the seed cannot be read',
      severity: 'warning',
      metadata: { walletUnreadable: { seedRead: 'failed', readError: 'Error: Could not decrypt the value' } },
    });
  });

  test('reports an empty seed entry when the read did not fail', () => {
    reportWalletUnreadable('shown');

    expect(sentReport().metadata).toEqual({ walletUnreadable: { seedRead: 'empty', readError: undefined } });
  });

  test('leaves long encoded data out of the read error', () => {
    const storedItem = 'QUJD'.repeat(40);
    mocks.readErrors.set(STORAGE_KEY_MNEMONIC, new Error(`Could not parse the encrypted JSON item: Unterminated string at character 9 of {"ct":"${storedItem}`));

    reportWalletUnreadable('shown');

    expect(sentReport().metadata).toEqual({
      walletUnreadable: { seedRead: 'failed', readError: 'Error: Could not parse the encrypted JSON item: Unterminated string at character 9 of {"ct":"[removed]' },
    });
  });

  test('cuts a long read error', () => {
    mocks.readErrors.set(STORAGE_KEY_MNEMONIC, new Error('no key. '.repeat(100)));

    reportWalletUnreadable('shown');

    const { readError } = sentReport().metadata.walletUnreadable as { readError: string };
    expect(readError).toHaveLength(500);
  });

  test('reports that a retry read the seed', () => {
    reportWalletUnreadable('recovered');

    expect(sentReport()).toEqual({ name: 'WalletReadableAgain', message: 'Seed readable again after a retry', severity: 'info', metadata: {} });
  });

  test('does not throw when Bugsnag does', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.notify.mockImplementation(() => {
      throw new Error('Bugsnag is down');
    });

    expect(() => reportWalletUnreadable('shown')).not.toThrow();
  });
});
