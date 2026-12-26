import { describe, expect, it } from 'vitest';

import { RGB_USDT_ASSETS } from '@shared/models/rgb-usdt';
import { NETWORK_LIQUID, NETWORK_RGB_TESTNET, NETWORK_ROOTSTOCK } from '@shared/types/networks';

import { localTokenIcon, TETHER_ICON } from '../../modules/token-icon';

describe('localTokenIcon', () => {
  const pinned = RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!.assetId;

  // On RGB anyone can issue an asset under any ticker and name: the Tether
  // icon follows the pinned asset id and nothing else.
  it('gives the Tether icon to the pinned RGB asset', () => {
    expect(localTokenIcon(NETWORK_RGB_TESTNET, { id: pinned, symbol: 'USDT', name: 'Tether USD' })).toBe(TETHER_ICON);
    expect(localTokenIcon(NETWORK_RGB_TESTNET, { id: pinned, symbol: 'anything', name: 'at all' })).toBe(TETHER_ICON);
  });

  it('gives no icon to another RGB asset, whatever it calls itself', () => {
    expect(localTokenIcon(NETWORK_RGB_TESTNET, { id: 'rgb:other', symbol: 'USDT', name: 'Tether USD' })).toBeUndefined();
    expect(localTokenIcon(NETWORK_RGB_TESTNET, { id: 'rgb:other', symbol: 'USD₮0', name: 'USDT' })).toBeUndefined();
  });

  it('keeps the icon by ticker or name on other networks', () => {
    expect(localTokenIcon(NETWORK_LIQUID, { id: 'abc', symbol: 'usdt', name: 'Tether USD' })).toBe(TETHER_ICON);
    expect(localTokenIcon(NETWORK_ROOTSTOCK, { id: '0x1', symbol: 'rUSDT', name: 'USD₮0' })).toBe(TETHER_ICON);
    expect(localTokenIcon(NETWORK_LIQUID, { id: 'abc', symbol: 'LBTC', name: 'Liquid Bitcoin' })).toBeUndefined();
    expect(localTokenIcon(NETWORK_LIQUID, { id: 'abc' })).toBeUndefined();
  });
});
