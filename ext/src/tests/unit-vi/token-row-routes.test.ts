import { describe, expect, it } from 'vitest';

import { NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_RGB, NETWORK_RGB_TESTNET, NETWORK_ROOTSTOCK, NETWORK_SPARK, NETWORK_STACKS } from '@shared/types/networks';

import { tokenRowRoutes } from '../../modules/token-row-routes';

describe('tokenRowRoutes', () => {
  // An RGB asset moves by payment request. The EVM token screen cannot send
  // it, and the bitcoin address of the plain receive screen cannot receive it.
  it.each([NETWORK_RGB, NETWORK_RGB_TESTNET])('opens the RGB screens for an asset on %s, with the asset set', (network) => {
    expect(tokenRowRoutes(network, 'rgb:asset-id')).toEqual({
      send: { path: '/send-rgb', state: { assetId: 'rgb:asset-id' } },
      receive: { path: '/receive-rgb-token', state: { assetId: 'rgb:asset-id' } },
    });
  });

  it.each([NETWORK_LIQUID, NETWORK_LIQUID_TESTNET])('keeps the Liquid send screen on %s', (network) => {
    expect(tokenRowRoutes(network, 'abc')).toEqual({ send: { path: '/send-liquid?assetId=abc' }, receive: { path: '/receive' } });
  });

  it.each([NETWORK_STACKS, NETWORK_SPARK, NETWORK_ARK, NETWORK_ARK_MUTINYNET])('keeps the token send screen on %s', (network) => {
    expect(tokenRowRoutes(network, 'abc')).toEqual({ send: { path: '/send-token-stacks', state: { tokenPublicKey: 'abc' } }, receive: { path: '/receive' } });
  });

  it('keeps the EVM token send screen everywhere else', () => {
    expect(tokenRowRoutes(NETWORK_ROOTSTOCK, '0xabc')).toEqual({ send: { path: '/send-token-evm', state: { contractAddress: '0xabc' } }, receive: { path: '/receive' } });
  });
});
