import { NETWORK_RGB, NETWORK_RGB_TESTNET, Networks, RGB_MAINNET_ENABLED } from '../types/networks';

export type RgbUsdtNetwork = typeof NETWORK_RGB | typeof NETWORK_RGB_TESTNET;

export interface RgbUsdtAsset {
  network: RgbUsdtNetwork;
  assetId: string;
  decimals: number;
}

/**
 * USDT issued on Bitcoin as an RGB asset, per network. This is the allowlist:
 * anyone can issue an asset with the ticker "USDT", so only the ids written
 * here are shown as USDT. A network without an entry has no USDT yet.
 *
 * Mainnet: UTEXO has not published the asset id. Add it here together with
 * turning `RGB_MAINNET_ENABLED` on.
 */
export const RGB_USDT_ASSETS: Partial<Record<RgbUsdtNetwork, { assetId: string; decimals: number }>> = {};

export function getRgbUsdtAsset(network: Networks, assets: typeof RGB_USDT_ASSETS = RGB_USDT_ASSETS): RgbUsdtAsset | undefined {
  if (network !== NETWORK_RGB && network !== NETWORK_RGB_TESTNET) return undefined;
  if (network === NETWORK_RGB && !RGB_MAINNET_ENABLED) return undefined;
  const entry = assets[network];
  return entry ? { network, ...entry } : undefined;
}

/**
 * The RGB USDT that the USDT layer shows. Mainnet once it is enabled. Until
 * then the testnet asset, for people who turned test networks on: it lets the
 * whole path be tried, and the row says Testnet.
 */
export function getRgbUsdtForUsdtLayer(showTestnets: boolean, assets: typeof RGB_USDT_ASSETS = RGB_USDT_ASSETS): RgbUsdtAsset | undefined {
  return getRgbUsdtAsset(NETWORK_RGB, assets) ?? (showTestnets ? getRgbUsdtAsset(NETWORK_RGB_TESTNET, assets) : undefined);
}

export function isRgbUsdt(network: Networks, assetId: string | undefined, assets: typeof RGB_USDT_ASSETS = RGB_USDT_ASSETS): boolean {
  return !!assetId && getRgbUsdtAsset(network, assets)?.assetId === assetId;
}
