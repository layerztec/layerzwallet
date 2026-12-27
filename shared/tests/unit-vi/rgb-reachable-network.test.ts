import { describe, expect, it } from 'vitest';

import { DEFAULT_NETWORK } from '../../config';
import { networkAfterSetting } from '../../models/network-getters';
import { getReachableRgbNetwork, isRgbNetwork, NETWORK_BITCOIN, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_RGB, NETWORK_RGB_TESTNET, NETWORK_USDT, networkFromLink } from '../../types/networks';

describe('the RGB network a user can reach', () => {
  it('is none while mainnet is off and test networks are hidden', () => {
    expect(getReachableRgbNetwork(false, false)).toBeUndefined();
  });

  it('is the test network once test networks are shown', () => {
    expect(getReachableRgbNetwork(true, false)).toBe(NETWORK_RGB_TESTNET);
  });

  it('is mainnet once it is switched on, whatever the test network setting', () => {
    expect(getReachableRgbNetwork(false, true)).toBe(NETWORK_RGB);
    expect(getReachableRgbNetwork(true, true)).toBe(NETWORK_RGB);
  });

  // The build as it ships today: a user who never turned test networks on has no RGB at all.
  it('in this build: none by default, the test network for those who asked for it', () => {
    expect(getReachableRgbNetwork(false)).toBeUndefined();
    expect(getReachableRgbNetwork(true)).toBe(NETWORK_RGB_TESTNET);
  });
});

// "Show Testnets" switched off while a test network is selected: its page
// stayed up, and with RGB so did the backup buttons in the extension's
// Settings, over a wallet that nothing may open any more.
describe('the network to select after a setting was changed', () => {
  it('is the default one when test networks are hidden while one of them is selected', () => {
    expect(networkAfterSetting('showTestnets', 'OFF', NETWORK_RGB_TESTNET)).toBe(DEFAULT_NETWORK);
    expect(networkAfterSetting('showTestnets', 'OFF', NETWORK_LIQUID_TESTNET)).toBe(DEFAULT_NETWORK);
  });

  it('stays when the selected network is not a test network', () => {
    expect(networkAfterSetting('showTestnets', 'OFF', NETWORK_LIQUID)).toBeUndefined();
    expect(networkAfterSetting('showTestnets', 'OFF', NETWORK_BITCOIN)).toBeUndefined();
  });

  it('stays when test networks are shown', () => {
    expect(networkAfterSetting('showTestnets', 'ON', NETWORK_RGB_TESTNET)).toBeUndefined();
  });

  it('stays when another setting is switched off', () => {
    expect(networkAfterSetting('biometricAuth', 'OFF', NETWORK_RGB_TESTNET)).toBeUndefined();
  });
});

describe('isRgbNetwork', () => {
  it.each([NETWORK_RGB, NETWORK_RGB_TESTNET])('%s is one', (network) => expect(isRgbNetwork(network)).toBe(true));
  it.each([NETWORK_BITCOIN, NETWORK_USDT, undefined])('%s is not', (network) => expect(isRgbNetwork(network)).toBe(false));
});

// layerzwallet://receive-rgb-token?network=rgb_testnet opens that screen from
// any web page. The screen made an RGB wallet for whatever network was named.
describe('a network named by a link into the app', () => {
  it('is not taken when it is the RGB test network and test networks are hidden', () => {
    expect(networkFromLink(NETWORK_RGB_TESTNET, false, false)).toBeUndefined();
    expect(networkFromLink(NETWORK_RGB_TESTNET, false, true)).toBeUndefined();
  });

  it('is not taken when it is RGB mainnet and mainnet is switched off', () => {
    expect(networkFromLink(NETWORK_RGB, false, false)).toBeUndefined();
    expect(networkFromLink(NETWORK_RGB, true, false)).toBeUndefined();
  });

  it('is taken when the network switcher would offer it', () => {
    expect(networkFromLink(NETWORK_RGB_TESTNET, true, false)).toBe(NETWORK_RGB_TESTNET);
    expect(networkFromLink(NETWORK_RGB_TESTNET, true, true)).toBe(NETWORK_RGB_TESTNET);
    expect(networkFromLink(NETWORK_RGB, false, true)).toBe(NETWORK_RGB);
  });

  it('is taken as it is for every other network, and no name is no network', () => {
    expect(networkFromLink(NETWORK_LIQUID, false, false)).toBe(NETWORK_LIQUID);
    expect(networkFromLink(NETWORK_BITCOIN, false, false)).toBe(NETWORK_BITCOIN);
    expect(networkFromLink(undefined, true, true)).toBeUndefined();
    expect(networkFromLink('', true, true)).toBeUndefined();
  });

  it('in this build: RGB mainnet is never taken', () => {
    expect(networkFromLink(NETWORK_RGB, true)).toBeUndefined();
  });
});
