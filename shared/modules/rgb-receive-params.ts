import BigNumber from 'bignumber.js';

export type RgbReceiveParams = { assetId?: string; amount?: number };

/**
 * Turns what the user typed on the Receive screen into parameters for a
 * payment request. Both fields are optional: with neither, the request
 * accepts any asset and the sender picks the amount.
 *
 * The amount is typed in the asset's normal units ("12.5"), while the engine
 * wants whole base units, so an amount needs an asset to take the precision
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
 * The form of the Receive screen, read against the wallet's own list of assets.
 *
 * The screen's list comes after a sync with the network, and the request above the form can be on screen before that
 * (an open one is handed out again at once). An amount typed in between waits for the wallet's list here, and is not
 * refused because the screen has none yet. Without an amount no list is needed, and none is waited for: such a request
 * can be made while the network is away.
 *
 * `shown` is what the form has to show after an amount was read: the list it was read against (the screen's own load
 * may have failed, or be older), and the chosen asset only if that list still holds it. Absent when no list was
 * loaded here: the wallet's list may then be empty for want of a sync, and the screen keeps the one it has.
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
