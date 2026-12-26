import { NETWORK_RGB, NETWORK_RGB_TESTNET, Networks, RGB_MAINNET_ENABLED } from '../types/networks';

export type RgbUsdtNetwork = typeof NETWORK_RGB | typeof NETWORK_RGB_TESTNET;

export interface RgbUsdtEntry {
  assetId: string;
  decimals: number;
  /** The asset's contract file, base64. Importing it makes the asset known to a wallet that never received it. */
  contract?: string;
}

export interface RgbUsdtAsset extends RgbUsdtEntry {
  network: RgbUsdtNetwork;
}

/** What the wallet calls it. The asset's own ticker and name are "USDTBitcoin". */
export const RGB_USDT_SYMBOL = 'USDT';
export const RGB_USDT_NAME = 'Tether USD';

/**
 * USDT issued on Bitcoin as an RGB asset (schema BFA), per network. This is
 * the allowlist: anyone can issue an asset with the same ticker, so only the
 * ids written here are shown as USDT. A network without an entry has none.
 *
 * Ids and contract files: https://docs.utexo.com/usdt-on-bitcoin/overview
 * (mainnet, issued 2026-12-23) and https://docs.utexo.com/usdt-on-bitcoin/signet
 * (the Mint sandbox, reissued 2026-12-22). The SHA-256 of each file as UTEXO
 * publishes it is checked in rgb-usdt.test.ts. The engine derives the asset
 * id from the contract, so a file that is not this asset's cannot take its id.
 *
 * Mainnet is not shown until `RGB_MAINNET_ENABLED` is on.
 */
export const RGB_USDT_ASSETS: Partial<Record<RgbUsdtNetwork, RgbUsdtEntry>> = {
  [NETWORK_RGB]: {
    assetId: 'rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58',
    decimals: 6,
    contract:
      'UkdCAENPTgEAAADxtdnVZPFZuyIbqJodcmmkQ6VM9XjoFZu3JziYcI4EiYT+K2sAAAAADQBzc2k6YW5vbnltb3VzAAAABtEHAQADAAAAALkLAQAMAAtVU0RUQml0Y29pbr0LAQABAAbACwEAHQAAsaQAAAAAAACjt4FTEckvxOWzIrmkIQOw2I9oFcILAQAdAAGxpAAAAAAAAKXm9JGk57l8MNGRk2y0U7pKqEZKwwsBAAwAC1VTRFRCaXRjb2luAgCsDwABAAC+bpYZ+A0RVntGUZn8MeLx+b0OVd8dFVnfaMB7K5K6fAIAAAAT8HEA62OYYa0PAAIAAL5ulhn4DRFWe0ZRmfwx4vH5vQ5V3x0VWd9owHsrkrp8AAAAAF6IlB109+08AL5ulhn4DRFWe0ZRmfwx4vH5vQ5V3x0VWd9owHsrkrp8AQAAAPceVpd3ue0YAAAAAA==',
  },
  [NETWORK_RGB_TESTNET]: {
    assetId: 'rgb:aLvfTddr-1JFgHMk-eWhCKg4-c3bKHdR-sXDrcGu-umKmTBw',
    decimals: 6,
    contract:
      'UkdCAENPTgEAAADxtdnVZPFZuyIbqJodcmmkQ6VM9XjoFZu3JziYcI4EiU/IK2sAAAAADQBzc2k6YW5vbnltb3VzAwAABtEHAQADAAAAALkLAQAMAAtVU0RUQml0Y29pbr0LAQABAAbACwEAHQAAsaQAAAAAAAB2NgHZYaF+tM1q+sSWzCe2Ow4a78ILAQAdAAGxpAAAAAAAAMwaLb+IskSlcBNxJVXF3fuXX9iEwwsBAAwAC1VTRFRCaXRjb2luAgCsDwABAADgQzif/QEkXotR+/W/3xu2WQwSd9/LEUW6AthSTpzD3gAAAACsWZyIm41ax60PAAoAAHvXdHWscj5rXT/TeoyLc37yYLCJnX0gpp0h1Tmi1NqmBAAAAA1dNnNOLcmNAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfAAAAAJ6TjlMb2qTpAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfAQAAAAzA6mw4CFlOAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfAgAAAA9ZFuP43oRtAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfBQAAACY7N0Pn9sTXAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfBgAAAN3tssF5J1m1AJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfBwAAABVRIGTrQRw4AJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfCQAAAJcpg+z2VkmzAJr0006GLcD8w8v5oH/0I8cTBFRSZoQnKXe9zDA5ecvfCgAAAKaIhf/ETWE0AMWF3F9Nmukzed1ZW8a0iJ0943m5//A1sjXzxON+HySVBAAAABz0y9PIuFD3AAAAAA==',
  },
};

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

// What an asset that borrows USDT's looks calls itself, as `comparable` writes it.
const USDT_LOOKS = ['USDT', 'TETHER'];

/** What is left of a ticker or name with case, spacing and punctuation out of the way. */
const comparable = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * A letter of another alphabet reads as a Latin one, an invisible character
 * as nothing, and no list of them is complete: a ticker or name that holds
 * anything outside ASCII cannot be trusted to say what it seems to.
 */
const hasOddCharacters = (text: string): boolean => /[\u0080-\uFFFF]/.test(text);

const looksLikeUsdt = (text: string): boolean => hasOddCharacters(text) || USDT_LOOKS.some((looks) => comparable(text).includes(looks));

/**
 * How an RGB asset is shown. Only the pinned id is USDT. Anyone can issue an
 * asset under the same ticker or name, so any other asset that borrows them
 * is marked right here, in its ticker and its name: every screen that prints
 * either one shows the mark, with no check of its own to forget.
 */
export function rgbAssetLabels(network: Networks, asset: { assetId: string; ticker?: string; name: string }, assets: typeof RGB_USDT_ASSETS = RGB_USDT_ASSETS): { symbol: string; name: string } {
  if (isRgbUsdt(network, asset.assetId, assets)) return { symbol: RGB_USDT_SYMBOL, name: RGB_USDT_NAME };
  const symbol = asset.ticker ?? asset.name;
  if (!looksLikeUsdt(symbol) && !looksLikeUsdt(asset.name)) return { symbol, name: asset.name };
  return { symbol: `unverified ${symbol}`, name: `Unverified: ${asset.name}` };
}
