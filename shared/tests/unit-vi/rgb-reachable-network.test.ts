import { describe, expect, it } from 'vitest';

import { DEFAULT_NETWORK } from '../../config';
import { networkAfterSetting } from '../../models/network-getters';
import { NETWORK_BITCOIN, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_RGB, NETWORK_RGB_TESTNET, networkFromLink } from '../../types/networks';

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

// layerzwallet://receive-rgb-token?network=rgb_testnet opens that screen from
// any web page. The screen made an RGB wallet for whatever network was named.
describe('a network named by a link into the app', () => {
  it('is not taken when it is the RGB test network and test networks are hidden', () => {
    expect(networkFromLink(NETWORK_RGB_TESTNET, false)).toBeUndefined();
  });

  it('is taken when the network switcher would offer it', () => {
    expect(networkFromLink(NETWORK_RGB_TESTNET, true)).toBe(NETWORK_RGB_TESTNET);
    expect(networkFromLink(NETWORK_RGB, false)).toBe(NETWORK_RGB);
  });

  it('is taken as it is for every other network, and no name is no network', () => {
    expect(networkFromLink(NETWORK_LIQUID, false)).toBe(NETWORK_LIQUID);
    expect(networkFromLink(NETWORK_BITCOIN, false)).toBe(NETWORK_BITCOIN);
    expect(networkFromLink(undefined, true)).toBeUndefined();
    expect(networkFromLink('', true)).toBeUndefined();
  });
});
