import { setMasterSeed } from '@shared/modules/wallet-utils';

import { DesktopMessageType } from '../../shared/desktop-messages';
import { teardownMcpTransport } from '../features/mcp/tunnel-desktop';
import { BackgroundCaller } from './background-caller';
import { Messenger } from './messenger';
import { wipeAllRgbData } from './rgb-adapter';

/** Wipes persisted storage, the RGB wallet data and the in-memory wallet cache. The caller reloads the page if RGB was open in it (see `wipeAllRgbData`). */
export async function resetAppState(): Promise<void> {
  await teardownMcpTransport();
  await BackgroundCaller.clear();
  setMasterSeed('');

  try {
    await (globalThis.breezAdapter as { disconnect?: () => Promise<void> } | undefined)?.disconnect?.();
  } catch {
    // ignore
  }

  await Messenger.send(DesktopMessageType.STORAGE_CLEAR, []);
  // The wallet is gone by now: a failure to remove RGB data must not keep the app on it.
  await wipeAllRgbData().catch((e) => console.error('RGB data could not be removed', e));
}
