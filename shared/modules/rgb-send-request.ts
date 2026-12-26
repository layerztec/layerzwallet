import BigNumber from 'bignumber.js';

import { CachedTokenInfo } from '../types/token-info';

/** What a decoded RGB payment request asks for. It may leave the asset, the amount or both to the sender. */
export type RgbRequestTerms = {
  assetId?: string;
  /** Base units. Absent when the sender decides. */
  amount?: number;
  /** Unix seconds. Absent, null or 0 when the request never expires. */
  expirationTimestamp?: number | null;
};

export type RgbSendPlan =
  /** `amountBase` is the request's own amount; absent, the sender types one. */
  | { kind: 'send'; token: CachedTokenInfo; amountBase: bigint | undefined }
  /** The request names no asset and the wallet can send several: the user picks one of `tokens`. */
  | { kind: 'pick'; tokens: CachedTokenInfo[]; amountBase: bigint | undefined }
  | { kind: 'refused'; reason: string };

/** Shown when an asset was chosen and the recipient is a bitcoin address. */
export const RGB_ASSET_NEEDS_REQUEST = 'To send an asset, paste the RGB payment request of the receiver (it starts with "rgb:"). A bitcoin address can only receive bitcoin.';

/**
 * An RGB payment request, as opposed to a bitcoin address. The one test for
 * it: a screen that took a request for an address would offer to send
 * bitcoin to it. As forgiving as `RgbWallet.isAddressValid` about case and
 * spaces around, so the two never disagree.
 */
export const isRgbRequest = (text: string): boolean => /^\s*(rgb|utxob):/i.test(text);

/**
 * A request in the one spelling the engine reads: no spaces around, the
 * scheme in lower case. `isRgbRequest` takes "RGB:" for a request (a QR
 * scanner or a keyboard writes it so), so the wallet has to be able to pay
 * it. The rest of a request is case-sensitive and stays as it is.
 */
export const canonicalRgbRequest = (text: string): string => text.trim().replace(/^(rgb|utxob):/i, (scheme) => scheme.toLowerCase());

const nameOf = (token: CachedTokenInfo): string => token.symbol || token.name;
const canSend = (token: CachedTokenInfo): boolean => new BigNumber(token.balance ?? '0').gt(0);

/**
 * Which asset a request is paid with and how much of it, or why it cannot be
 * paid. `tokens` is everything the wallet knows, `chosenAssetId` the asset
 * the user already settled on: the one the screen was opened for, or one
 * tapped in a list.
 *
 * Only a balance above zero counts as something to send: a wallet knows USDT
 * from its first day, long before it holds any.
 */
export function planRgbSend(terms: RgbRequestTerms, tokens: CachedTokenInfo[], chosenAssetId?: string, nowMs: number = Date.now()): RgbSendPlan {
  const refused = (reason: string): RgbSendPlan => ({ kind: 'refused', reason });
  const known = (assetId: string) => tokens.find((t) => t.id === assetId);

  if (terms.expirationTimestamp && terms.expirationTimestamp * 1000 <= nowMs) return refused('This payment request has expired. Ask the receiver for a new one.');

  // A request for one asset is never paid with another, and never switches
  // the asset the user chose without a word.
  if (terms.assetId && chosenAssetId && terms.assetId !== chosenAssetId) return refused('This request asks for a different asset.');

  const amountBase = terms.amount ? BigInt(terms.amount) : undefined;
  const wantedId = terms.assetId ?? chosenAssetId;

  let token: CachedTokenInfo | undefined;
  if (wantedId) {
    token = known(wantedId);
    if (!token) return refused(terms.assetId ? 'This request asks for an asset this wallet does not hold.' : 'This wallet holds none of this asset to send.');
    if (!canSend(token)) return refused(`This wallet holds no ${nameOf(token)} to send.`);
  } else {
    const sendable = tokens.filter(canSend);
    if (!sendable.length) return refused('This wallet holds no assets to send.');
    if (sendable.length > 1) return { kind: 'pick', tokens: sendable, amountBase };
    token = sendable[0];
  }

  if (amountBase !== undefined && new BigNumber(token.balance ?? '0').lt(amountBase.toString())) return refused(`Not enough ${nameOf(token)}`);
  return { kind: 'send', token, amountBase };
}
