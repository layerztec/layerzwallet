import BigNumber from 'bignumber.js';

import { CachedTokenInfo } from '../types/token-info';

// The logic behind the RGB screens of the apps, free of any UI: reading a request to pay, building one to be paid,
// spotting an incoming transfer, and the text of an output on the UTXO screen.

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
 * An RGB payment request, as opposed to a bitcoin address. The one test for it: a screen that took a request for an
 * address would offer to send bitcoin to it. As forgiving as `RgbWallet.isAddressValid` about case and spaces around.
 */
export const isRgbRequest = (text: string): boolean => /^\s*(rgb|utxob):/i.test(text);

/**
 * A request in the one spelling the engine reads: no spaces around, the scheme in lower case (`isRgbRequest` also
 * takes "RGB:", as a QR scanner or a keyboard writes it). The rest of a request is case-sensitive and stays as it is.
 */
export const canonicalRgbRequest = (text: string): string => text.trim().replace(/^(rgb|utxob):/i, (scheme) => scheme.toLowerCase());

const nameOf = (token: CachedTokenInfo): string => token.symbol || token.name;
const canSend = (token: CachedTokenInfo): boolean => new BigNumber(token.balance ?? '0').gt(0);

/**
 * Which asset a request is paid with and how much of it, or why it cannot be paid. `tokens` is everything the wallet
 * knows, `chosenAssetId` the asset the user already settled on: the one the screen was opened for, or one tapped in a
 * list. Only a balance above zero counts as something to send: a wallet knows USDT long before it holds any.
 */
export function planRgbSend(terms: RgbRequestTerms, tokens: CachedTokenInfo[], chosenAssetId?: string, nowMs: number = Date.now()): RgbSendPlan {
  const refused = (reason: string): RgbSendPlan => ({ kind: 'refused', reason });
  const known = (assetId: string) => tokens.find((t) => t.id === assetId);

  if (terms.expirationTimestamp && terms.expirationTimestamp * 1000 <= nowMs) return refused('This payment request has expired. Ask the receiver for a new one.');

  // A request for one asset is never paid with another, and never switches the asset the user chose without a word.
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

/** sat/vB for a send, by how soon it should confirm. */
export type RgbFeeRates = { fast: number; medium: number; slow: number };

/**
 * The estimated rates as the choices of a fee picker, cheapest first. Rates that coincide (the test network: all 1)
 * are one choice, named after the middle one before the others.
 */
export function rgbFeeChoices(rates: RgbFeeRates): { speed: keyof RgbFeeRates; rate: number }[] {
  const taken = new Set<number>();
  return (['medium', 'slow', 'fast'] as const)
    .filter((speed) => !taken.has(rates[speed]) && taken.add(rates[speed]))
    .map((speed) => ({ speed, rate: rates[speed] }))
    .sort((a, b) => a.rate - b.rate);
}

export type RgbReceiveParams = { assetId?: string; amount?: number };

/**
 * Turns what the user typed on the Receive screen into parameters for a payment request. Both fields are optional:
 * with neither, the request accepts any asset and the sender picks the amount. The amount is typed in the asset's
 * normal units ("12.5"), while the engine wants whole base units, so an amount needs an asset to take the precision
 * from. A wallet that holds exactly one asset uses that one.
 */
export function buildRgbReceiveParams(input: { amount: string; assetId: string | null; assets: { id: string; decimals: number }[] }): { params: RgbReceiveParams } | { error: string } {
  const params: RgbReceiveParams = {};
  if (input.assetId) params.assetId = input.assetId;

  const typed = input.amount.trim().replace(',', '.');
  if (!typed) return { params };

  const asset = input.assetId ? input.assets.find((a) => a.id === input.assetId) : input.assets.length === 1 ? input.assets[0] : undefined;
  if (!asset) return { error: 'Choose the asset first to set an amount.' };

  const base = new BigNumber(typed).shiftedBy(asset.decimals);
  if (!base.isFinite() || base.lte(0)) return { error: 'Enter an amount above zero, or leave it empty.' };
  if (!base.isInteger()) return { error: asset.decimals ? `This asset has at most ${asset.decimals} decimal places.` : 'This asset has no decimal places.' };
  if (base.gt(Number.MAX_SAFE_INTEGER)) return { error: 'This amount is too large.' };

  return { params: { assetId: asset.id, amount: base.toNumber() } };
}

/**
 * The form of the Receive screen, read against the wallet's own list of assets. The screen's list comes after a sync
 * with the network, and the request above the form can be on screen before that: an amount typed in between waits for
 * the wallet's list here. Without an amount no list is waited for: such a request can be made while the network is away.
 *
 * `shown` is what the form has to show after an amount was read: the list it was read against, and the chosen asset
 * only if that list still holds it. Absent when no list was loaded here: the screen keeps the one it has.
 */
export async function rgbReceiveParamsFromForm<A extends { id: string; decimals: number }>(
  wallet: { ensureTokenBalancesLoaded(): Promise<void>; getTokenBalances(): A[] },
  form: { amount: string; assetId: string | null }
): Promise<({ params: RgbReceiveParams } | { error: string }) & { shown?: { assets: A[]; assetId: string | null } }> {
  if (!form.amount.trim()) return buildRgbReceiveParams({ ...form, assets: wallet.getTokenBalances() });
  await wallet.ensureTokenBalancesLoaded();
  const assets = wallet.getTokenBalances();
  const assetId = form.assetId && assets.some((a) => a.id === form.assetId) ? form.assetId : null;
  return { ...buildRgbReceiveParams({ ...form, assets }), shown: { assets, assetId } };
}

/** An incoming RGB transfer as the Receive screen shows it. */
export interface RgbIncoming {
  id: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Base units that arrived. */
  delta: string;
  /** False while the transfer waits for its confirmation and cannot be spent. */
  confirmed: boolean;
}

export type RgbBalanceSnapshot = Map<string, { spendable: bigint; total: bigint }>;

const units = (value: string | undefined): bigint => BigInt(value && /^\d+$/.test(value) ? value : '0');

export function snapshotRgbBalances(tokens: CachedTokenInfo[]): RgbBalanceSnapshot {
  const snapshot: RgbBalanceSnapshot = new Map();
  for (const t of tokens) {
    const spendable = units(t.balance);
    snapshot.set(t.id, { spendable, total: spendable + units(t.pendingBalance) });
  }
  return snapshot;
}

/**
 * Compares the asset list with the one taken when the screen opened. An accepted transfer first shows up as pending
 * (not spendable), and moves to the spendable balance after its confirmation. Pass the transfer already on screen as
 * `watching` to learn when it gets there.
 */
export function detectRgbIncoming(initial: RgbBalanceSnapshot, tokens: CachedTokenInfo[], watching?: RgbIncoming): RgbIncoming | undefined {
  const now = snapshotRgbBalances(tokens);
  if (watching) {
    const before = initial.get(watching.id)?.spendable ?? 0n;
    const confirmed = (now.get(watching.id)?.spendable ?? 0n) - before >= BigInt(watching.delta);
    return confirmed === watching.confirmed ? watching : { ...watching, confirmed };
  }
  for (const t of tokens) {
    const before = initial.get(t.id) ?? { spendable: 0n, total: 0n };
    const cur = now.get(t.id)!;
    const delta = cur.total - before.total;
    if (delta > 0n) {
      return { id: t.id, symbol: t.symbol, name: t.name, decimals: t.decimals, delta: delta.toString(), confirmed: cur.spendable - before.spendable >= delta };
    }
  }
  return undefined;
}

/**
 * What the UTXO screen writes under an output that holds an asset: the
 * engine's assignment as it is, and whether it is settled. The mobile engine
 * hands amounts over as bigint, whatever its types say, and JSON.stringify
 * throws on one: that closed the screen as soon as the wallet held an asset.
 */
export function rgbAllocationText(allocation: { assignment?: unknown; settled?: boolean }): string {
  const assignment = JSON.stringify(allocation.assignment, (_key, value) => (typeof value === 'bigint' ? value.toString() : value));
  return `${assignment ?? '(no assignment)'} · ${allocation.settled ? 'settled' : 'pending'}`;
}
