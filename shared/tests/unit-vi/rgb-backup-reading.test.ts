import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RgbBackupLostError, type RgbBackupPersistedState } from '../../class/wallets/rgb-wallet';
import { readRgbBackupStatus, retryClosedRgbWallet, RGB_CLOSED_RETRY_MS, RGB_LOST_RETRY_MS, rgbBackupPollMs, rgbBackupReading, RgbStatusReadError } from '../../hooks/useRgbBackupStatus';
import { NETWORK_RGB_TESTNET } from '../../types/networks';
import { deserialize, serialize } from '../../class/swr-cache-serializer';

const ledger = (over: Partial<RgbBackupPersistedState> = {}): RgbBackupPersistedState =>
  ({ pendingMutations: 0, lastBackupAt: 1_766_000_000, lastBackupError: null, ...over }) as RgbBackupPersistedState;

describe('what the RGB backup banner is told', () => {
  // Both apps keep what a read gave between launches, and a read that fails
  // leaves the data of the read before it in place.
  it('a wallet that opened earlier and does not open now is closed, whatever its ledger said then', () => {
    const reading = rgbBackupReading(ledger(), new RgbStatusReadError(new Error('The engine did not start')));

    expect(reading.openError).toBe('The RGB wallet could not be opened: The engine did not start');
    expect(reading).toMatchObject({ status: 'synced', pendingCount: 0, lastError: null, lastBackupAt: null });
  });

  it('a wallet that never opened is closed, and says why', () => {
    expect(rgbBackupReading(undefined, new RgbStatusReadError(new RgbBackupLostError())).openError).toContain('no longer on the backup server');
  });

  // Both apps keep the SWR cache between launches, errors too. The popup
  // opened with "the wallet is not open" for as long as the wallet took to
  // open, whenever the launch before had ended on a failed read.
  it('an error kept from the launch before is not this launch\u2019s: the wallet is opening, and its last ledger is read', () => {
    const kept = deserialize(serialize({ data: ledger({ pendingMutations: 1 }), error: new RgbStatusReadError(new Error('offline')) }));

    expect(kept.error).toBeInstanceOf(Error);
    expect(rgbBackupReading(kept.data, kept.error)).toMatchObject({ status: 'pending', pendingCount: 1, openError: null });
    expect(rgbBackupReading(undefined, kept.error)).toMatchObject({ status: 'synced', openError: null });
  });

  it('a read that fails in this launch is marked as such, with its reason kept for the wording', async () => {
    const reason = new RgbBackupLostError();
    const backgroundCaller = {
      lazyInitWallet: async () => {
        throw reason;
      },
    };

    const failed = await readRgbBackupStatus({ cacheKey: 'rgbBackupStatus', network: NETWORK_RGB_TESTNET, accountNumber: 0, backgroundCaller } as never).catch((e) => e);

    expect(failed).toBeInstanceOf(RgbStatusReadError);
    expect(failed.reason).toBe(reason);
    expect(rgbBackupReading(ledger(), failed).openError).toContain('no longer on the backup server');
  });

  it('nothing is said before the first read ends', () => {
    expect(rgbBackupReading(undefined, undefined)).toEqual({ status: 'synced', pendingCount: 0, lastBackupAt: null, lastError: null, openError: null });
  });

  it('an open wallet reads as its ledger: synced, pending, failed', () => {
    expect(rgbBackupReading(ledger(), undefined)).toMatchObject({ status: 'synced', openError: null, lastBackupAt: 1_766_000_000 });
    expect(rgbBackupReading(ledger({ pendingMutations: 2 }), undefined)).toMatchObject({ status: 'pending', pendingCount: 2, openError: null });
    const failure = { kind: 'conflict', message: 'used elsewhere', at: 1 } as unknown as RgbBackupPersistedState['lastBackupError'];
    expect(rgbBackupReading(ledger({ pendingMutations: 1, lastBackupError: failure }), undefined)).toMatchObject({ status: 'failed', lastError: failure, pendingCount: 1 });
  });
});

// "Backup pending. Usually clears within seconds" stayed on screen for up to
// half a minute after the upload was done: the ledger was read every 30 s.
describe('how soon the backup ledger is read again', () => {
  it('within seconds while an upload is under way', () => {
    expect(rgbBackupPollMs(ledger({ pendingMutations: 1 }))).toBeLessThanOrEqual(3_000);
  });

  it('at the slow pace when nothing is pending, when the last upload failed, and before the first read', () => {
    const failure = { kind: 'network', message: 'offline', at: 1 } as unknown as RgbBackupPersistedState['lastBackupError'];
    expect(rgbBackupPollMs(ledger())).toBe(30_000);
    expect(rgbBackupPollMs(ledger({ pendingMutations: 1, lastBackupError: failure }))).toBe(30_000);
    expect(rgbBackupPollMs(undefined)).toBe(30_000);
    expect(rgbBackupPollMs(null)).toBe(30_000);
  });
});

// Seen on Android after an outage of four minutes: the wallet opened again through the retry of another read, the
// balance came, and "The RGB wallet is not open" stayed over it for three more minutes, with assets and history
// waiting for the notice to go. SWR does not poll a read that ended in an error, and its own retries double.
describe('how soon a wallet that did not open is asked for again', () => {
  const closed = () => new RgbStatusReadError(new Error('Network request failed'));
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('ten seconds later, however many times it has failed', () => {
    const revalidate = vi.fn();
    retryClosedRgbWallet(closed(), 'pace', {}, revalidate, { retryCount: 40, dedupe: true });
    vi.advanceTimersByTime(RGB_CLOSED_RETRY_MS - 1);
    expect(revalidate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revalidate.mock.calls).toEqual([[{ retryCount: 40, dedupe: true }]]);
    expect(RGB_CLOSED_RETRY_MS).toBe(10_000);
  });

  // SWR asks for a retry after every read that failed, and a press of "Tap to try again", the app coming back to the
  // front and a screen that refreshed the banner are each such a read. With a retry of its own for each, five presses
  // left eleven of them running side by side for as long as the wallet stayed closed.
  it('one retry waits for a wallet: a read that failed later takes the place of the one waiting', () => {
    const revalidate = vi.fn();
    retryClosedRgbWallet(closed(), 'one', {}, revalidate, 'first');
    vi.advanceTimersByTime(4_000);
    retryClosedRgbWallet(closed(), 'one', {}, revalidate, 'second');
    vi.advanceTimersByTime(RGB_CLOSED_RETRY_MS - 1);
    expect(revalidate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revalidate.mock.calls).toEqual([['second']]);
    vi.advanceTimersByTime(60_000);
    expect(revalidate).toHaveBeenCalledOnce();
  });

  it('each wallet has its own: the retry of one does not take the place of another\u2019s', () => {
    const revalidate = vi.fn();
    retryClosedRgbWallet(closed(), 'testnet', {}, revalidate, 'testnet');
    retryClosedRgbWallet(closed(), 'mainnet', {}, revalidate, 'mainnet');
    vi.advanceTimersByTime(RGB_CLOSED_RETRY_MS);
    expect(revalidate.mock.calls).toEqual([['testnet'], ['mainnet']]);
  });

  it('a retry that fails is followed by the next', () => {
    const revalidate = vi.fn();
    retryClosedRgbWallet(closed(), 'again', {}, revalidate, 1);
    vi.advanceTimersByTime(RGB_CLOSED_RETRY_MS);
    retryClosedRgbWallet(closed(), 'again', {}, revalidate, 2);
    vi.advanceTimersByTime(RGB_CLOSED_RETRY_MS);
    expect(revalidate.mock.calls).toEqual([[1], [2]]);
  });

  // Every try is a download attempt, an engine opened and closed and a question to the backup server, and none of
  // them brings a lost backup back.
  it('a backup that is gone from the server is asked for once a minute, not every ten seconds', () => {
    const revalidate = vi.fn();
    retryClosedRgbWallet(new RgbStatusReadError(new RgbBackupLostError()), 'lost', {}, revalidate, 'lost');
    vi.advanceTimersByTime(RGB_LOST_RETRY_MS - 1);
    expect(revalidate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revalidate.mock.calls).toEqual([['lost']]);
    expect(RGB_LOST_RETRY_MS).toBe(60_000);
  });
});
