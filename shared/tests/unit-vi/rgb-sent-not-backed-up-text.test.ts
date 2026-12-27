import { describe, expect, it } from 'vitest';

import { RGB_SENT_BUT_PAUSED_MESSAGE, RGB_USED_ELSEWHERE_MESSAGE } from '../../class/wallets/rgb-wallet';
import { RGB_SEND_STATE_TEXT, rgbSentNotBackedUpText } from '../../hooks/useRgbSendState';

// The screen said "Your transfer WAS sent" for every send whose backup failed.
// An asset transfer is handed to the receiver first and reaches the network
// only when the receiver's wallet takes it; it can fail before that.
describe('what a send whose backup failed is called', () => {
  it('an asset transfer that still waits for the receiver is not called sent', () => {
    const { title, text } = rgbSentNotBackedUpText({ paused: false }, 'waiting_receiver');

    expect(`${title} ${text}`).not.toMatch(/\bsent\b/i);
    expect(title).toBe('Waiting for the receiver. Backup pending');
    expect(text).toContain(RGB_SEND_STATE_TEXT.waiting_receiver.text);
    expect(text).toContain('The backup of the wallet did not go through.');
  });

  it('an asset transfer that failed is called failed, with nothing sent', () => {
    const { title, text } = rgbSentNotBackedUpText({ paused: false }, 'failed');

    expect(title).toBe('Transfer failed. Backup pending');
    expect(text).toContain('Nothing was sent');
    expect(text).not.toContain('The payment was sent');
    expect(text).toContain('The backup of the wallet did not go through.');
  });

  it.each(['broadcast', 'confirmed'] as const)('an asset transfer that is on the network (%s) is called sent', (state) => {
    expect(rgbSentNotBackedUpText({ paused: false }, state)).toEqual({ title: 'Sent. Backup pending', text: 'The payment was sent. The backup of the wallet did not go through.' });
  });

  it('a bitcoin payment is on the network at once: sent', () => {
    expect(rgbSentNotBackedUpText({ paused: false })).toEqual({ title: 'Sent. Backup pending', text: 'The payment was sent. The backup of the wallet did not go through.' });
  });

  it('a payment whose upload was refused says that the wallet is paused', () => {
    expect(rgbSentNotBackedUpText({ paused: true })).toEqual({ title: 'Sent. RGB is paused here', text: RGB_SENT_BUT_PAUSED_MESSAGE });
    expect(rgbSentNotBackedUpText({ paused: true }, 'broadcast')).toEqual({ title: 'Sent. RGB is paused here', text: RGB_SENT_BUT_PAUSED_MESSAGE });
  });

  // "Retry backup" on a transfer that waits for the receiver can find the
  // wallet stopped. The screen then said "Sent. The payment was sent", and a
  // stopped wallet never puts that transfer on the network.
  it('a paused wallet does not call a transfer sent that still waits for the receiver', () => {
    const { title, text } = rgbSentNotBackedUpText({ paused: true }, 'waiting_receiver');

    expect(title).toBe('Transfer not finished. RGB is paused here');
    expect(text).not.toContain('The payment was sent');
    expect(text).toContain('is not on the network');
    expect(text).toContain(RGB_USED_ELSEWHERE_MESSAGE);
  });

  // The upload that had no answer may have reached the server: the install
  // that restored it has the transfer and can finish it. "Not sent" invited
  // a second payment from there.
  it('and does not call it "not sent" either: the cloud copy may hold it', () => {
    const { title, text } = rgbSentNotBackedUpText({ paused: true }, 'waiting_receiver');

    expect(`${title} ${text}`).not.toMatch(/not sent/i);
    expect(text).toContain('look at the balance of the asset before you pay again');
  });

  it('nor one that failed', () => {
    const { title, text } = rgbSentNotBackedUpText({ paused: true }, 'failed');

    expect(title).toBe('Transfer failed. RGB is paused here');
    expect(text).toContain('Nothing was sent');
    expect(text).not.toContain('The payment was sent');
    expect(text).toContain(RGB_USED_ELSEWHERE_MESSAGE);
  });
});
