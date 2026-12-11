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
