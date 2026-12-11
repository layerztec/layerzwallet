import { useEffect, useState } from 'react';

import { RgbSendState, RgbWallet } from '../class/wallets/rgb-wallet';

const POLL_MS = 3_000;

/** What the screen says for each state of a sent asset transfer. */
export const RGB_SEND_STATE_TEXT: Record<Exclude<RgbSendState, 'unknown'>, { title: string; text: string }> = {
  waiting_receiver: {
    title: 'Waiting for the receiver',
    text: "The transfer is signed and handed over. It goes to the network when the receiver's wallet accepts it, which needs that wallet to be open. Your assets stay reserved until then.",
  },
  broadcast: { title: 'Sent', text: 'The transaction is on the network and waits for its first confirmation.' },
  confirmed: { title: 'Sent', text: 'The transfer is confirmed.' },
  failed: { title: 'Transfer failed', text: 'The transfer did not go through. Nothing was sent and the assets are back in your wallet.' },
};

/**
 * Follows an asset transfer after `transferToken` returned: the engine has
 * handed it to the receiver but broadcasts only once the receiver answers.
 * Without `assetId` (a plain bitcoin send, broadcast at once) or `txid` it
 * reports `broadcast` and does nothing.
 */
export function useRgbSendState(getWallet: () => Promise<unknown> | unknown, assetId: string | undefined, txid: string | undefined): Exclude<RgbSendState, 'unknown'> {
  const watching = !!assetId && !!txid;
  const [state, setState] = useState<Exclude<RgbSendState, 'unknown'>>('waiting_receiver');

  useEffect(() => {
    if (!assetId || !txid) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let next: RgbSendState = 'unknown';
      try {
        const wallet = await getWallet();
        if (wallet instanceof RgbWallet) next = await wallet.getSendState(assetId, txid);
      } catch {
        // The engine is busy or offline: keep what is on screen and ask again.
      }
      if (cancelled) return;
      if (next !== 'unknown') setState(next);
      // Nothing changes after these two.
      if (next !== 'confirmed' && next !== 'failed') timer = setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // `getWallet` is a fresh closure on every render; the transfer is the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetId, txid]);

  return watching ? state : 'broadcast';
}
