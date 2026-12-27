import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';

import { getRgbUsdtAsset, getRgbUsdtForUsdtLayer, isRgbUsdt, RGB_USDT_ASSETS, rgbAssetLabels } from '../../models/rgb-usdt';
import { NETWORK_BITCOIN, NETWORK_RGB, NETWORK_RGB_TESTNET, RGB_MAINNET_ENABLED } from '../../types/networks';

const assets: typeof RGB_USDT_ASSETS = {
  [NETWORK_RGB]: { assetId: 'rgb:main', decimals: 6 },
  [NETWORK_RGB_TESTNET]: { assetId: 'rgb:test', decimals: 6 },
};

describe('the pinned assets', () => {
  // As published by UTEXO next to each contract file.
  const published = {
    [NETWORK_RGB]: { assetId: 'rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58', sha256: '9f6c2d8c334dbb29a2c10482c883b55ab35edaf180076ba667839ea042de0654' },
    [NETWORK_RGB_TESTNET]: { assetId: 'rgb:aLvfTddr-1JFgHMk-eWhCKg4-c3bKHdR-sXDrcGu-umKmTBw', sha256: 'cfe87f2178c1241b2b2e1c219ec5beaf84d5fe9c6e43ca6e12e05217fc978c5c' },
  } as const;

  it.each([NETWORK_RGB, NETWORK_RGB_TESTNET] as const)('%s: the id, six decimals and the contract file UTEXO published', (network) => {
    const entry = RGB_USDT_ASSETS[network]!;
    expect(entry.assetId).toBe(published[network].assetId);
    expect(entry.decimals).toBe(6);
    expect(createHash('sha256').update(Buffer.from(entry.contract!, 'base64')).digest('hex')).toBe(published[network].sha256);
  });

  it('the testnet one is offered with test networks on, the mainnet one not yet', () => {
    expect(getRgbUsdtForUsdtLayer(true)?.assetId).toBe(published[NETWORK_RGB_TESTNET].assetId);
    expect(getRgbUsdtForUsdtLayer(false)).toBeUndefined();
    expect(isRgbUsdt(NETWORK_RGB, published[NETWORK_RGB].assetId)).toBe(false);
  });
});

describe('rgb usdt allowlist', () => {
  it('has nothing to show on a network without an entry', () => {
    expect(getRgbUsdtAsset(NETWORK_RGB_TESTNET, {})).toBeUndefined();
    expect(getRgbUsdtForUsdtLayer(true, {})).toBeUndefined();
  });

  it('is not an rgb network', () => {
    expect(getRgbUsdtAsset(NETWORK_BITCOIN, assets)).toBeUndefined();
  });

  it('keeps mainnet hidden while rgb mainnet is off', () => {
    expect(RGB_MAINNET_ENABLED).toBe(false);
    expect(getRgbUsdtAsset(NETWORK_RGB, assets)).toBeUndefined();
    expect(isRgbUsdt(NETWORK_RGB, 'rgb:main', assets)).toBe(false);
  });

  it('offers the testnet asset only with test networks on', () => {
    expect(getRgbUsdtForUsdtLayer(false, assets)).toBeUndefined();
    expect(getRgbUsdtForUsdtLayer(true, assets)).toEqual({ network: NETWORK_RGB_TESTNET, assetId: 'rgb:test', decimals: 6 });
  });

  it('matches the listed asset id only', () => {
    expect(isRgbUsdt(NETWORK_RGB_TESTNET, 'rgb:test', assets)).toBe(true);
    expect(isRgbUsdt(NETWORK_RGB_TESTNET, 'rgb:lookalike', assets)).toBe(false);
    expect(isRgbUsdt(NETWORK_RGB_TESTNET, undefined, assets)).toBe(false);
  });
});

// Anyone can issue an RGB asset and give it any ticker and name. Only the
// pinned id is USDT; an asset that borrows its looks says so wherever its
// ticker or name is printed.
describe('rgbAssetLabels', () => {
  const labels = (asset: { assetId: string; ticker?: string; name: string }) => rgbAssetLabels(NETWORK_RGB_TESTNET, asset, assets);

  it('shows the pinned asset as USDT, whatever it calls itself', () => {
    expect(labels({ assetId: 'rgb:test', ticker: 'USDTBitcoin', name: 'USDTBitcoin' })).toEqual({ symbol: 'USDT', name: 'Tether USD' });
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

  it('on a network without a pinned asset nothing is USDT: an asset that calls itself that is marked', () => {
    expect(rgbAssetLabels(NETWORK_RGB_TESTNET, { assetId: 'rgb:test', ticker: 'USDTBitcoin', name: 'USDTBitcoin' }, {})).toEqual({ symbol: 'unverified USDTBitcoin', name: 'Unverified: USDTBitcoin' });
  });

  it('a marked asset cannot pass for the pinned one by carrying the mark already', () => {
    expect(labels({ assetId: 'rgb:other', ticker: 'USDT', name: 'Tether USD' }).symbol).not.toBe('USDT');
    expect(labels({ assetId: 'rgb:other', ticker: 'unverified USDT', name: 'x' }).symbol).toBe('unverified unverified USDT');
  });
});
