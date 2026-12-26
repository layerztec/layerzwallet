import { useCallback, useEffect, useRef, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';

import { RgbBackupLostError, rgbOpenErrorText, RgbWallet, type RgbBackupPersistedState } from '../class/wallets/rgb-wallet';
import { IBackgroundCaller } from '../types/IBackgroundCaller';
import { NETWORK_RGB, NETWORK_RGB_TESTNET, Networks } from '../types/networks';

export type RgbBackupStatus = 'synced' | 'pending' | 'failed';

export interface UseRgbBackupStatusResult {
  status: RgbBackupStatus;
  pendingCount: number;
  lastBackupAt: number | null;
  lastError: RgbBackupPersistedState['lastBackupError'];
  /** Re-attempts a backup outside of any specific mutation. Returns true on
   *  success. Triggers SWR revalidation either way. */
  retry: () => Promise<boolean>;
  /**
   * For `lastError.kind === 'conflict'` (the wallet was changed on another
   * device): replaces the RGB state here with the cloud copy. Rejects when
   * that fails; the state here is then as it was.
   */
  restoreFromCloud: () => Promise<void>;
  /**
   * The wallet did not open, and this is why. Nothing else here is known
   * then: the rest reads as `synced`.
   */
  openError: string | null;
  /** Tries to open the wallet again; `openError` says how it went. */
  reopen: () => Promise<void>;
}

interface FetcherArg {
  cacheKey: string;
  network: Networks;
  accountNumber: number;
  backgroundCaller: IBackgroundCaller;
}

const SYNCED: UseRgbBackupStatusResult = {
  status: 'synced',
  pendingCount: 0,
  lastBackupAt: null,
  lastError: null,
  retry: async () => true,
  restoreFromCloud: async () => {},
  openError: null,
  reopen: async () => {},
};

/**
 * A read of the wallet that failed in this launch. Both apps keep the SWR
 * cache between launches, errors too, and a kept error comes back as a plain
 * `Error`: it says how the last launch ended, not that the wallet is closed
 * now. Only this one closes the wallet on screen.
 */
export class RgbStatusReadError extends Error {
  constructor(readonly reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'RgbStatusReadError';
  }
}

/**
 * What the banner is told, from what the last read of the wallet left: its
 * backup ledger, or the error it ended with. An error of this launch comes
 * first. SWR keeps the data of an earlier read next to the error of the last
 * one, and both apps keep that data between launches: read the other way
 * round, a wallet that opened once and does not open now looks as it did
 * then, with no notice. An error kept from an earlier launch is not read at
 * all: the wallet is opening, and its last ledger is the better guess.
 */
export function rgbBackupReading(
  data: RgbBackupPersistedState | null | undefined,
  error: unknown
): Pick<UseRgbBackupStatusResult, 'status' | 'pendingCount' | 'lastBackupAt' | 'lastError' | 'openError'> {
  const nothing = { status: SYNCED.status, pendingCount: 0, lastBackupAt: null, lastError: null };
  if (error instanceof RgbStatusReadError) return { ...nothing, openError: rgbOpenErrorText(error.reason) };
  if (!data) return { ...nothing, openError: null };
  const status: RgbBackupStatus = data.lastBackupError ? 'failed' : data.pendingMutations > 0 ? 'pending' : 'synced';
  return { status, pendingCount: data.pendingMutations, lastBackupAt: data.lastBackupAt, lastError: data.lastBackupError, openError: null };
}

/**
 * How soon the ledger is read again. An upload under way ends within seconds,
 * and the banner says so: it is not left on screen for half a minute after
 * the upload is done. A failed one waits for the user, at the slow pace.
 */
export function rgbBackupPollMs(data: RgbBackupPersistedState | null | undefined): number {
  return data && data.pendingMutations > 0 && !data.lastBackupError ? 2_000 : 30_000;
}

/** How soon a wallet that did not open is asked for again. */
export const RGB_CLOSED_RETRY_MS = 10_000;
/** The same for a wallet whose backup is gone from the server: no try brings it back, and each one asks the server. */
export const RGB_LOST_RETRY_MS = 60_000;

/** The retry that waits, per SWR key. */
const closedRetries = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * The retry of a read that found the wallet closed, for SWR: at a steady pace, one waiting per wallet.
 *
 * SWR does not poll a read that ended in an error, and its own retries double up to minutes apart. After an outage of
 * a few minutes the retry of another read opened the wallet, and this one kept "The RGB wallet is not open" over the
 * balance for three more minutes, with the assets and the history waiting for it to go.
 *
 * SWR asks for a retry after every read that failed, and a press of "Tap to try again", the app coming back to the
 * front and a screen that refreshed the banner are each such a read. SWR's own retries thin out; a steady one for each
 * of them would run side by side for as long as the wallet stays closed, every try an attempt to open it. So a read
 * that failed later takes the place of the one waiting.
 */
export function retryClosedRgbWallet<O>(error: unknown, key: string, _config: unknown, revalidate: (opts: O) => unknown, opts: O): void {
  const lost = error instanceof RgbStatusReadError && error.reason instanceof RgbBackupLostError;
  clearTimeout(closedRetries.get(key));
  closedRetries.set(key, setTimeout(revalidate, lost ? RGB_LOST_RETRY_MS : RGB_CLOSED_RETRY_MS, opts));
}

/** One read of the wallet's backup ledger, for SWR. */
export async function readRgbBackupStatus(arg: FetcherArg): Promise<RgbBackupPersistedState | null> {
  const { network, accountNumber, backgroundCaller } = arg;
  if (network !== NETWORK_RGB && network !== NETWORK_RGB_TESTNET) return null;
  // Throws when the wallet cannot open: that is `openError` below.
  let wallet: unknown;
  try {
    wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
  } catch (e) {
    throw new RgbStatusReadError(e);
  }
  if (!(wallet instanceof RgbWallet)) return null;
  return wallet.getBackupStatus();
}

const CACHE_KEY = 'rgbBackupStatus';

/**
 * For a screen that has just changed the wallet: the banners read the ledger
 * again now, not at their next poll. A request to receive is shown also when
 * its backup did not go through, and the notice has to come with it.
 */
export function useRefreshRgbBackupStatus(): () => void {
  const { mutate } = useSWRConfig();
  return useCallback(() => void mutate((key) => (key as Partial<FetcherArg> | null | undefined)?.cacheKey === CACHE_KEY), [mutate]);
}

/**
 * Three-state view of the per-wallet RGB backup ledger, surfaced to the UI by
 * the warning banner on RGB home / send / receive flows.
 *
 * - `synced`: no pending mutations, no recorded error
 * - `pending`: at least one mutation hasn't been pushed to VSS yet
 *              (transient: usually clears within seconds of a transfer/issue)
 * - `failed`: the last backup attempt threw — until the user retries (or a
 *              new mutation succeeds), VSS is stale relative to local state
 *
 * See .agents/rgb.md ("Cloud backup and the stop") for why this exists.
 */
export function useRgbBackupStatus(network: Networks, accountNumber: number, backgroundCaller: IBackgroundCaller): UseRgbBackupStatusResult {
  const isRgb = network === NETWORK_RGB || network === NETWORK_RGB_TESTNET;

  const arg: FetcherArg = { cacheKey: CACHE_KEY, network, accountNumber, backgroundCaller };
  // The apps install their own cache (SWRConfig provider); the `mutate`
  // exported by swr works on the default one and would reach nothing here.
  const { mutate: mutateEverything } = useSWRConfig();
  // The pace follows what was read last. Kept in state, not given to SWR as a
  // function: SWR asks such a function only when it plans its next read, so a
  // ledger that turned "pending" between two slow reads stayed on screen
  // until the slow one came.
  const [pollMs, setPollMs] = useState(() => rgbBackupPollMs(undefined));
  const { data, error, mutate } = useSWR(isRgb ? arg : null, readRgbBackupStatus, {
    refreshInterval: pollMs,
    // Both apps skip a read made within 5 s of the one before: the fast pace
    // would be every third tick. The read is of memory and costs nothing.
    dedupingInterval: 1_000,
    refreshWhenHidden: false,
    revalidateOnFocus: true,
    onErrorRetry: retryClosedRgbWallet,
  });
  useEffect(() => setPollMs(rgbBackupPollMs(data)), [data]);

  const reading = rgbBackupReading(data, error);
  // A wallet that could not open has opened by this hook's own retry, or is found open by it (another read's retry
  // opened it), not through `reopen` below. Balances, assets and history failed with it and wait on their own retry
  // timers, which are minutes apart after a long outage: until then the home showed a zero balance with nothing said.
  // Ask them again now.
  const isClosed = isRgb && reading.openError !== null;
  const wasClosed = useRef(false);
  useEffect(() => {
    // Not when the user left a closed RGB wallet for another network: nothing opened then.
    if (wasClosed.current && isRgb && !isClosed) void mutateEverything(() => true);
    wasClosed.current = isClosed;
  }, [isClosed, isRgb, mutateEverything]);

  if (!isRgb) return SYNCED;
  if (reading.openError !== null) {
    return {
      ...SYNCED,
      ...reading,
      reopen: async () => {
        // Balances, assets and history failed with the wallet: they are asked
        // again as well, not left to their own retry timers.
        await mutate().catch(() => {});
        await mutateEverything(() => true);
      },
    };
  }
  if (!data) return SYNCED;

  return {
    ...reading,
    reopen: async () => {},
    retry: async () => {
      const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
      if (!(wallet instanceof RgbWallet)) return false;
      const ok = await wallet.retryBackup();
      await mutate();
      return ok;
    },
    restoreFromCloud: async () => {
      const wallet = await backgroundCaller.lazyInitWallet(network, accountNumber);
      if (!(wallet instanceof RgbWallet)) return;
      // A banner that is out of date: the wallet has been restored already,
      // and a second restore would drop what it did since.
      if (!wallet.isUsedElsewhere()) return void (await mutate());
      try {
        await wallet.restoreFromCloud();
      } finally {
        // The banner first, then balances, assets and history: all of them
        // come from the replaced state.
        await mutate();
        await mutateEverything(() => true);
      }
    },
  };
}
