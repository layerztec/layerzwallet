import { useEffect, useState } from 'react';

import { RGB_SENT_BUT_PAUSED_MESSAGE, RGB_USED_ELSEWHERE_MESSAGE, RgbSendState, RgbWallet } from '../class/wallets/rgb-wallet';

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

const BACKUP_DID_NOT_GO_THROUGH = 'The backup of the wallet did not go through.';

/**
 * What to say after a send whose backup did not go through. `assetState` is
 * the state of an asset transfer; a bitcoin payment has none and is on the
 * network at once. An asset transfer is on the network only when the receiver
 * has taken it, and it can still fail: it is called sent only when it is.
 * The screen adds what to do about the backup.
 */
export function rgbSentNotBackedUpText(sent: { paused: boolean }, assetState?: Exclude<RgbSendState, 'unknown'>): { title: string; text: string } {
  if (sent.paused) {
    // A paused wallet answers nobody: a transfer the receiver has not taken
    // yet does not go to the network from here. The cloud copy may hold it
    // all the same (an upload whose answer was lost), and the install that
    // took that copy can finish it: it is not called "not sent" either.
    if (assetState === 'waiting_receiver') {
      return {
        // Not "waiting for the receiver": a paused wallet does not learn that the receiver has answered.
        title: 'Transfer not finished. RGB is paused here',
        text: `The transfer is not on the network, and this wallet does not put it there while it is paused. The cloud backup may hold it: after the restore, look at the history before you pay again. ${RGB_USED_ELSEWHERE_MESSAGE}`,
      };
    }
    if (assetState === 'failed') return { title: 'Transfer failed. RGB is paused here', text: `${RGB_SEND_STATE_TEXT.failed.text} ${RGB_USED_ELSEWHERE_MESSAGE}` };
    return { title: 'Sent. RGB is paused here', text: RGB_SENT_BUT_PAUSED_MESSAGE };
  }
  if (!assetState || assetState === 'broadcast' || assetState === 'confirmed') return { title: 'Sent. Backup pending', text: `The payment was sent. ${BACKUP_DID_NOT_GO_THROUGH}` };
  const state = RGB_SEND_STATE_TEXT[assetState];
  return { title: `${state.title}. Backup pending`, text: `${state.text} ${BACKUP_DID_NOT_GO_THROUGH}` };
}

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
