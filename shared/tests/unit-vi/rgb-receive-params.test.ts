import { describe, expect, it } from 'vitest';

import { buildRgbReceiveParams } from '../../modules/rgb-receive-params';
import { getAvailableNetworks, NETWORK_RGB, NETWORK_RGB_TESTNET } from '../../types/networks';
import { RgbWallet } from '../../class/wallets/rgb-wallet';
import { getIsTestnet } from '../../models/network-getters';

const usdt = { id: 'rgb:usdt', decimals: 6 };
const other = { id: 'rgb:other', decimals: 0 };

describe('buildRgbReceiveParams', () => {
  it('asks for nothing when both fields are empty', () => {
    expect(buildRgbReceiveParams({ amount: '', assetId: null, assets: [usdt, other] })).toEqual({ params: {} });
  });

  it('converts a typed amount to base units of the chosen asset', () => {
    expect(buildRgbReceiveParams({ amount: '12.5', assetId: usdt.id, assets: [usdt, other] })).toEqual({ params: { assetId: usdt.id, amount: 12_500_000 } });
    expect(buildRgbReceiveParams({ amount: '0,25', assetId: usdt.id, assets: [usdt] })).toEqual({ params: { assetId: usdt.id, amount: 250_000 } });
  });

  it('uses the only asset the wallet holds when none is chosen', () => {
    expect(buildRgbReceiveParams({ amount: '1', assetId: null, assets: [usdt] })).toEqual({ params: { assetId: usdt.id, amount: 1_000_000 } });
  });

  it('refuses an amount when the asset is not known', () => {
    expect(buildRgbReceiveParams({ amount: '1', assetId: null, assets: [usdt, other] })).toHaveProperty('error');
    expect(buildRgbReceiveParams({ amount: '1', assetId: null, assets: [] })).toHaveProperty('error');
  });

  it('refuses zero, junk, too many decimals and unsafe integers', () => {
    for (const amount of ['0', '-1', 'abc', '1.0000001', '9007199255']) {
      expect(buildRgbReceiveParams({ amount, assetId: usdt.id, assets: [usdt] }), amount).toHaveProperty('error');
    }
    expect(buildRgbReceiveParams({ amount: '1.5', assetId: other.id, assets: [other] })).toHaveProperty('error');
  });
});

describe('RGB network gating and metadata', () => {
  it('keeps mainnet out of the network list and does not call it a testnet', () => {
    expect(getAvailableNetworks()).not.toContain(NETWORK_RGB);
    expect(getAvailableNetworks()).toContain(NETWORK_RGB_TESTNET);
    expect(getIsTestnet(NETWORK_RGB)).toBe(false);
    expect(getIsTestnet(NETWORK_RGB_TESTNET)).toBe(true);
  });
});

describe('RgbWallet.estimateSendCost', () => {
  it('charges the witness output only for witness requests', () => {
    const blind = RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, 'rgb:~/~/~/sb:utxob:abc');
    const witness = RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, 'rgb:~/~/~/sb:wvout:abc');
    expect(blind.witnessOutputSats).toBe(0);
    expect(witness.witnessOutputSats).toBe(1000);
    expect(witness.totalSats).toBe(blind.totalSats + 1000);
    expect(blind.feeSats).toBeGreaterThan(0);
  });

  it('prices a plain BTC send lower than an asset transfer and scales with the fee rate', () => {
    const btc = RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, 'tb1pexample');
    expect(btc.totalSats).toBeLessThan(RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, 'rgb:x').totalSats);
    expect(RgbWallet.estimateSendCost(NETWORK_RGB, 'tb1pexample').feeSats).toBe(btc.feeSats * 5);
  });
});
