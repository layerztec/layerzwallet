import { beforeEach, describe, expect, it, vi } from 'vitest';

import { rgbOpenErrorText } from '../../class/wallets/rgb-wallet';
import { clearWalletCache, getMasterSeed, lazyInitWallet, lazyInitWalletReady, setMasterSeed } from '../../modules/wallet-utils';
import { IStorage, STORAGE_KEY_SETTINGS } from '../../types/IStorage';
import { NETWORK_RGB, NETWORK_RGB_TESTNET, RGB_MAINNET_ENABLED } from '../../types/networks';
import type { IRgbAdapter, IRgbWallet } from '../../types/rgb-adapter';

/**
 * The RGB engine derives its keys from the whole mnemonic and the adapters
 * have no account to pass, so every accountNumber reaches the same wallet and
 * funds. lazyInitWallet therefore pins RGB to account 0 (same policy as
 * Liquid): one cache/lock entry, one backup-ledger storage key, no split-brain
 * between the account the UI shows and the account the ledger writes.
 */

// Test networks are shown unless a test says otherwise: the test wallet is made only then.
function makeMemoryStorage(settings: Record<string, string> | null = { showTestnets: 'ON' }): IStorage & { _data: Record<string, string> } {
  const data: Record<string, string> = settings ? { [STORAGE_KEY_SETTINGS]: JSON.stringify(settings) } : {};
  return {
    _data: data,
    getItem: async (k: string) => data[k] ?? '',
    setItem: async (k: string, v: string) => {
      data[k] = v;
    },
  } as IStorage & { _data: Record<string, string> };
}

function installAdapter(): void {
  const sdkWallet = {
    vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }),
    listAssets: vi.fn().mockResolvedValue({ nia: [], uda: [], cfa: [], ifa: [] }),
    listUnspents: vi.fn().mockResolvedValue([]),
  } as unknown as IRgbWallet;
  const adapter: Partial<IRgbAdapter> = {
    createWallet: vi.fn().mockResolvedValue(sdkWallet),
    restoreFromVss: vi.fn().mockResolvedValue(sdkWallet),
  };
  (globalThis as any).rgbAdapter = adapter;
}

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('lazyInitWallet RGB account pinning', () => {
  beforeEach(async () => {
    await clearWalletCache();
    installAdapter();
    await setMasterSeed(MNEMONIC);
  });

  it('returns the same wallet instance for every accountNumber', async () => {
    const storage = makeMemoryStorage();
    const w0 = await lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage);
    const w1 = await lazyInitWallet(NETWORK_RGB_TESTNET, 1, storage, storage);
    const w7 = await lazyInitWallet(NETWORK_RGB_TESTNET, 7, storage, storage);
    expect(w1).toBe(w0);
    expect(w7).toBe(w0);
  });

  it('persists the backup ledger under the account-0 key only', async () => {
    const storage = makeMemoryStorage();
    await lazyInitWallet(NETWORK_RGB_TESTNET, 3, storage, storage);
    const keys = Object.keys(storage._data);
    // Whatever RGB state got persisted during init must be keyed to account 0;
    // nothing may be written under the caller's account 3.
    expect(keys.some((k) => k.includes('3'))).toBe(false);
  });

  // Token discovery asks "is the wallet open?" with the pocket on screen. An
  // answer for that pocket alone was "no" for every pocket but 0, forever, and
  // the stored asset list was shown instead of the wallet's.
  it('is open for every pocket once it is open for one', async () => {
    const storage = makeMemoryStorage();
    expect(lazyInitWalletReady(NETWORK_RGB_TESTNET, 0)).toBe(false);
    expect(lazyInitWalletReady(NETWORK_RGB_TESTNET, 2)).toBe(false);
    await lazyInitWallet(NETWORK_RGB_TESTNET, 2, storage, storage);
    expect(lazyInitWalletReady(NETWORK_RGB_TESTNET, 0)).toBe(true);
    expect(lazyInitWalletReady(NETWORK_RGB_TESTNET, 2)).toBe(true);
    expect(lazyInitWalletReady(NETWORK_RGB_TESTNET, 5)).toBe(true);
  });
});

// No screen offers mainnet while it is switched off, but a link into the app
// can name any network. This is the one place every wallet is made.
describe.skipIf(RGB_MAINNET_ENABLED)('RGB mainnet while it is switched off', () => {
  beforeEach(async () => {
    await clearWalletCache();
    installAdapter();
    await setMasterSeed(MNEMONIC);
  });

  it('opens no wallet, asks the engine for nothing and stores nothing', async () => {
    const storage = makeMemoryStorage();
    await expect(lazyInitWallet(NETWORK_RGB, 0, storage, storage)).rejects.toThrow('RGB on Bitcoin mainnet is not available yet.');
    const adapter = (globalThis as any).rgbAdapter;
    expect(adapter.restoreFromVss).not.toHaveBeenCalled();
    expect(adapter.createWallet).not.toHaveBeenCalled();
    expect(Object.keys(storage._data)).toEqual([STORAGE_KEY_SETTINGS]);
    expect(lazyInitWalletReady(NETWORK_RGB, 0)).toBe(false);
  });
});

// "Clear all data" empties the wallet cache while screens under it keep asking
// for balances. A wallet made again from the seed still in memory took the
// cleared storage and the RGB data back, and the seed imported next got it.
// Home asks for the wallet from several places at once (balance, history,
// assets, the backup notice). One of them opens it, the others wait. The
// waiting ones used to learn nothing of a failed open and waited 45 seconds
// for a wallet that was not coming: offline, the notice had no reason to show
// for most of a minute, then showed the lock timeout.
describe('callers that wait for an open that fails', () => {
  beforeEach(async () => {
    await clearWalletCache();
    await setMasterSeed(MNEMONIC);
  });

  function installFailingAdapter(): { fail: (error: Error) => void; opens: () => number } {
    let fail!: (error: Error) => void;
    const open = vi.fn(() => new Promise<IRgbWallet>((_resolve, reject) => (fail = reject)));
    (globalThis as any).rgbAdapter = { createWallet: open, restoreFromVss: open } as Partial<IRgbAdapter>;
    return { fail: (error) => fail(error), opens: () => open.mock.calls.length };
  }

  it('fail with the error of that open, and do not wait for the lock to time out', async () => {
    const storage = makeMemoryStorage();
    const adapter = installFailingAdapter();
    const outcome = (call: Promise<unknown>) =>
      call.then(
        () => 'opened',
        (error: unknown) => error
      );
    const first = outcome(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage));
    await vi.waitFor(() => expect(adapter.opens()).toBe(1));
    const waiting = outcome(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage));
    const alsoWaiting = outcome(lazyInitWallet(NETWORK_RGB_TESTNET, 4, storage, storage));

    const down = new Error('VSS server unreachable');
    adapter.fail(down);
    expect(await first).toBe(down);
    // Well inside the test's own time limit; the lock wait is 45 seconds.
    expect(await waiting).toBe(down);
    expect(await alsoWaiting).toBe(down);
    expect(adapter.opens()).toBe(1);
  });

  // The waiter looks every half second. Offline, an open fails faster than that, and the screen asks again at once.
  it('fail also when a second open has failed before they looked again', async () => {
    const storage = makeMemoryStorage();
    const adapter = installFailingAdapter();
    const outcome = (call: Promise<unknown>) =>
      call.then(
        () => 'opened',
        (error: unknown) => error
      );
    const first = outcome(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage));
    await vi.waitFor(() => expect(adapter.opens()).toBe(1));
    const waiting = outcome(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage));

    const down = new Error('VSS server unreachable');
    adapter.fail(down);
    expect(await first).toBe(down);
    const downAgain = new Error('VSS server unreachable, again');
    const failsAtOnce = vi.fn().mockRejectedValue(downAgain);
    (globalThis as any).rgbAdapter = { createWallet: failsAtOnce, restoreFromVss: failsAtOnce } as Partial<IRgbAdapter>;
    expect(await outcome(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage))).toBe(downAgain);

    // The error of the open it waited for or of the one after it, whichever it met; not the 45 seconds of the lock.
    const stillWaiting = new Promise((resolve) => setTimeout(() => resolve('still waiting'), 3000));
    expect([down, downAgain]).toContain(await Promise.race([waiting, stillWaiting]));
  });

  // The mobile adapter hands out one engine per seed: a second open under way would be a second wallet, with a queue and a ledger of its own.
  it('and give up waiting for a slow one leave it alone: the next caller does not open a second wallet', async () => {
    vi.useFakeTimers();
    try {
      const storage = makeMemoryStorage();
      const adapter = installFailingAdapter();
      const open = () => lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage).catch((error: unknown) => error);
      const first = open();
      await vi.advanceTimersByTimeAsync(0);
      const waiting = open();
      await vi.advanceTimersByTimeAsync(50_000);
      expect(rgbOpenErrorText(await waiting)).toMatch(/still opening/);
      const next = open();
      await vi.advanceTimersByTimeAsync(1000);
      expect(adapter.opens()).toBe(1);
      const down = new Error('VSS server unreachable');
      adapter.fail(down);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await first).toBe(down);
      expect(await next).toBe(down);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a call made after the failure opens the wallet anew', async () => {
    const storage = makeMemoryStorage();
    const adapter = installFailingAdapter();
    const first = lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage).catch((error: unknown) => error);
    await vi.waitFor(() => expect(adapter.opens()).toBe(1));
    adapter.fail(new Error('VSS server unreachable'));
    await first;

    installAdapter();
    await expect(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage)).resolves.toBeDefined();
  });

  it('a caller that waits for a second open is not failed by the error of the first', async () => {
    const storage = makeMemoryStorage();
    const adapter = installFailingAdapter();
    const first = lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage).catch((error: unknown) => error);
    await vi.waitFor(() => expect(adapter.opens()).toBe(1));
    adapter.fail(new Error('VSS server unreachable'));
    await first;

    // The second open is under way and succeeds; the caller behind it gets its wallet.
    let open!: (wallet: IRgbWallet) => void;
    const sdkWallet = {
      vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }),
      listAssets: vi.fn().mockResolvedValue({ nia: [], uda: [], cfa: [], ifa: [] }),
      listUnspents: vi.fn().mockResolvedValue([]),
    } as unknown as IRgbWallet;
    const slow = vi.fn(() => new Promise<IRgbWallet>((resolve) => (open = resolve)));
    (globalThis as any).rgbAdapter = { createWallet: slow, restoreFromVss: slow } as Partial<IRgbAdapter>;
    const second = lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage);
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    const behindSecond = lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage);
    open(sdkWallet);
    expect(await behindSecond).toBe(await second);
  });
});

describe('after the wallet cache is cleared', () => {
  beforeEach(async () => {
    await clearWalletCache();
    installAdapter();
    await setMasterSeed(MNEMONIC);
  });

  it('no wallet is made from the seed that was in memory', async () => {
    const storage = makeMemoryStorage();
    await clearWalletCache();
    expect(getMasterSeed()).toBe('');
    await expect(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage)).rejects.toThrow('Master seed is not available');
    const adapter = (globalThis as any).rgbAdapter;
    expect(adapter.restoreFromVss).not.toHaveBeenCalled();
    expect(Object.keys(storage._data)).toEqual([STORAGE_KEY_SETTINGS]);
  });

  it.each([
    ['its engine was opening', 'restoreFromVss', 'The RGB wallet was closed.'],
    ['it asked whose the cloud copy is', 'vssBackupInfo', 'The wallet was cleared while it was opening.'],
  ])('an RGB wallet that was still opening (%s) is closed: it is not kept and writes nothing', async (_when, call, message) => {
    const storage = makeMemoryStorage();
    const adapter = (globalThis as any).rgbAdapter;
    const engine = await adapter.restoreFromVss();
    const asked = call === 'restoreFromVss' ? adapter : engine;
    const answer = await asked[call]();
    let release: () => void = () => {};
    asked[call] = vi.fn(() => new Promise((resolve) => (release = () => resolve(answer))));
    const opening = lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage);
    const refused = expect(opening).rejects.toThrow(message);
    await vi.waitFor(() => expect(asked[call]).toHaveBeenCalled());
    await clearWalletCache();
    for (const key of Object.keys(storage._data)) delete storage._data[key];
    release();
    await refused;
    expect(lazyInitWalletReady(NETWORK_RGB_TESTNET, 0)).toBe(false);
    expect(storage._data).toEqual({});
  });
});

// Opening the test wallet creates it and uploads its backup to a server of
// UTEXO's. A link into the app can name `rgb_testnet` on screens that take a
// network (Receive, the lightning ones): with test networks hidden that made
// a wallet the user never asked for.
describe('the RGB test wallet and hidden test networks', () => {
  beforeEach(async () => {
    await clearWalletCache();
    installAdapter();
    await setMasterSeed(MNEMONIC);
  });

  it.each([
    ['never turned on', null],
    ['turned off', { showTestnets: 'OFF' }],
  ])('is not made while test networks are hidden (%s)', async (_name, settings) => {
    const storage = makeMemoryStorage(settings);
    await expect(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage)).rejects.toThrow('RGB Testnet is off');
    const adapter = (globalThis as any).rgbAdapter;
    expect(adapter.restoreFromVss).not.toHaveBeenCalled();
    expect(adapter.createWallet).not.toHaveBeenCalled();
    expect(lazyInitWalletReady(NETWORK_RGB_TESTNET, 0)).toBe(false);
  });

  // The refusal has the word "networks" in it, which the wording of an open
  // error took for a connection problem: the notice blamed the backup server.
  it('and the notice of a closed wallet says that, not that the backup server cannot be reached', async () => {
    const storage = makeMemoryStorage(null);
    const refusal = await lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage).catch((e: unknown) => e);
    expect(rgbOpenErrorText(refusal)).toBe('RGB Testnet is off. Turn on test networks to use it.');
  });

  it('is not made when the settings cannot be read', async () => {
    const storage = makeMemoryStorage(null);
    storage._data[STORAGE_KEY_SETTINGS] = '{not json';
    await expect(lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage)).rejects.toThrow('RGB Testnet is off');
  });

  it('one that is open stays in use when test networks are hidden afterwards', async () => {
    const storage = makeMemoryStorage();
    const wallet = await lazyInitWallet(NETWORK_RGB_TESTNET, 0, storage, storage);
    storage._data[STORAGE_KEY_SETTINGS] = JSON.stringify({ showTestnets: 'OFF' });
    expect(await lazyInitWallet(NETWORK_RGB_TESTNET, 5, storage, storage)).toBe(wallet);
  });
});
