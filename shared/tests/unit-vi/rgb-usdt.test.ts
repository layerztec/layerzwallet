import { describe, expect, it } from 'vitest';

import { getRgbUsdtAsset, getRgbUsdtForUsdtLayer, isRgbUsdt, RGB_USDT_ASSETS } from '../../models/rgb-usdt';
import { NETWORK_BITCOIN, NETWORK_RGB, NETWORK_RGB_TESTNET, RGB_MAINNET_ENABLED } from '../../types/networks';

const assets: typeof RGB_USDT_ASSETS = {
  [NETWORK_RGB]: { assetId: 'rgb:main', decimals: 6 },
  [NETWORK_RGB_TESTNET]: { assetId: 'rgb:test', decimals: 6 },
};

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
