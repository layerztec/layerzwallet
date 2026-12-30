import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';

import { isRgbUsdt, RGB_USDT_ASSETS, rgbAssetLabels } from '../../models/rgb-usdt';
import { NETWORK_RGB, NETWORK_RGB_TESTNET } from '../../types/networks';

const MAIN = RGB_USDT_ASSETS[NETWORK_RGB].assetId;
const TEST = RGB_USDT_ASSETS[NETWORK_RGB_TESTNET].assetId;

describe('the pinned assets', () => {
  // The contract is a long base64 line that nobody can read: its hash, as UTEXO published it next to the file, catches a damaged paste.
  it.each([
    [NETWORK_RGB, '9f6c2d8c334dbb29a2c10482c883b55ab35edaf180076ba667839ea042de0654'],
    [NETWORK_RGB_TESTNET, 'cfe87f2178c1241b2b2e1c219ec5beaf84d5fe9c6e43ca6e12e05217fc978c5c'],
  ] as const)('%s: the contract file is the one UTEXO published', (network, sha256) => {
    expect(createHash('sha256').update(Buffer.from(RGB_USDT_ASSETS[network].contract!, 'base64')).digest('hex')).toBe(sha256);
  });
});

describe('rgb usdt allowlist', () => {
  it('gives each network its own asset', () => {
    expect(isRgbUsdt(NETWORK_RGB, MAIN)).toBe(true);
    expect(isRgbUsdt(NETWORK_RGB, TEST)).toBe(false);
  });

  it('matches the listed asset id only', () => {
    expect(isRgbUsdt(NETWORK_RGB_TESTNET, TEST)).toBe(true);
    expect(isRgbUsdt(NETWORK_RGB_TESTNET, 'rgb:lookalike')).toBe(false);
    expect(isRgbUsdt(NETWORK_RGB_TESTNET, undefined)).toBe(false);
  });
});

// Anyone can issue an RGB asset and give it any ticker and name. Only the
// pinned id is USDT; an asset that borrows its looks says so wherever its
// ticker or name is printed.
describe('rgbAssetLabels', () => {
  const labels = (asset: { assetId: string; ticker?: string; name: string }) => rgbAssetLabels(NETWORK_RGB_TESTNET, asset);

  it('shows the pinned asset as USDT, whatever it calls itself', () => {
    expect(labels({ assetId: TEST, ticker: 'USDTBitcoin', name: 'USDTBitcoin' })).toEqual({ symbol: 'USDT', name: 'Tether USD' });
  });

  it('leaves an ordinary asset as it calls itself', () => {
    expect(labels({ assetId: 'rgb:gold', ticker: 'GOLD', name: 'Digital Gold' })).toEqual({ symbol: 'GOLD', name: 'Digital Gold' });
    expect(labels({ assetId: 'rgb:usd', ticker: 'USDC', name: 'USD Coin' })).toEqual({ symbol: 'USDC', name: 'USD Coin' });
  });

  it('falls back to the name of an asset that has no ticker', () => {
    expect(labels({ assetId: 'rgb:art', name: 'Collectible' })).toEqual({ symbol: 'Collectible', name: 'Collectible' });
  });

  it.each([
    ['the ticker the wallet shows', 'USDT', 'Some coin'],
    ['the name the wallet shows', 'XYZ', 'Tether USD'],
    ["the real asset's own ticker", 'USDTBitcoin', 'USDTBitcoin'],
    ['another case', 'usdt', 'tether usd'],
    ['spaces and punctuation in between', 'U.S.D.T', 'T e t h e r'],
    ['a longer ticker around it', 'USDT0', 'Bridged'],
  ])('marks another asset that uses %s', (_what, ticker, name) => {
    expect(labels({ assetId: 'rgb:other', ticker, name })).toEqual({ symbol: `unverified ${ticker}`, name: `Unverified: ${name}` });
  });

  // Letters of other alphabets that look the same cannot be told apart by
  // eye, and no list of them is complete: such a ticker or name is marked as it is.
  it.each([
    ['a Cyrillic letter', 'USDТ', 'Stable'],
    ['an accented Latin letter', 'USÐT', 'Stable'],
    ["Tether's own spelling of the ticker", 'USD₮', 'Stable'],
    ['full-width letters', 'ＵＳＤＴ', 'Stable'],
    ['a Greek letter in the name', 'XYZ', 'Τether USD'],
    ['an invisible character', 'US\u200bDT', 'Stable'],
  ])('marks an asset whose ticker or name holds %s', (_what, ticker, name) => {
    const { symbol, name: shownName } = labels({ assetId: 'rgb:other', ticker, name });
    expect(symbol).toBe(`unverified ${ticker}`);
    expect(shownName).toBe(`Unverified: ${name}`);
  });
});
