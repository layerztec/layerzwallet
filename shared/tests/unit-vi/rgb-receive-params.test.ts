import { describe, expect, it, vi } from 'vitest';

import { buildRgbReceiveParams, rgbReceiveParamsFromForm } from '../../modules/rgb-receive-params';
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

// The request for any asset is on screen as soon as an open one is found, before the list of assets has come from a sync
// with the network. Seen in the extension's e2e run: "0.5" typed and "Update request" pressed in that gap, and the
// screen answered "Choose the asset first to set an amount." for a wallet whose only asset is USDT.
describe('rgbReceiveParamsFromForm: the form read against the wallet, not against a list the screen may not have yet', () => {
  const walletLoadingItsList = () => {
    let assets: { id: string; decimals: number }[] = [];
    return {
      ensureTokenBalancesLoaded: vi.fn(async () => {
        // Not within the caller's own turn: a caller that does not wait reads the empty list.
        await new Promise((resolve) => setTimeout(resolve, 0));
        assets = [usdt];
      }),
      getTokenBalances: () => assets,
    };
  };

  it('waits for the list when an amount is typed, and takes the one asset the wallet knows', async () => {
    const wallet = walletLoadingItsList();
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '0.5', assetId: null })).resolves.toEqual({ params: { assetId: 'rgb:usdt', amount: 500000 }, shown: { assets: [usdt], assetId: null } });
    expect(wallet.ensureTokenBalancesLoaded).toHaveBeenCalledTimes(1);
  });

  it('waits for the list when the asset is chosen as well: the amount needs its precision', async () => {
    const wallet = walletLoadingItsList();
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '2', assetId: 'rgb:usdt' })).resolves.toEqual({
      params: { assetId: 'rgb:usdt', amount: 2000000 },
      shown: { assets: [usdt], assetId: 'rgb:usdt' },
    });
  });

  it('waits for nothing without an amount: such a request needs no list, and the network may be away', async () => {
    const wallet = { ensureTokenBalancesLoaded: vi.fn().mockRejectedValue(new Error('indexer is away')), getTokenBalances: () => [] };
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '  ', assetId: null })).resolves.toEqual({ params: {} });
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '', assetId: 'rgb:usdt' })).resolves.toEqual({ params: { assetId: 'rgb:usdt' } });
    expect(wallet.ensureTokenBalancesLoaded).not.toHaveBeenCalled();
  });

  it('still refuses an amount when the loaded list has no single asset to take', async () => {
    const wallet = { ensureTokenBalancesLoaded: vi.fn().mockResolvedValue(undefined), getTokenBalances: () => [usdt, other] };
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '1', assetId: null })).resolves.toEqual({
      error: 'Choose the asset first to set an amount.',
      shown: { assets: [usdt, other], assetId: null },
    });
  });

  // The screen loads its list once, at its start. That load can fail (the indexer is away for a moment) and the screen
  // then has no list and draws no asset choice, while the request above the form is there from the wallet's own state.
  // The form's answer brings the list the amount was read against, so "Choose the asset first" comes with the choice.
  it('says what the form has to show: the list the amount was read against', async () => {
    const wallet = { ensureTokenBalancesLoaded: vi.fn().mockResolvedValue(undefined), getTokenBalances: () => [usdt, other] };
    const read = await rgbReceiveParamsFromForm(wallet, { amount: '1', assetId: null });
    expect(read.shown).toEqual({ assets: [usdt, other], assetId: null });
    // The very objects of the wallet's list, with whatever else the screen draws from them.
    expect(read.shown!.assets[0]).toBe(usdt);
  });

  // After a restore from the cloud copy the wallet may no longer know the asset that is chosen on screen. Left chosen,
  // with a list that no longer offers it, nothing on screen could unchoose it.
  it('keeps the chosen asset only if the list still holds it', async () => {
    const wallet = { ensureTokenBalancesLoaded: vi.fn().mockResolvedValue(undefined), getTokenBalances: () => [usdt] };
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '1', assetId: 'rgb:gone' })).resolves.toEqual({
      error: 'Choose the asset first to set an amount.',
      shown: { assets: [usdt], assetId: null },
    });
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '1', assetId: 'rgb:usdt' })).resolves.toMatchObject({ shown: { assets: [usdt], assetId: 'rgb:usdt' } });
  });

  // A list that was loaded and is empty is the wallet's list all the same: the screen's older one goes.
  it('shows an empty list when that is what the wallet loaded', async () => {
    const wallet = { ensureTokenBalancesLoaded: vi.fn().mockResolvedValue(undefined), getTokenBalances: () => [] };
    await expect(rgbReceiveParamsFromForm(wallet, { amount: '1', assetId: null })).resolves.toEqual({ error: 'Choose the asset first to set an amount.', shown: { assets: [], assetId: null } });
  });

  // Without an amount nothing was loaded, and a wallet just restored from the cloud copy has no list until its next
  // sync: the screen keeps the list it has.
  it('says nothing about the list when it did not load one', async () => {
    const wallet = { ensureTokenBalancesLoaded: vi.fn().mockResolvedValue(undefined), getTokenBalances: () => [] };
    const read = await rgbReceiveParamsFromForm(wallet, { amount: '', assetId: 'rgb:usdt' });
    expect(read).toEqual({ params: { assetId: 'rgb:usdt' } });
    expect('shown' in read).toBe(false);
  });
});
